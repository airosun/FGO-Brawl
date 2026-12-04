// FGO-Brawl rules engine.
// A pure, server-side state machine: every player action goes through act(),
// which validates it against the rules and returns events for the server to
// broadcast. No networking or timers live here.
//
// Same loop as SSBU Brawlers: summon servants onto face-down Singularities,
// battle when two opposing servants meet, and collect 3 Holy Grails (or defeat
// the enemy's whole team) to win.

const SERVANTS = require('../data/servants.json');
const STAGES = require('../data/singularities.json');
// Bond CEs belong to one servant each; they live beside the regular CEs
const CES = [...require('../data/ces.json'), ...require('../data/bond-ces.json')];
const SETTINGS = require('../data/settings.json');

const byId = list => Object.fromEntries(list.map(x => [x.id, x]));
const SV = byId(SERVANTS);
const ST = byId(STAGES);
const CE = byId(CES);

class RuleError extends Error {}
const CE_TIMING_BATTLE = ce => ce.timing === 'battle';
const fail = msg => { throw new RuleError(msg); };

// Small seeded RNG so games (and tests) can be replayed.
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Does class a beat class b in one of the affinity triangles?
// Knights: Saber > Lancer > Archer > Saber. Cavalry: Rider > Caster > Assassin > Rider.
// Extra: Ruler > Moon Cancer > Avenger > Ruler. Extra II: Alter Ego > Foreigner > Pretender > Alter Ego.
function affinityBeats(settings, a, b) {
  return settings.affinity[a] === b ? 'affinity' : null;
}

// The class-affinity lines servant class X gets against class Y, each [label, value, kind]:
//   offense  - X's own strength (beats Y, Alter Ego vs Cavalry, Mad Enhancement)
//   weakness - X's own weakness (weak to Y, Alter Ego vs Knights)
//   exploit  - X's bonus for hitting Y's weakness (attacking a Berserker); it belongs to Y's weakness
// Triangles go both ways (+50 / -50); Alter Ego's extra matchups only count for the Alter Ego.
function classLines(settings, X, Y) {
  const out = [];
  const t = settings.triangleBonus;
  if (settings.affinity[X] === Y) out.push([`Class affinity (${X} beats ${Y})`, t, 'offense']);
  if (settings.affinity[Y] === X) out.push([`Class affinity (${X} is weak to ${Y})`, -t, 'weakness']);
  const ow = (settings.oneWay[X] || {})[Y];
  if (ow) out.push([`${X} vs ${Y}`, ow, ow > 0 ? 'offense' : 'weakness']);
  if (X === 'Berserker') out.push(['Mad Enhancement', settings.berserkerBonus, 'offense']);
  if (Y === 'Berserker') out.push(["Berserker's weakness", settings.berserkerBonus, 'exploit']);
  return out;
}

class Game {
  constructor({ names = ['Master 1', 'Master 2'], seed = Date.now(), luckMode = false, settings = {} } = {}) {
    this.s = { ...SETTINGS, ...settings, summon: { ...SETTINGS.summon, ...(settings.summon || {}) } };
    this.rng = makeRng(seed);
    this.luckMode = luckMode;
    this.phase = 'loadout';
    this.players = names.map(name => ({
      name,
      loadout: null,
      servants: { hand: [], resting: [], defeated: [] }, // resting = failed to manifest, back when the hand is empty
      failStreak: 0,
      stages: { hand: [], won: [] }, // won = the Singularities this Master took a Holy Grail from
      ces: { hand: [], used: [] },
      peeks: {}, // field uid -> stage id this player has looked at
      preempt: false, // Preemption: the next summon's zone is wider
      camlann: false, // Battle of Camlann: the next servant to battle gets +150
      stats: { summons: 0, manifested: 0, perfect: 0, failed: 0, forced: 0, battles: 0, battlesWon: 0, kos: 0, cesUsed: 0, bestTotal: 0, bonusTotal: 0, servants: {} },
      setupPlaced: false,
    }));
    this.field = []; // { uid, stageId, placedBy, faceUp, occupant: { player, servantId, order } | null }
    this.current = 0;
    this.turn = 0;
    this.passStreak = 0;
    this.summon = null;
    this.reaction = null;
    this.battle = null;
    this.refillBy = null;
    this.winner = null; // 0, 1, 'draw'
    this.endReason = null;
    this.nextUid = 1;
    this.order = 0;
    this.log = [];
  }

  // ---------- helpers ----------
  other(p) { return 1 - p; }
  name(p) { return this.players[p].name; }
  say(text) { this.log.push(text); this.events.push({ type: 'log', text }); }
  grails(p) { return this.players[p].stages.won.length; }
  slot(uid) { return this.field.find(f => f.uid === uid) || fail('That Singularity is not on the field.'); }
  onField(p) { return this.field.filter(f => f.occupant && f.occupant.player === p); }
  // Servants you can summon: your hand, or (recall rule) your standing servants when your hand is empty.
  summonable(p) {
    const hand = this.players[p].servants.hand;
    return hand.length ? hand : this.onField(p).map(f => f.occupant.servantId);
  }
  recalling(p) { return this.players[p].servants.hand.length === 0; }

  sstat(p, servantId) {
    const f = this.players[p].stats.servants;
    return (f[servantId] = f[servantId] || { summons: 0, manifested: 0, battles: 0, wins: 0, kos: 0 });
  }

  // ---------- entry point ----------
  act(p, action) {
    this.events = [];
    if (this.phase === 'over') fail('The game is over.');
    const fn = {
      loadout: this.submitLoadout,
      placeStage: this.placeStage,
      beforeSummon: this.useBeforeSummon,
      startSummon: this.startSummon,
      stopSummon: this.stopSummon,
      evade: this.useEvade,
      passReaction: this.passReaction,
      battleCE: this.playBattleCE,
      battlePass: this.passBattle,
      forfeit: this.forfeit,
    }[action.type];
    if (!fn) fail('Unknown action.');
    fn.call(this, p, action);
    return this.events;
  }

