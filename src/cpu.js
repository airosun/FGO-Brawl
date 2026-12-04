// CPU opponent. It decides from the same view a human gets (no peeking at
// hidden cards), plus the public battle scoring, and returns one action at a time.

const { Game, SERVANTS, STAGES, CES, SETTINGS, classLines } = require('./engine');

const SV = Object.fromEntries(SERVANTS.map(f => [f.id, f]));
const CE = Object.fromEntries(CES.map(i => [i.id, i]));

const DIFFICULTY = {
  easy: { empty: 0.6, occupied: 0.35, perfect: 0.05, ceChance: 0.4, think: 900 },
  normal: { empty: 0.8, occupied: 0.55, perfect: 0.12, ceChance: 0.75, think: 800 },
  hard: { empty: 0.92, occupied: 0.75, perfect: 0.25, ceChance: 1, think: 700 },
};

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];

// Who the game is waiting on right now (empty when nobody / game over).
function waitingOn(g) {
  switch (g.phase) {
    case 'loadout': return [0, 1].filter(p => !g.players[p].loadout);
    case 'setup': return [0, 1].filter(p => !g.players[p].setupPlaced);
    case 'refill': return [g.refillBy];
    case 'turn': return [g.current];
    case 'summon': return [g.summon.player];
    case 'reaction': return [g.reaction.player];
    case 'battle': return [g.battle.toAct];
    default: return [];
  }
}

// Every legal trio of servants.
function trios(budget) {
  const list = [];
  for (let a = 0; a < SERVANTS.length; a++)
    for (let b = a + 1; b < SERVANTS.length; b++)
      for (let c = b + 1; c < SERVANTS.length; c++) {
        const p = SERVANTS[a].power + SERVANTS[b].power + SERVANTS[c].power;
        if (p <= budget) list.push({ ids: [SERVANTS[a].id, SERVANTS[b].id, SERVANTS[c].id], power: p });
      }
  return list;
}

// A random team that gets close to the Power budget, with the Singularities
// and CEs that best fit those servants.
function buildLoadout(rng = Math.random, budget = SETTINGS.powerBudget) {
  const all = trios(budget);
  const best = Math.max(...all.map(t => t.power));
  const pool = all.filter(t => t.power >= best - 60);
  const team = pick(pool, rng).ids.map(id => SV[id]);
  const classes = team.map(f => f.class);
  const lowCount = team.filter(f => f.power <= 450).length;

  const stageValue = st => {
    let v = classes.reduce((sum, c) => sum + st.bonus[c], 0);
    if (st.effect === 'lowerPowerBonus') v += lowCount * 80;
    if (st.effect === 'highPowerPenalty') v -= team.filter(f => f.power >= 500).length * 80;
    if (st.effect === 'casterPenalty') v -= classes.filter(c => c === 'Caster').length * 100;
    if (st.effect === 'noPrintedPower') v += lowCount * 60;
    if (st.effect === 'doubleKO') v -= 150;
    return v;
  };
  const stages = ['Gold', 'Silver', 'Bronze'].map(frame => {
    const ranked = STAGES.filter(s => s.frame === frame).map(s => ({ s, v: stageValue(s) })).sort((a, b) => b.v - a.v);
    const top = ranked.filter(r => r.v >= ranked[0].v - 30);
    return pick(top, rng).s;
  });

  // CEs: a rough value for this team, then the best hand of up to 5 that fits the cost limit
  const teamIds = team.map(f => f.id);
  const ceValue = ce => {
    if (ce.bond) return 150;
    switch (ce.effect) {
      case 'cardBoost': return 50 + 100 * team.filter(f => f.np.split('/').includes(ce.card)).length / 3;
      case 'flat': return ce.amount;
      case 'blackGrail': return 170;
      case 'kaleidoscope': return 150;
      case 'prisma': return 120;
      case 'surviveDefeat': return 140;
      case 'vessel': return 90;
      case 'defenderBoost': return 90;
      case 'vsClass': return 50;
      case 'ownClass': return 150 * classes.filter(c => c === ce.class).length / 3;
      case 'lowRarity': return 10 + 90 * team.filter(f => f.rarity <= 3).length / 3;
      case 'evade': return 90;
      case 'necromancy': return 90;
      case 'weakShield': return ce.timing === 'battle' ? 90 : 70;
      case 'originBullet': return 140;
      case 'distortion': return 60;
      case 'idealKing': return 110;
      case 'meridian': return 100;
      case 'coveringFire': return 90;
      case 'camlann': return 80;
      case 'rin': return 50;
      case 'trueshot': return 40;
      case 'peek': case 'preempt': return 45;
      default: return 60;
    }
  };
  const options = CES.filter(c => !c.bond || teamIds.includes(c.servant)).map(c => ({ c, v: ceValue(c) + rng() * 70 }));
  let bestHand = { v: -1, ids: [] };
  const n = options.length;
  const walk = (start, chosen, cost, v, bonds) => {
    if (v > bestHand.v) bestHand = { v, ids: chosen.map(o => o.c.id) };
    if (chosen.length === SETTINGS.maxCEs) return;
    for (let i = start; i < n; i++) {
      const o = options[i];
      if (cost + o.c.cost > SETTINGS.ceBudget) continue;
      if (o.c.bond && bonds >= SETTINGS.maxBondCEs) continue;
      chosen.push(o);
      walk(i + 1, chosen, cost + o.c.cost, v + o.v, bonds + (o.c.bond ? 1 : 0));
      chosen.pop();
    }
  };
  walk(0, [], 0, 0, 0);
  return { servants: teamIds, stages: stages.map(s => s.id), ces: bestHand.ids };
}