  // ---------- loadout and setup ----------
  submitLoadout(p, { servants = [], stages = [], ces = [] }) {
    if (this.phase !== 'loadout') fail('Loadouts are already locked in.');
    const pl = this.players[p];
    if (pl.loadout) fail('You already locked in your loadout.');
    if (servants.length !== 3 || new Set(servants).size !== 3) fail('Pick 3 different servants.');
    servants.forEach(id => SV[id] || fail(`Unknown servant: ${id}`));
    const power = servants.reduce((sum, id) => sum + SV[id].power, 0);
    if (power > this.s.powerBudget) fail(`Your servants add up to ${power} Power, over the ${this.s.powerBudget} budget.`);
    if (stages.length !== 3) fail('Pick 3 Singularities.');
    stages.forEach(id => ST[id] || fail(`Unknown Singularity: ${id}`));
    if (new Set(stages.map(id => ST[id].frame)).size !== 3) fail('Pick 1 Lostbelt (gold), 1 Singularity (silver) and 1 Pseudo-Singularity (bronze).');
    if (ces.length > this.s.maxCEs) fail(`You can bring at most ${this.s.maxCEs} CEs.`);
    if (new Set(ces).size !== ces.length) fail('Each CE can only be brought once.');
    ces.forEach(id => CE[id] || fail(`Unknown CE: ${id}`));
    const bonds = ces.filter(id => CE[id].bond);
    if (bonds.length > this.s.maxBondCEs) fail(`You can bring at most ${this.s.maxBondCEs} Bond CE.`);
    for (const id of bonds) if (!servants.includes(CE[id].servant)) fail(`${CE[id].name} needs ${SV[CE[id].servant].name} on your team.`);
    const cost = ces.reduce((sum, id) => sum + CE[id].cost, 0);
    if (cost > this.s.ceBudget) fail(`Your CEs cost ${cost}, over the ${this.s.ceBudget} cost limit.`);
    pl.loadout = { servants, stages, ces };
    pl.servants.hand = [...servants];
    pl.stages.hand = [...stages];
    pl.ces.hand = [...ces];
    this.say(`${this.name(p)} locked in their loadout.`);
    if (this.players.every(x => x.loadout)) {
      this.phase = 'setup';
      this.say('Both loadouts are in. Each Master places 1 Singularity face down.');
    }
  }

  placeStage(p, { stageId }) {
    const pl = this.players[p];
    if (this.phase === 'setup') {
      if (pl.setupPlaced) fail('You already placed your Singularity.');
    } else if (this.phase === 'refill') {
      if (this.refillBy !== p) fail("It's not your turn to place a Singularity.");
    } else fail("You can't place a Singularity right now.");
    if (!pl.stages.hand.includes(stageId)) fail("That Singularity isn't in your hand.");
    pl.stages.hand = pl.stages.hand.filter(id => id !== stageId);
    this.field.push({ uid: this.nextUid++, stageId, placedBy: p, faceUp: false, occupant: null });
    this.say(`${this.name(p)} placed a Singularity face down.`);
    if (this.phase === 'setup') {
      pl.setupPlaced = true;
      if (this.players.every(x => x.setupPlaced)) {
        this.current = this.rng() < 0.5 ? 0 : 1;
        this.say(`Coin flip: ${this.name(this.current)} goes first.`);
        this.beginTurn();
      }
    } else {
      this.refillBy = null;
      this.endTurn();
    }
  }

  // ---------- turn flow ----------
  beginTurn() {
    this.phase = 'turn';
    this.turn++;
    const p = this.current;
    const pl = this.players[p];
    // resting servants come back once the hand is empty
    if (pl.servants.hand.length === 0 && pl.servants.resting.length) {
      pl.servants.hand = pl.servants.resting;
      pl.servants.resting = [];
      this.say(`${this.name(p)}'s hand is empty, so their resting servants come back.`);
    }
    if (pl.servants.hand.length === 0 && this.onField(p).length === 0) {
      return this.finish(this.other(p), `${this.name(p)} has no servants left.`);
    }
    if (this.summonable(p).length === 0 || this.field.length === 0) {
      const why = this.summonable(p).length === 0 ? 'has no servant to summon' : 'has no Singularity to target';
      this.say(`${this.name(p)} ${why} and passes.`);
      this.passStreak++;
      if (this.passStreak >= 2) return this.stalemate();
      this.current = this.other(p);
      return this.beginTurn();
    }
  }

  endTurn() {
    if (this.checkWin()) return;
    this.current = this.other(this.current);
    this.beginTurn();
  }

  // Is this servant still in the game for player p (in hand, resting or standing on the field)?
  inGame(p, servantId) {
    const f = this.players[p].servants;
    return f.hand.includes(servantId) || f.resting.includes(servantId) || this.onField(p).some(x => x.occupant.servantId === servantId);
  }

  checkWin() {
    for (const p of [0, 1]) {
      if (this.grails(p) >= this.s.grailsNeeded) {
        this.finish(p, `${this.name(p)} collected ${this.s.grailsNeeded} Holy Grails.`);
        return true;
      }
    }
    return false;
  }

  // A Master with no servants anywhere (hand, resting or on the field) is out, so the game ends right away.
  hasServants(p) { const f = this.players[p].servants; return f.hand.length + f.resting.length + this.onField(p).length > 0; }
  checkOutOfServants() {
    const out = [0, 1].filter(p => !this.hasServants(p));
    if (!out.length) return false;
    if (out.length === 1) { this.finish(this.other(out[0]), `${this.name(this.other(out[0]))} defeated ${this.name(out[0])}'s whole team.`); return true; }
    const [a, b] = [this.grails(0), this.grails(1)];
    if (a === b) this.finish('draw', 'Both Masters are out of servants, and Holy Grails are tied.');
    else { const w = a > b ? 0 : 1; this.finish(w, `Both Masters are out of servants. ${this.name(w)} has more Holy Grails.`); }
    return true;
  }

  stalemate() {
    const [a, b] = [this.grails(0), this.grails(1)];
    if (a === b) return this.finish('draw', 'Neither Master can move, and Holy Grails are tied.');
    const w = a > b ? 0 : 1;
    return this.finish(w, `Neither Master can move. ${this.name(w)} has more Holy Grails.`);
  }

  finish(winner, reason) {
    this.phase = 'over';
    this.winner = winner;
    this.endReason = reason;
    this.summon = this.battle = this.reaction = null;
    this.say(winner === 'draw' ? `Draw. ${reason}` : `${this.name(winner)} wins! ${reason}`);
    this.events.push({ type: 'gameOver', winner, reason });
  }

  forfeit(p) {
    this.finish(this.other(p), `${this.name(p)} forfeited.`);
  }

  requireTurn(p) {
    if (this.phase !== 'turn') fail("You can't do that right now.");
    if (this.current !== p) fail("It's not your turn.");
  }

  takeCE(p, ceId, timing) {
    const pl = this.players[p];
    if (!pl.ces.hand.includes(ceId)) fail("That CE isn't in your hand.");
    if (CE[ceId].timing !== timing) fail(`${CE[ceId].name} can't be played now.`);
    pl.ces.hand = pl.ces.hand.filter(id => id !== ceId);
    pl.ces.used.push(ceId);
    pl.stats.cesUsed++;
    return CE[ceId];
  }

  // ---------- before-summon CEs ----------
  // Meditation (look at a face-down Singularity) and Preemption (wider zone this turn). Neither uses up the turn.
  useBeforeSummon(p, { ceId, uid }) {
    this.requireTurn(p);
    const ce = CE[ceId];
    if (!ce || ce.timing !== 'beforeSummon') fail("That CE can't be played before a summon.");
    if (ce.effect === 'peek') {
      const slot = this.slot(uid);
      if (slot.faceUp) fail('That Singularity is already face up.');
      this.takeCE(p, ceId, 'beforeSummon');
      this.players[p].peeks[uid] = slot.stageId;
      this.events.push({ type: 'cePlayed', player: p, ceId });
      this.say(`${this.name(p)} used ${ce.name} to look at a face-down Singularity.`);
      this.events.push({ type: 'peek', player: p, uid, stageId: slot.stageId });
      return;
    }
    if (ce.effect === 'preempt') {
      if (this.players[p].preempt) fail('Preemption is already active this turn.');
      this.takeCE(p, ceId, 'beforeSummon');
      this.players[p].preempt = true;
      this.events.push({ type: 'cePlayed', player: p, ceId });
      this.say(`${this.name(p)} used ${ce.name}: this turn's summoning zone is wider.`);
      return;
    }
    fail('Unknown CE.');
  }