// Rough battle strength of one of my servants summoned against a standing opponent.
function edge(mine, theirs) {
  let v = SV[mine].power - SV[theirs].power;
  const sum = (a, b) => classLines(SETTINGS, a, b).reduce((t, [, x]) => t + x, 0);
  v += sum(SV[mine].class, SV[theirs].class) - sum(SV[theirs].class, SV[mine].class);
  return v;
}

// Find a stop time (ms) that lands where we decided: 'perfect', 'hit' or 'miss'.
function stopTime(summon, outcome, rng) {
  const ok = [];
  const limit = Math.min(summon.timeLimitSeconds * 1000 - 300, 3500);
  for (let ms = 350; ms <= limit; ms += 5) {
    const d = Math.abs(Game.markerAt(summon, ms / 1000) - summon.zoneCenter);
    const perfect = d <= summon.perfectWidth / 2;
    const hit = d <= summon.zoneWidth / 2;
    if ((outcome === 'perfect' && perfect) || (outcome === 'hit' && hit && !perfect) || (outcome === 'miss' && !hit)) ok.push(ms);
  }
  return ok.length ? pick(ok, rng) : 1000;
}

// Returns { action, delayMs } for the CPU seat, or null if it has nothing to do.
function decide(game, seat, level = 'normal', rng = Math.random) {
  const D = DIFFICULTY[level] || DIFFICULTY.normal;
  if (!waitingOn(game).includes(seat)) return null;
  const v = game.viewFor(seat);
  const me = v.players[seat];
  const think = D.think + Math.floor(rng() * 400);

  if (v.phase === 'loadout') return { action: { type: 'loadout', ...buildLoadout(rng, v.settings.powerBudget) }, delayMs: think };

  if (v.phase === 'setup' || v.phase === 'refill') {
    // keep Lostbelts for later, place the others first
    const order = [...me.stages.hand].sort((a, b) => (STAGES.find(s => s.id === a).frame === 'Gold') - (STAGES.find(s => s.id === b).frame === 'Gold'));
    return { action: { type: 'placeStage', stageId: order[0] }, delayMs: think };
  }

  if (v.phase === 'reaction') {
    const mine = v.field.find(f => f.uid === v.reaction.uid).occupant.servantId;
    const evade = game.evadesFor(seat)[0];
    const bad = edge(v.reaction.servantId, mine) > 0;
    return { action: bad && rng() < D.ceChance ? { type: 'evade', ceId: evade } : { type: 'passReaction' }, delayMs: think };
  }

  if (v.phase === 'turn') {
    const servants = me.servants.hand.length ? me.servants.hand : v.field.filter(f => f.occupant && f.occupant.player === seat).map(f => f.occupant.servantId);
    const targets = v.field.filter(f => !(f.occupant && f.occupant.player === seat));
    const ownStages = v.field.filter(f => f.occupant && f.occupant.player === seat);
    let best = null;
    for (const t of targets.filter(t => t.occupant)) {
      for (const f of servants) {
        const e = edge(f, t.occupant.servantId);
        if (!best || e > best.e) best = { f, uid: t.uid, e };
      }
    }
    const empties = targets.filter(t => !t.occupant);
    let choice;
    if (!targets.length) {
      // every Singularity holds one of my servants: Double Stand on one (not with the servant already on it)
      const t = pick(ownStages, rng);
      const f = servants.find(id => id !== t.occupant.servantId) || servants[0];
      const alt = ownStages.find(x => x.occupant.servantId !== f) || t;
      choice = { servantId: f, uid: alt.uid, hard: true };
    } else if (best && (best.e > -40 || empties.length === 0)) choice = { servantId: best.f, uid: best.uid, hard: true };
    else {
      const f = [...servants].sort((a, b) => SV[b].power - SV[a].power)[rng() < 0.6 ? 0 : servants.length - 1];
      choice = { servantId: f, uid: (empties.length ? pick(empties, rng) : pick(targets, rng)).uid };
    }
    // Preemption before a hard summon, Meditation on an unknown face-down Singularity now and then
    const pre = me.ces.hand.find(id => CE[id].effect === 'preempt');
    if (pre && choice.hard && !me.preempt && rng() < D.ceChance) return { action: { type: 'beforeSummon', ceId: pre }, delayMs: think };
    const med = me.ces.hand.find(id => CE[id].effect === 'peek');
    const unknown = v.field.filter(f => !f.faceUp && f.stageId === null);
    if (med && unknown.length && rng() < 0.3) return { action: { type: 'beforeSummon', ceId: med, uid: pick(unknown, rng).uid }, delayMs: think };
    return { action: { type: 'startSummon', servantId: choice.servantId, uid: choice.uid }, delayMs: think };
  }

  if (v.phase === 'summon') {
    const L = v.summon;
    const r = rng();
    const hitChance = Math.min(0.97, (L.doubleStand ? D.occupied * 0.7 : L.occupied ? D.occupied : D.empty) + (L.preempt ? 0.1 : 0));
    const outcome = r < D.perfect ? 'perfect' : r < hitChance ? 'hit' : 'miss';
    const ms = stopTime(L, outcome, rng);
    return { action: { type: 'stopSummon', elapsedMs: ms }, delayMs: ms };
  }

  if (v.phase === 'battle') {
    const b = v.battle;
    const opp = 1 - seat;
    const playable = b.playable;
    if (!playable.length) return { action: { type: 'battlePass' }, delayMs: think };
    const score = game.scoreBattle();
    const ahead = game.leader(score) === seat;
    const ragnarok = game.stageEffect() === 'doubleKO';
    // instants that only matter when losing are worth playing then
    if ((ahead && !ragnarok) || rng() > D.ceChance) return { action: { type: 'battlePass' }, delayMs: think };
    const lowerWins = game.stageEffect() === 'lowerWins';
    const margin = sc => lowerWins ? sc[opp].total - sc[seat].total : sc[seat].total - sc[opp].total;
    const now = margin(score);
    let bestPlay = null;
    for (const ceId of playable) {
      const ce = CE[ceId];
      const after = game.previewCE(seat, ceId);
      let gain = margin(after) - now;
      if (['surviveDefeat', 'necromancy', 'camlann'].includes(ce.effect)) gain += ragnarok ? 120 : 70;
      if (ce.effect === 'gaeBolg') gain += margin(after) >= -100 ? 200 : 0;
      if (ce.effect === 'shapelessIsle') gain += 80;
      if (ce.effect === 'zabaniya') gain += 90;
      if (['kavacha', 'luminosite', 'amarantos'].includes(ce.effect)) gain += 60;
      if (ce.effect === 'blastedTree') gain -= 60;
      if (ce.effect === 'vergAvesta') gain += 80;
      if (ce.effect === 'hundred') gain += 40;
      if (ce.effect === 'blackGrail' && SV[b.servants[seat]].power >= 500 && game.grails(seat) < 2) gain -= 120;
      if (!bestPlay || gain > bestPlay.gain) bestPlay = { gain, action: { type: 'battleCE', ceId } };
    }
    if (!bestPlay || bestPlay.gain <= 0) return { action: { type: 'battlePass' }, delayMs: think };
    return { action: bestPlay.action, delayMs: think };
  }
  return null;
}

module.exports = { decide, waitingOn, buildLoadout, DIFFICULTY };