  // ---------- the Summon ----------
  startSummon(p, { servantId, uid, now = Date.now() }) {
    this.requireTurn(p);
    if (!this.summonable(p).includes(servantId)) fail("That servant can't be summoned.");
    const slot = this.slot(uid);
    if (slot.occupant && slot.occupant.player === p && slot.occupant.servantId === servantId) fail('That servant is already standing on that Singularity.');
    // recall rule: with an empty hand, pick up one of your standing servants and summon it
    let recalledFrom = null;
    if (this.recalling(p)) {
      const from = this.field.find(f => f.occupant && f.occupant.player === p && f.occupant.servantId === servantId);
      from.occupant = null;
      recalledFrom = from.uid;
      this.say(`${this.name(p)} has no servants in hand and recalls ${SV[servantId].name} from the field.`);
    }
    const L = this.s.summon;
    const occupied = !!slot.occupant;
    const doubleStand = !!(slot.occupant && slot.occupant.player === p); // summoning onto your own servant
    const preempt = this.players[p].preempt;
    this.players[p].preempt = false;
    this.players[p].stats.summons++;
    this.sstat(p, servantId).summons++;
    this.passStreak = 0;
    this.summon = { player: p, servantId, uid, occupied, doubleStand, recalledFrom, preempt };
    this.say(`${this.name(p)} summons ${SV[servantId].name} to ${doubleStand ? `their own ${SV[slot.occupant.servantId].name}'s Singularity (Double Stand)` : occupied ? `${SV[slot.occupant.servantId].name}'s Singularity` : 'an empty Singularity'}.`);
    // after too many failed manifestations in a row, this summon manifests automatically
    if (this.players[p].failStreak >= this.s.maxFailStreak) {
      return this.resolveManifest(true, false, null, `Forced manifestation after ${this.s.maxFailStreak} failures in a row.`);
    }
    if (this.luckMode) {
      let chance = doubleStand ? L.luckDoubleStand : occupied ? L.luckOccupied : L.luckEmpty;
      if (preempt) chance = Math.min(0.95, chance + L.preemptBonus);
      return this.resolveManifest(this.rng() < chance, false);
    }
    let w = doubleStand ? L.doubleStandZone : occupied ? L.occupiedZone : L.emptyZone;
    if (preempt) w += L.preemptBonus;
    Object.assign(this.summon, {
      zoneWidth: w,
      zoneCenter: w / 2 + this.rng() * (1 - w),
      perfectWidth: Math.min(L.perfectBand, w),
      start: this.rng(),
      dir: this.rng() < 0.5 ? 1 : -1,
      sweepSeconds: L.sweepSeconds,
      timeLimitSeconds: L.timeLimitSeconds,
      startedAt: now,
    });
    this.phase = 'summon';
    this.events.push({ type: 'summonStarted', summon: this.publicSummon() });
  }

  publicSummon() {
    if (!this.summon) return null;
    const { player, servantId, uid, occupied, doubleStand, preempt, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt } = this.summon;
    return { player, servantId, uid, occupied, doubleStand, preempt, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt };
  }

  static markerAt(summon, seconds) {
    const s = summon.start + (summon.dir * seconds) / summon.sweepSeconds;
    const u = ((s % 2) + 2) % 2;
    return u <= 1 ? u : 2 - u;
  }

  // elapsedMs is what the player's screen measured; the server caps it by its own clock.
  stopSummon(p, { elapsedMs, now = Date.now() }) {
    if (this.phase !== 'summon' || this.summon.player !== p) fail('You have no summon running.');
    const serverMs = now - this.summon.startedAt;
    let ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) ms = serverMs;
    ms = Math.min(ms, serverMs + 250);
    const seconds = ms / 1000;
    if (seconds > this.summon.timeLimitSeconds) return this.resolveManifest(false, false, 'Time ran out.');
    const pos = Game.markerAt(this.summon, seconds);
    const d = Math.abs(pos - this.summon.zoneCenter);
    const hit = d <= this.summon.zoneWidth / 2;
    const perfect = d <= this.summon.perfectWidth / 2;
    this.events.push({ type: 'summonStopped', position: pos, hit, perfect });
    this.resolveManifest(hit, perfect);
  }

  timeoutSummon() {
    this.events = [];
    if (this.phase !== 'summon') return this.events;
    this.resolveManifest(false, false, 'Time ran out.');
    return this.events;
  }

  resolveManifest(hit, perfect, note, forced) {
    const { player: p, servantId, uid } = this.summon;
    const slot = this.slot(uid);
    this.summon = null;
    this.phase = 'turn';
    const pl = this.players[p];
    this.events.push({ type: 'manifest', player: p, servantId, uid, hit, perfect, note: note || null, forced: forced || null, battle: hit && !!slot.occupant });
    if (forced) { this.say(forced); pl.stats.forced++; }
    if (hit) { pl.stats.manifested++; this.sstat(p, servantId).manifested++; if (perfect) pl.stats.perfect++; }
    if (!hit) {
      pl.stats.failed++;
      // a servant that failed to manifest rests: out of the hand until the hand is empty
      pl.servants.hand = pl.servants.hand.filter(id => id !== servantId);
      pl.servants.resting.push(servantId);
      pl.failStreak++;
      const left = this.s.maxFailStreak - pl.failStreak;
      this.say(`${SV[servantId].name} failed to manifest${note ? ` (${note})` : ''}. ${SV[servantId].name} rests until ${this.name(p)}'s hand is empty.` +
        (left <= 0 ? ` ${this.name(p)}'s next summon is guaranteed to manifest.` : ''));
      return this.endTurn();
    }
    pl.failStreak = 0;
    pl.servants.hand = pl.servants.hand.filter(id => id !== servantId);
    const penalty = !!forced;
    if (slot.occupant && slot.occupant.player === p) return this.resolveDoubleStand(p, servantId, slot, perfect, penalty);
    if (!slot.occupant) {
      slot.occupant = { player: p, servantId, order: ++this.order };
      this.say(`${perfect ? 'Perfect summon! ' : ''}${SV[servantId].name} manifests on an empty Singularity.`);
      return this.endTurn();
    }
    this.say(`${perfect ? 'Perfect summon! ' : ''}${SV[servantId].name} manifests on ${SV[slot.occupant.servantId].name}'s Singularity.`);
    this.engage(p, servantId, slot, perfect, penalty);
  }

  // An enemy servant is about to start a battle on your Singularity: Parted Sea can answer it first.
  engage(attacker, servantId, slot, perfect, penalty) {
    const q = slot.occupant.player;
    if (this.evadesFor(q).length) {
      this.phase = 'reaction';
      this.reaction = { player: q, uid: slot.uid, attacker, servantId, perfect, penalty };
      this.events.push({ type: 'reaction', player: q, uid: slot.uid, servantId });
      return;
    }
    this.say('Battle!');
    this.startBattle(attacker, servantId, slot, perfect, penalty);
  }

  evadesFor(q) { return this.players[q].ces.hand.filter(id => CE[id].effect === 'evade'); }

  useEvade(p, { ceId }) {
    if (this.phase !== 'reaction' || this.reaction.player !== p) fail("You can't play that now.");
    if (!this.evadesFor(p).includes(ceId)) fail("You can't play that CE now.");
    const ce = this.takeCE(p, ceId, 'instant');
    this.events.push({ type: 'cePlayed', player: p, ceId, evade: true });
    const { attacker, servantId, uid } = this.reaction;
    const slot = this.slot(uid);
    this.players[attacker].servants.hand.push(servantId);
    this.reaction = null;
    this.phase = 'turn';
    this.say(`${this.name(p)} played ${ce.name}! ${SV[slot.occupant.servantId].name} evades, and ${SV[servantId].name} goes back to ${this.name(attacker)}'s hand.`);
    this.endTurn();
  }

  passReaction(p) {
    if (this.phase !== 'reaction' || this.reaction.player !== p) fail('Nothing to pass.');
    const { attacker, servantId, uid, perfect, penalty } = this.reaction;
    this.reaction = null;
    this.phase = 'turn';
    this.say('Battle!');
    this.startBattle(attacker, servantId, this.slot(uid), perfect, penalty);
  }

  // Double Stand (from Bakugan): you summoned onto your own servant, so one of them has to move.
  // The new servant moves to an empty Singularity if there is one; otherwise onto an opponent's
  // servant, which starts a battle there. With nowhere to go, you take the Holy Grail and both
  // servants go back to your hand.
  resolveDoubleStand(p, servantId, slot, perfect, penalty) {
    const others = this.field.filter(f => f.uid !== slot.uid);
    const empty = others.find(f => !f.occupant);
    const enemy = others.find(f => f.occupant && f.occupant.player !== p);
    const stayer = slot.occupant.servantId;
    if (empty) {
      empty.occupant = { player: p, servantId, order: ++this.order };
      this.say(`Double Stand! ${SV[servantId].name} manifests next to ${SV[stayer].name} and moves to the empty Singularity.`);
      this.events.push({ type: 'doubleStand', player: p, servantId, outcome: 'moved', uid: empty.uid });
      return this.endTurn();
    }
    if (enemy) {
      this.say(`Double Stand! ${SV[servantId].name} manifests next to ${SV[stayer].name} and moves onto ${SV[enemy.occupant.servantId].name}'s Singularity.`);
      this.events.push({ type: 'doubleStand', player: p, servantId, outcome: 'battle', uid: enemy.uid });
      return this.engage(p, servantId, enemy, perfect, penalty);
    }
    const pl = this.players[p];
    pl.stages.won.push(slot.stageId);
    pl.servants.hand.push(stayer, servantId);
    this.field = this.field.filter(f => f.uid !== slot.uid);
    for (const x of this.players) delete x.peeks[slot.uid];
    this.say(`Double Stand! With nowhere to move, ${this.name(p)} takes the Holy Grail of ${ST[slot.stageId].name}, and ${SV[stayer].name} and ${SV[servantId].name} go back to their hand.`);
    this.events.push({ type: 'doubleStand', player: p, servantId, outcome: 'captured', stageId: slot.stageId });
    if (this.checkWin()) return;
    if (this.refill([this.other(p), p])) return;
    this.endTurn();
  }

  // Refill the field to 2 Singularities. Returns true if someone has to place one.
  refill(order) {
    if (this.field.length >= 2) return false;
    const by = order.find(x => this.players[x].stages.hand.length > 0);
    if (by === undefined) return false;
    this.phase = 'refill';
    this.refillBy = by;
    this.say(`${this.name(by)} places a new Singularity.`);
    return true;
  }

  // ---------- battles ----------
  startBattle(attacker, servantId, slot, perfect, forced = false) {
    slot.faceUp = true;
    const stage = ST[slot.stageId];
    const defender = slot.occupant.player;
    this.battle = {
      uid: slot.uid,
      stageId: slot.stageId,
      attacker,
      defender,
      servants: { [attacker]: servantId, [defender]: slot.occupant.servantId },
      perfect,
      forced, // manifested through the failure limit: -30, the mirror of a Perfect summon
      played: { 0: [], 1: [] }, // { ceId, cancelled, roll? }
      blocked: { 0: null, 1: null }, // name of the CE that stops this side playing more CEs
      noInstants: { 0: null, 1: null }, // Casseur de Logistille: no more Instant CEs for this side
      camlann: { 0: false, 1: false }, // Battle of Camlann bonus in effect for this battle
      toAct: attacker,
      passes: 0,
      maxCEs: stage.effect === 'noItems' ? 0 : stage.effect === 'twoItems' ? 2 : this.s.maxCEsPerBattle,
    };
    // Battle of Camlann from an earlier defeat: this is the next servant to battle
    for (const p of [0, 1]) if (this.players[p].camlann) { this.players[p].camlann = false; this.battle.camlann[p] = true; }
    this.phase = 'battle';
    this.say(`The Singularity is revealed: ${stage.name}${stage.text ? ` — ${stage.text}` : ''}`);
    this.events.push({ type: 'battleStarted', stageId: slot.stageId, uid: slot.uid });
    this.autoPass();
  }

  // played CEs with this effect; a CE Lancelot took with Knight of Owner counts for him too
  active(p, key) { return this.battle.played[p].filter(x => !x.cancelled && (CE[x.ceId].effect === key || (x.stolen && CE[x.stolen].effect === key))); }
  has(p, key) { return this.active(p, key).length > 0; }
  battleCEsPlayed(p) { return this.battle.played[p].filter(x => CE[x.ceId].timing === 'battle').length; }
  classOf(p) { return SV[this.battle.servants[p]].class; }
  stageEffect() { return ST[this.battle.stageId].effect || null; }
  battlesBefore(p) { return (this.players[p].stats.servants[this.battle.servants[p]] || {}).battles || 0; }

  // Who is winning the battle right now (ties and special rules included)?
  leader(score = this.scoreBattle()) {
    const b = this.battle;
    const [ta, td] = [score[b.attacker].total, score[b.defender].total];
    if (ta === td) {
      const ties = [0, 1].filter(p => this.winsTies(p));
      return ties.length === 1 ? ties[0] : b.defender;
    }
    return (this.stageEffect() === 'lowerWins' ? ta < td : ta > td) ? b.attacker : b.defender;
  }

  canPlayCE(p, ceId) {
    const b = this.battle;
    const ce = CE[ceId];
    if (!ce || (ce.timing !== 'battle' && ce.timing !== 'instant') || ce.effect === 'evade') return false;
    if (ce.bond && b.servants[p] !== ce.servant) return false;
    if (b.blocked[p]) return false;
    if (b.maxCEs === 0) return false; // Anastasia: no CEs at all
    const q = this.other(p);
    if (ce.timing === 'battle') {
      if (this.battleCEsPlayed(p) >= b.maxCEs + (this.has(p, 'amaterasu') ? 1 : 0)) return false;
      if (ce.effect === 'shapelessIsle' && p !== b.defender) return false;
      if (ce.effect === 'knightOfOwner' && !b.played[q].some(x => !x.cancelled && CE[x.ceId].timing === 'battle')) return false;
      return true;
    }
    // Instant CEs: playable whenever their condition is met, on top of the Battle CE limit
    if (b.noInstants[p]) return false;
    switch (ce.effect) {
      case 'rin': return p === b.attacker && b.perfect;
      case 'meridian': return this.battlesBefore(p) === 0;
      case 'coveringFire': return b.played[q].some(x => !x.cancelled && CE[x.ceId].timing === 'battle');
      case 'trueshot': return b.played[q].some(x => !x.cancelled && CE[x.ceId].timing === 'instant');
      case 'necromancy': case 'camlann': return this.leader() !== p;
      case 'weakShield': return !this.shieldOf(p) && (this.affinityFor(p).some(([, v]) => v < 0) || this.affinityFor(q).some(([, v, k]) => k === 'exploit' && v > 0));
      case 'distortion': return this.affinitySum(p) < this.affinitySum(q);
      default: return false;
    }
  }

  canAct(p) {
    return this.players[p].ces.hand.some(id => this.canPlayCE(p, id));
  }

  autoPass() {
    const b = this.battle;
    while (this.phase === 'battle' && !this.canAct(b.toAct)) {
      b.passes++;
      if (b.passes >= 2) return this.resolveBattle();
      b.toAct = this.other(b.toAct);
    }
  }

  playBattleCE(p, { ceId }) {
    const b = this.battle;
    if (this.phase !== 'battle') fail('No battle is happening.');
    if (b.toAct !== p) fail("It's your opponent's turn to play a CE or pass.");
    if (!this.players[p].ces.hand.includes(ceId)) fail("That CE isn't in your hand.");
    if (!this.canPlayCE(p, ceId)) fail(`You can't play ${CE[ceId].name} now.`);
    this.applyCE(p, ceId);
    b.passes = 0;
    b.toAct = this.other(p);
    this.autoPass();
  }

  // Plays a CE into the battle. With sim set (the CPU looking ahead), nothing is logged.
  applyCE(p, ceId, sim = false) {
    const b = this.battle;
    const q = this.other(p);
    const ce = this.takeCE(p, ceId, CE[ceId].timing);
    const rec = { ceId, cancelled: false };
    const cancelled = [];
    if (ce.effect === 'trueshot') {
      const target = [...b.played[q]].reverse().find(x => !x.cancelled && CE[x.ceId].timing === 'instant');
      if (target) { target.cancelled = true; cancelled.push(target.ceId); }
    }
    if (ce.effect === 'ruleBreaker') b.played[q].forEach(x => { if (!x.cancelled) { x.cancelled = true; cancelled.push(x.ceId); } });
    if (ce.effect === 'shapelessIsle') b.blocked[q] = ce.name;
    if (ce.effect === 'originBullet') b.played[q].forEach(x => { if (!x.cancelled && ['weakShield', 'surviveDefeat', 'vessel'].includes(CE[x.ceId].effect)) { x.cancelled = true; cancelled.push(x.ceId); } });
    if (ce.effect === 'casseur') { b.noInstants[q] = ce.name; b.played[q].forEach(x => { if (!x.cancelled && CE[x.ceId].timing === 'instant') { x.cancelled = true; cancelled.push(x.ceId); } }); }
    if (ce.effect === 'knightOfOwner') {
      const target = [...b.played[q]].reverse().find(x => !x.cancelled && CE[x.ceId].timing === 'battle');
      if (target) { target.cancelled = true; rec.stolen = target.ceId; }
    }
    b.played[p].push(rec);
    if (sim) return rec;
    this.say(`${this.name(p)} played ${ce.name}.${rec.stolen ? ` Lancelot takes ${CE[rec.stolen].name}!` : ''}${cancelled.length ? ` It cancels ${cancelled.map(id => CE[id].name).join(' and ')}.` : ''}${ce.effect === 'shapelessIsle' ? ` ${this.name(q)} can't play any more CEs this battle.` : ''}`);
    this.events.push({ type: 'cePlayed', player: p, ceId, stolen: rec.stolen || null, cancelledIds: cancelled, blocked: ce.effect === 'shapelessIsle' ? q : null });
    return rec;
  }

  // The CPU's look-ahead: the score if p played this CE now. Nothing about the game changes.
  previewCE(p, ceId) {
    const snapB = JSON.stringify(this.battle), snapP = JSON.stringify(this.players);
    const events = this.events, logLen = this.log.length;
    this.events = [];
    try {
      this.applyCE(p, ceId, true);
      return this.scoreBattle();
    } finally {
      this.battle = JSON.parse(snapB);
      this.players = JSON.parse(snapP);
      this.events = events;
      this.log.length = logLen;
    }
  }

  passBattle(p) {
    const b = this.battle;
    if (this.phase !== 'battle') fail('No battle is happening.');
    if (b.toAct !== p) fail("It's not your turn to pass.");
    b.passes++;
    if (b.passes >= 2) return this.resolveBattle();
    b.toAct = this.other(p);
    this.autoPass();
  }

  // The class each side counts as for class affinity (Nursery Rhyme's Wonderland copies the opponent's).
  affinityClass(p) { return this.has(p, 'wonderland') ? this.classOf(this.other(p)) : this.classOf(p); }
  // Does this side ignore its own class weaknesses? (Holy Shroud, Heroic New Year, Armor of Fafnir)
  shieldOf(p) {
    for (const [key, name] of [['weakShield', null], ['fafnir', 'Armor of Fafnir']]) {
      const rec = this.active(p, key)[0];
      if (rec) return name || CE[rec.ceId].name;
    }
    return null;
  }
  // Class affinity runs backwards on Avalon le Fae and after Mystic Eyes of Distortion (both cancel out).
  reversed() {
    const eyes = (this.active(0, 'distortion').length + this.active(1, 'distortion').length) % 2 === 1;
    return (this.stageEffect() === 'reverseAdvantage') !== eyes;
  }

  // Side p's class affinity lines for this battle, with blocks applied. Blocked lines stay at 0.
  affinityFor(p) {
    const q = this.other(p);
    if (this.stageEffect() === 'noClassAdvantage') return [];
    const X = this.affinityClass(p), Y = this.affinityClass(q);
    const rev = this.reversed();
    const raw = rev ? classLines(this.s, Y, X).map(([l, v, k]) => [`Reversed class affinity (${X} gets ${Y}'s ${v > 0 ? 'bonus' : 'minus'})`, v, k]) : classLines(this.s, X, Y);
    const myShield = this.shieldOf(p), theirShield = this.shieldOf(q);
    const blocker = this.has(q, 'fafnir') ? 'Armor of Fafnir' : this.has(q, 'sage') ? 'Wisdom of the Great Sage' : null;
    return raw.map(([label, v, kind]) => {
      if (v < 0 && myShield) return [`${label} (ignored: ${myShield})`, 0, kind];
      if (kind === 'exploit' && theirShield) return [`${label} (blocked by ${theirShield})`, 0, kind];
      if (v > 0 && blocker) return [`${label} (blocked by ${blocker})`, 0, kind];
      return [label, v, kind];
    });
  }
  affinitySum(p) { return this.affinityFor(p).reduce((sum, [, v]) => sum + v, 0); }

  // Works out each side's total with a line-by-line breakdown.
  scoreBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const E = this.stageEffect();
    const sides = [b.attacker, b.defender];
    const pow = {};
    for (const p of sides) pow[p] = SV[b.servants[p]].power;
    const ccc = this.has(0, 'ccc') || this.has(1, 'ccc'); // BB swaps the printed Powers
    if (ccc) [pow[0], pow[1]] = [pow[1], pow[0]];
    const lines = { 0: [], 1: [] };
    const ceSum = { 0: 0, 1: 0 };
    const ctxOf = p => {
      const q = this.other(p);
      return { p, q, me: SV[b.servants[p]], opp: SV[b.servants[q]], myClass: this.classOf(p), oppClass: this.classOf(q), myPow: pow[p], oppPow: pow[q], att: p === b.attacker, def: p === b.defender };
    };
    for (const p of sides) {
      const q = this.other(p);
      const c = ctxOf(p);
      const L = lines[p];
      const vessel = this.has(p, 'vessel');
      if (E === 'noPrintedPower') L.push([`${c.me.name} printed Power (doesn't count here)`, 0]);
      else if (this.has(p, 'firstFolio') && pow[q] > pow[p]) L.push([`${c.me.name} printed Power (First Folio: ${c.opp.name}'s)`, pow[q]]);
      else L.push([`${c.me.name} printed Power${ccc ? ' (swapped by C.C.C.)' : ''}`, pow[p]]);
      for (const [label, v] of this.affinityFor(p)) L.push([label, v]);
      if (p === b.attacker && b.perfect) L.push(this.has(q, 'fafnir') ? ['Perfect summon (blocked by Armor of Fafnir)', 0] : ['Perfect summon', this.s.perfectBonus]);
      if (p === b.attacker && b.forced) L.push(vessel ? ['Forced manifestation (Vessel of the Saint)', 0] : ['Forced manifestation after failing', -this.s.forcedPenalty]);
      // Singularity bonus
      const dearg = this.has(q, 'gaeDearg');
      let sb = stage.bonus[c.myClass], sbl = `${stage.name} bonus (${c.myClass})`;
      if (dearg) { sb = 0; sbl += ' (cut by Gáe Dearg)'; }
      else if (sb < 0 && vessel) { sb = 0; sbl += ' (Vessel of the Saint)'; }
      L.push([sbl, sb]);
      // Singularity text
      const minus = (label, v) => L.push(vessel ? [`${label} (Vessel of the Saint)`, 0] : [label, v]);
      const SE = dearg ? null : E; // Gáe Dearg switches the Singularity text off for this servant
      if (SE === 'lowerPowerBonus' && pow[p] < pow[q]) L.push([`${stage.name}: lower printed Power`, 100]);
      if (SE === 'comebackBonus' && this.grails(p) < this.grails(q)) L.push([`${stage.name}: fewer Holy Grails`, 100]);
      if (SE === 'highPowerPenalty' && pow[p] >= 500) minus(`${stage.name}: printed Power 500 or more`, -100);
      if (SE === 'casterPenalty' && c.myClass === 'Caster') minus(`${stage.name}: witch trial`, -100);
      if (SE === 'defenderBonus' && p === b.defender) L.push([`${stage.name}: was here first`, 100]);
      if (b.camlann[p]) L.push(['Battle of Camlann (fallen ally)', 150]);
      if (this.has(q, 'kazikli')) minus('Kazikli Bey (from opponent)', q === b.defender ? -200 : -100);
      if (this.has(q, 'gardens')) minus('Hanging Gardens poison (from opponent)', -50);
      if (this.has(q, 'yewBow')) minus('Yew Bow poison (from opponent)', -150);
      if (this.has(q, 'faith') && p === b.attacker) minus('Impaled on arrival (from opponent)', -100);
      // CEs
      for (const rec of b.played[p]) {
        const ce = CE[rec.ceId];
        if (rec.cancelled) { L.push([`${ce.name} (cancelled)`, 0]); continue; }
        const v = this.cePower(ce, c);
        if (v !== null) { L.push([ce.name, v]); if (v > 0) ceSum[p] += v; }
        if (rec.stolen) { const sv2 = this.cePower(CE[rec.stolen], c); if (sv2 !== null) L.push([`Knight of Owner: ${CE[rec.stolen].name}`, sv2]); }
      }
      // EMIYA's Trace On: the bonus of every CE the opponent played, as if he'd played it
      if (this.has(p, 'trace')) {
        for (const rec of b.played[q]) {
          if (rec.cancelled) continue;
          const v = this.cePower(CE[rec.ceId], c);
          if (v) L.push([`Trace On: ${CE[rec.ceId].name}`, v]);
        }
      }
    }
    // Meltryllis' Melt Virus drains half of the opponent's CE bonus
    for (const p of sides) {
      const q = this.other(p);
      if (this.has(p, 'meltVirus') && ceSum[q] > 0) {
        const half = Math.floor(ceSum[q] / 2);
        lines[q].push(this.has(q, 'vessel') ? ['Melt Virus drain (Vessel of the Saint)', 0] : ['Melt Virus drain (from opponent)', -half]);
        if (!this.has(q, 'vessel')) lines[p].push(['Melt Virus', half]);
      }
    }
    const out = {};
    for (const p of sides) out[p] = { lines: lines[p], total: lines[p].reduce((sum, [, v]) => sum + v, 0) };
    return out;
  }

  // What one played CE is worth to its owner (null = no line).
  cePower(ce, c) {
    switch (ce.effect) {
      case 'cardBoost': return c.me.np.split('/').includes(ce.card) ? 150 : 50;
      case 'flat': return ce.amount;
      case 'blackGrail': return 300;
      case 'kaleidoscope': return this.battlesBefore(c.p) === 0 ? 250 : 50;
      case 'prisma': return 50 + 75 * this.battlesBefore(c.p);
      case 'vessel': return 50;
      case 'defenderBoost': return c.def ? ce.amount : 0;
      case 'vsClass': return c.oppClass === ce.class ? 150 : 0;
      case 'ownClass': return c.myClass === ce.class ? 150 : 0;
      case 'lowRarity': return c.me.rarity <= 3 ? 100 : 10;
      case 'rin': return 100 - this.s.perfectBonus;
      case 'meridian': return 100;
      case 'coveringFire': return 100;
      // Bond CEs
      case 'crown': return 100;
      case 'gatekeeper': return c.def ? 150 : 0;
      case 'gateOfBabylon': return Math.min(250, 50 * this.players[c.p].ces.used.filter(id => CE[id].effect !== 'gateOfBabylon').length);
      case 'gaeDearg': return 50;
      case 'ionioi': return 75 * this.team(c.p).filter(id => id !== c.me.id && this.inGame(c.p, id)).length;
      case 'prelati': return Math.min(250, 50 * (this.players[0].servants.defeated.length + this.players[1].servants.defeated.length));
      case 'hundred': return 50;
      case 'rebellion': return c.oppClass === 'Saber' ? 200 : 100;
      case 'fafnir': case 'vergAvesta': case 'kavacha': case 'casseur': case 'luminosite': return 50;
      case 'phoebus': return c.att ? 150 : 0;
      case 'sage': case 'amarantos': return 100;
      case 'golem': return Math.min(240, 60 * this.players[c.p].ces.hand.length);
      case 'ripper': return this.battle.stageId === 'london' ? 250 : 100;
      case 'gardens': return c.def ? 100 : 0;
      case 'warmonger': return 100 * this.battle.played[c.q].filter(x => !x.cancelled).length;
      case 'blastedTree': return 200;
      case 'bigCrunch': return 100 * this.grails(c.q);
      case 'kazikli': case 'firstFolio': return null;
      case 'weakShield': return CE_TIMING_BATTLE(ce) ? 50 : null;
      case 'originBullet': return c.oppClass === 'Caster' ? 200 : 100;
      case 'idealKing': return 100 * this.onField(c.p).filter(f => f.uid !== this.battle.uid).length;
      case 'imperium': return this.battle.stageId === 'septem' ? 200 : 100;
      case 'amaterasu': case 'wonderland': return 50;
      case 'godForce': return 250;
      case 'plunder': case 'noSecond': case 'faith': return 100;
      case 'galatine': return ST[this.battle.stageId].frame === 'Silver' ? 200 : 50;
      case 'crush': return Math.min(250, 50 * this.players[c.q].ces.hand.length);
      case 'yewBow': case 'meltVirus': case 'ccc': case 'distortion': return null;
      default: return null; // effects that aren't Power (Trueshot, Necromancy, Rule Breaker, …)
    }
  }

  team(p) { return this.players[p].loadout ? this.players[p].loadout.servants : []; }

  // Does this side win ties this battle (Crown of the Star)?
  winsTies(p) { return this.has(p, 'crown') || this.has(p, 'noSecond') || this.has(this.other(p), 'godForce'); }

  // Where a battling servant goes afterwards: 'hand', 'resting' or 'defeated', with a note.
  fateOf(p, servantId, won, sim = false) {
    const E = this.stageEffect();
    const pl = this.players[p];
    if (!won) {
      if (this.battle && this.has(this.other(p), 'noSecond')) return ['defeated', ' (No Second Strike)'];
      if (E === 'noDefeat') return ['hand', ''];
      if (this.has(p, 'surviveDefeat')) return ['hand', ' (Volumen Hydrargyrum)'];
      if (this.has(p, 'luminosite') || this.has(this.other(p), 'luminosite')) return ['hand', ' (Luminosité Eternelle)'];
      if (this.has(p, 'kavacha')) return ['hand', ' (Kavacha and Kundala)'];
      if (this.has(p, 'amarantos') && SV[this.battle.servants[this.other(p)]].power < SV[servantId].power) return ['hand', ' (Andreias Amarantos)'];
      if (this.has(p, 'hundred')) return ['resting', ' (Delusional Illusion: he rests instead)'];
      // Heracles' God Hand plays itself from the CE hand
      const god = pl.ces.hand.find(id => CE[id].effect === 'godHand' && CE[id].servant === servantId);
      if (god) {
        if (!sim) { pl.ces.hand = pl.ces.hand.filter(id => id !== god); pl.ces.used.push(god); pl.stats.cesUsed++; this.events.push({ type: 'cePlayed', player: p, ceId: god, auto: true }); }
        return ['hand', ' (God Hand: Castle of Snow)'];
      }
      if (this.has(p, 'necromancy')) {
        const rec = this.active(p, 'necromancy')[0];
        if (rec.roll === undefined) rec.roll = sim ? 0.5 : this.rng();
        if (rec.roll < 0.5) return ['hand', ' (Necromancy)'];
      }
      if (this.has(p, 'camlann') && !sim) pl.camlann = true;
      return ['defeated', this.has(p, 'necromancy') ? ' (Necromancy failed)' : ''];
    }
    if (this.has(p, 'blackGrail')) return ['defeated', ' (The Black Grail)'];
    if (this.has(p, 'blastedTree') || this.has(this.other(p), 'blastedTree')) return ['defeated', ' (Blasted Tree)'];
    if (this.has(this.other(p), 'vergAvesta')) return ['defeated', ' (Verg Avesta)'];
    return ['hand', ''];
  }

  sendServant(p, servantId, where) { this.players[p].servants[where].push(servantId); }

  resolveBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const E = this.stageEffect();
    const score = this.scoreBattle();
    for (const p of [b.attacker, b.defender]) {
      const st = this.players[p].stats;
      st.battles++;
      this.sstat(p, b.servants[p]).battles++;
      st.bestTotal = Math.max(st.bestTotal, score[p].total);
      st.bonusTotal += score[p].total - (E === 'noPrintedPower' ? 0 : SV[b.servants[p]].power);
    }
    const notes = [];
    if (E === 'doubleKO') return this.resolveDoubleKO(score);
    let winner = this.leader(score);
    const tie = score[0].total === score[1].total;
    if (tie && winner !== b.defender) notes.push(`${SV[b.servants[winner]].name} wins the tie (Crown of the Star).`);
    // Cú Chulainn's Gáe Bolg: a close loss becomes a win
    const loser0 = this.other(winner);
    if (this.has(loser0, 'gaeBolg') && Math.abs(score[0].total - score[1].total) <= 100) {
      notes.push(`Gáe Bolg reverses causality: ${SV[b.servants[loser0]].name} wins instead.`);
      winner = loser0;
    }
    // Hassan of the Cursed Arm's Zabaniya: a 1 in 3 chance to win outright
    const zab = this.other(winner);
    if (this.has(zab, 'zabaniya') && this.rng() < 1 / 3) {
      notes.push(`Zabaniya! ${SV[b.servants[zab]].name} crushes the enemy's heart and wins.`);
      winner = zab;
    } else if (this.has(zab, 'zabaniya')) notes.push('Zabaniya misses.');
    const loser = this.other(winner);
    const slot = this.slot(b.uid);
    const wf = b.servants[winner];
    const lf = b.servants[loser];
    this.players[winner].stats.battlesWon++;
    this.sstat(winner, wf).wins++;
    const [lwhere, lnote] = this.fateOf(loser, lf, false);
    const [wwhere, wnote] = this.fateOf(winner, wf, true);
    const saved = lwhere !== 'defeated';
    if (!saved) { this.players[winner].stats.kos++; this.sstat(winner, wf).kos++; }
    this.sendServant(winner, wf, wwhere);
    this.sendServant(loser, lf, lwhere);
    if (wnote) notes.push(`${SV[wf].name}${wwhere === 'defeated' ? ' is defeated' : ''}${wnote}.`);
    if (this.players[loser].camlann) notes.push(`Battle of Camlann: ${this.name(loser)}'s next servant to battle gets +150.`);
    this.players[winner].stages.won.push(slot.stageId);
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    this.say(`${SV[wf].name} ${score[winner].total} vs ${SV[lf].name} ${score[loser].total}. ${this.name(winner)} takes the Holy Grail of ${stage.name}!` +
      (saved ? ` ${SV[lf].name} isn't defeated${lnote}.` : ` ${SV[lf].name} is defeated${lnote}.`) +
      (notes.length ? ` ${notes.join(' ')}` : ''));
    let stolen = null;
    if (E === 'stealItem' || this.has(winner, 'plunder')) {
      const pool = this.players[loser].ces.hand.filter(id => !CE[id].bond);
      if (pool.length) {
        const taken = pool[Math.floor(this.rng() * pool.length)];
        this.players[loser].ces.hand = this.players[loser].ces.hand.filter(id => id !== taken);
        this.players[winner].ces.hand.push(taken);
        stolen = taken;
        this.say(`${stage.name}: ${this.name(winner)} takes ${CE[taken].name} from ${this.name(loser)}.`);
      }
    }
    this.events.push({ type: 'battleResult', winner, loser, score, stageId: stage.id, servants: b.servants, attacker: b.attacker, defeated: !saved, stolen, notes, winnerFate: wwhere, loserFate: lwhere });
    this.lastBattle = { winner, score, stageId: stage.id, servants: b.servants, attacker: b.attacker };
    this.battle = null;
    this.phase = 'turn';
    if (this.checkWin() || this.checkOutOfServants()) return;
    if (this.refill([loser, winner])) return;
    this.endTurn();
  }

  // Götterdämmerung: both servants are defeated and nobody takes the Holy Grail.
  resolveDoubleKO(score) {
    const b = this.battle;
    const stage = ST[b.stageId];
    const fates = [0, 1].map(p => this.fateOf(p, b.servants[p], false));
    const saved = fates.map(([where]) => where !== 'defeated');
    for (const p of [0, 1]) this.sendServant(p, b.servants[p], fates[p][0]);
    for (const p of [0, 1]) if (!saved[p]) { this.players[1 - p].stats.kos++; this.sstat(1 - p, b.servants[1 - p]).kos++; }
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    const fate = p => saved[p] ? `${SV[b.servants[p]].name} survives${fates[p][1]}` : `${SV[b.servants[p]].name} is defeated`;
    this.say(`Ragnarök on ${stage.name}! ${saved[0] || saved[1] ? `${fate(b.attacker)}, and ${fate(b.defender)}.` : `${SV[b.servants[0]].name} and ${SV[b.servants[1]].name} are both defeated.`} Nobody gets the Holy Grail.`);
    const result = { winner: null, loser: null, doubleKO: true, score, stageId: stage.id, servants: b.servants, attacker: b.attacker, defeated: true, saved, savedBy: fates.map(f => f[1].replace(/^ \(|\)$/g, '')), stolen: null };
    this.events.push({ type: 'battleResult', ...result });
    this.lastBattle = result;
    this.battle = null;
    this.phase = 'turn';
    if (this.checkWin() || this.checkOutOfServants()) return;
    if (this.refill([b.defender, b.attacker])) return;
    this.endTurn();
  }

  // ---------- what each player is allowed to see ----------
  viewFor(viewer) {
    const hideStage = slot => !(slot.faceUp || slot.placedBy === viewer || this.players[viewer]?.peeks[slot.uid]);
    return {
      you: viewer,
      phase: this.phase,
      current: this.current,
      turn: this.turn,
      luckMode: this.luckMode,
      settings: { powerBudget: this.s.powerBudget, ceBudget: this.s.ceBudget, maxCEs: this.s.maxCEs, maxBondCEs: this.s.maxBondCEs, grailsNeeded: this.s.grailsNeeded, maxFailStreak: this.s.maxFailStreak },
      winner: this.winner,
      endReason: this.endReason,
      refillBy: this.refillBy,
      field: this.field.map(f => ({
        uid: f.uid,
        placedBy: f.placedBy,
        faceUp: f.faceUp,
        stageId: hideStage(f) ? null : f.stageId,
        peeked: !f.faceUp && !!this.players[viewer]?.peeks[f.uid],
        occupant: f.occupant ? { player: f.occupant.player, servantId: f.occupant.servantId } : null,
      })),
      players: this.players.map((pl, i) => {
        const mine = i === viewer;
        return {
          name: pl.name,
          lockedIn: !!pl.loadout,
          setupPlaced: pl.setupPlaced,
          servants: { hand: mine ? pl.servants.hand : null, handCount: pl.servants.hand.length, resting: pl.servants.resting, defeated: pl.servants.defeated },
          failStreak: pl.failStreak,
          stages: { hand: mine ? pl.stages.hand : null, handCount: pl.stages.hand.length, won: pl.stages.won },
          ces: { hand: mine ? pl.ces.hand : null, handCount: pl.ces.hand.length, used: pl.ces.used },
          preempt: mine ? pl.preempt : false,
          camlann: pl.camlann,
        };
      }),
      summon: this.publicSummon(),
      reaction: this.reaction && { player: this.reaction.player, uid: this.reaction.uid, servantId: this.reaction.servantId },
      battle: this.battle && {
        uid: this.battle.uid,
        stageId: this.battle.stageId,
        attacker: this.battle.attacker,
        defender: this.battle.defender,
        servants: this.battle.servants,
        perfect: this.battle.perfect,
        forced: this.battle.forced,
        played: this.battle.played,
        blocked: this.battle.blocked,
        toAct: this.battle.toAct,
        maxCEs: this.battle.maxCEs,
        playable: viewer === this.battle.toAct ? this.players[viewer].ces.hand.filter(id => this.canPlayCE(viewer, id)) : [],
        leader: this.leader(),
        score: this.scoreBattle(), // everything in it is public once the Singularity is face up
      },
      recalling: this.phase !== 'loadout' && this.players[viewer] ? this.recalling(viewer) : false,
      lastBattle: this.lastBattle || null,
      stats: this.phase === 'over' ? this.players.map(pl => ({ ...pl.stats, grails: pl.stages.won.length, defeated: pl.servants.defeated.length, roster: pl.loadout ? pl.loadout.servants : [] })) : null,
      log: this.log.slice(-40),
    };
  }
}

module.exports = { Game, RuleError, SERVANTS, STAGES, CES, SETTINGS, affinityBeats, classLines };
