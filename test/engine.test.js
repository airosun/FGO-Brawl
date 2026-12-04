const test = require('node:test');
const assert = require('node:assert');
const { Game, RuleError } = require('../src/engine');

// Artoria 560 + Medusa 450 + Kojirō 380 = 1390; EMIYA 500 + Cú 460 + Medea 450 = 1410
const LOAD_A = { servants: ['artoria-pendragon', 'medusa', 'sasaki-kojiro'], stages: ['fuyuki', 'shinjuku', 'atlantis'], ces: ['heavens-feel', 'rins-pendant', 'dragons-meridian', 'crown-of-the-star'] };
const LOAD_B = { servants: ['emiya', 'cu-chulainn', 'medea'], stages: ['camelot', 'salem', 'anastasia'], ces: ['jack-o-lantern', 'trueshot', 'covering-fire', 'fruitful'] };

function setUp(opts = {}, a = LOAD_A, b = LOAD_B) {
  const g = new Game({ seed: 7, ...opts });
  g.act(0, { type: 'loadout', ...a });
  g.act(1, { type: 'loadout', ...b });
  g.act(0, { type: 'placeStage', stageId: a.stages[0] });
  g.act(1, { type: 'placeStage', stageId: b.stages[0] });
  return g;
}

// Stop the marker exactly at the zone's centre (a Perfect summon) or far outside it.
function summon(g, servantId, uid, where = 'perfect') {
  const p = g.current;
  g.act(p, { type: 'startSummon', servantId, uid, now: 0 });
  if (g.phase !== 'summon') return;
  const L = g.summon;
  let best = null;
  for (let ms = 0; ms <= 4000; ms++) {
    const d = Math.abs(Game.markerAt(L, ms / 1000) - L.zoneCenter);
    const score = where === 'perfect' ? d : where === 'hit' ? Math.abs(d - (L.perfectWidth + L.zoneWidth) / 4) : -d;
    if (!best || score < best.score) best = { ms, score };
  }
  g.act(p, { type: 'stopSummon', elapsedMs: best.ms, now: best.ms });
}

// Put p's servant on a Singularity, then summon q's servant onto it to start a battle.
function battle(g, pServant, qServant, where = 'hit') {
  const p = g.current;
  const slot = g.field[0];
  summon(g, pServant, slot.uid, 'hit');
  assert.equal(g.current, 1 - p);
  summon(g, qServant, slot.uid, where);
  return { attacker: 1 - p, defender: p, slot };
}

test('rejects a loadout over the Power budget', () => {
  const g = new Game();
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, servants: ['artoria-pendragon', 'emiya', 'heracles'] }), /over the 1500 budget/);
});

test('rejects two Singularities of the same frame, too many CEs, over-cost CEs and stray Bond CEs', () => {
  const g = new Game();
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, stages: ['fuyuki', 'orleans', 'atlantis'] }), /1 Lostbelt/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, ces: ['fruitful', 'meditation', 'preemption', 'trueshot', 'parted-sea', 'gandr'] }), /at most 5/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, ces: ['heavens-feel', 'the-black-grail', 'kaleidoscope'] }), /cost 36/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, ces: ['castle-of-snow'] }), /needs Heracles/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, ces: ['crown-of-the-star', 'shapeless-isle'] }), /at most 1 Bond/);
});

test('fewer than 5 CEs (even none) is fine', () => {
  const g = new Game();
  g.act(0, { type: 'loadout', ...LOAD_A, ces: [] });
  assert.ok(g.players[0].loadout);
});

test('setup leads into the first turn with 2 face-down Singularities', () => {
  const g = setUp();
  assert.equal(g.phase, 'turn');
  assert.equal(g.field.length, 2);
  assert.ok(g.field.every(f => !f.faceUp));
});

test('a servant that fails to manifest rests until the hand is empty', () => {
  const g = setUp();
  const p = g.current;
  const f = g.players[p].servants.hand[0];
  summon(g, f, g.field[0].uid, 'miss');
  assert.ok(!g.players[p].servants.hand.includes(f));
  assert.deepEqual(g.players[p].servants.resting, [f]);
  assert.equal(g.current, 1 - p);
  assert.match(g.log.join('\n'), /failed to manifest/);
});

test('after 2 failures in a row the next summon is forced, at -30 in its battle', () => {
  const g = setUp();
  const p = g.current;
  const [a, b, c] = g.players[p].servants.hand;
  summon(g, a, g.field[0].uid, 'miss');
  summon(g, g.players[1 - p].servants.hand[0], g.field[1].uid, 'hit');
  summon(g, b, g.field[0].uid, 'miss');
  const q = 1 - p;
  summon(g, g.players[q].servants.hand[0], g.field[0].uid, 'miss');
  g.act(p, { type: 'startSummon', servantId: c, uid: g.field[1].uid, now: 0 });
  assert.equal(g.phase, 'battle');
  const s = g.scoreBattle();
  assert.ok(s[p].lines.some(([l, v]) => /Forced manifestation/.test(l) && v === -30));
});

test('class affinity goes both ways: Saber +50, Lancer -50', () => {
  const g = setUp({ seed: 3 });
  g.current = 0;
  battle(g, 'artoria-pendragon', 'cu-chulainn');
  const s = g.scoreBattle();
  assert.ok(s[0].lines.some(([l, v]) => /Saber vs Lancer/.test(l) && v === 50));
  assert.ok(s[1].lines.some(([l, v]) => /Lancer is weak to Saber/.test(l) && v === -50));
});

test('Berserker: both sides get +100 (Mad Enhancement and the Berserker weakness)', () => {
  const A = { ...LOAD_A, servants: ['heracles', 'medusa', 'sasaki-kojiro'], ces: ['fruitful'] };
  const B = { ...LOAD_B, servants: ['emiya', 'cu-chulainn', 'medea'], ces: ['fruitful', 'holy-shroud-of-magdalene'] };
  let g = setUp({}, B, A); g.current = 0;
  battle(g, 'emiya', 'heracles');
  let s = g.scoreBattle();
  assert.ok(s[1].lines.some(([l, v]) => l === 'Mad Enhancement' && v === 100));
  assert.ok(s[0].lines.some(([l, v]) => l === "Berserker's weakness" && v === 100));
  // a Berserker with Holy Shroud keeps Mad Enhancement and takes away the opponent's +100
  const A2 = { ...A, ces: ['holy-shroud-of-magdalene'] };
  g = setUp({}, A2, { ...B, ces: ['fruitful'] }); g.current = 1;
  battle(g, 'emiya', 'heracles');
  g.act(0, { type: 'battleCE', ceId: 'holy-shroud-of-magdalene' });
  s = g.battle ? g.scoreBattle() : g.lastBattle.score;
  assert.ok(s[0].lines.some(([l, v]) => l === 'Mad Enhancement' && v === 100));
  assert.ok(s[1].lines.some(([l, v]) => /Berserker's weakness \(blocked/.test(l) && v === 0));
});

test('Alter Ego: +50 against Cavalry, -50 against Knights, and the other side stays neutral', () => {
  const { classLines, SETTINGS } = require('../src/engine');
  const sum = (a, b) => classLines(SETTINGS, a, b).reduce((t, [, v]) => t + v, 0);
  assert.equal(sum('Alter Ego', 'Rider'), 50);
  assert.equal(sum('Rider', 'Alter Ego'), 0);
  assert.equal(sum('Alter Ego', 'Saber'), -50);
  assert.equal(sum('Saber', 'Alter Ego'), 0);
  assert.equal(sum('Alter Ego', 'Foreigner'), 50);
  assert.equal(sum('Pretender', 'Alter Ego'), 50);
});

test('winning a battle takes the Holy Grail and defeats the loser', () => {
  const g = setUp(); g.current = 0;
  const { slot } = battle(g, 'artoria-pendragon', 'medea');
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.deepEqual(g.players[0].stages.won, [slot.stageId]);
  assert.deepEqual(g.players[1].servants.defeated, ['medea']);
  assert.match(g.log.join('\n'), /takes the Holy Grail of/);
});

test('Instant CEs play on top of a Battle CE in the same battle', () => {
  const g = setUp(); g.current = 1;
  battle(g, 'emiya', 'artoria-pendragon', 'perfect'); // Artoria's first battle, after a Perfect summon
  assert.equal(g.battle.toAct, 0);
  g.act(0, { type: 'battleCE', ceId: 'heavens-feel' });
  g.act(1, { type: 'battlePass' });
  const playable = g.viewFor(0).battle.playable;
  assert.ok(playable.includes('rins-pendant') && playable.includes('dragons-meridian'));
  assert.ok(!playable.includes('crown-of-the-star'), 'Battle CE limit is used up');
  g.act(0, { type: 'battleCE', ceId: 'rins-pendant' });
  const s = g.scoreBattle();
  assert.ok(s[0].lines.some(([l, v]) => l === "Rin's Pendant" && v === 70));
});

test('Trueshot cancels an Instant CE; Covering Fire answers a Battle CE', () => {
  const g = setUp(); g.current = 1;
  battle(g, 'emiya', 'artoria-pendragon', 'perfect');
  g.act(0, { type: 'battleCE', ceId: 'heavens-feel' });
  assert.ok(g.viewFor(1).battle.playable.includes('covering-fire'));
  g.act(1, { type: 'battleCE', ceId: 'covering-fire' });
  g.act(0, { type: 'battleCE', ceId: 'rins-pendant' });
  g.act(1, { type: 'battleCE', ceId: 'trueshot' });
  const s = g.scoreBattle();
  assert.ok(s[0].lines.some(([l]) => l === "Rin's Pendant (cancelled)"));
  assert.ok(s[1].lines.some(([l, v]) => l === 'Covering Fire' && v === 100));
});

test('Anastasia: no CEs at all, instants included', () => {
  const B = { ...LOAD_B, stages: ['anastasia', 'salem', 'camelot'] };
  const g = setUp({}, LOAD_A, B); g.current = 1;
  const slot = g.field.find(f => f.stageId === 'anastasia');
  summon(g, 'emiya', slot.uid, 'hit');
  summon(g, 'artoria-pendragon', slot.uid, 'perfect');
  assert.equal(g.phase, 'battle', 'the battle still opens so both Masters can see it');
  assert.deepEqual(g.viewFor(0).battle.playable, [], 'no CEs on Anastasia, instants included');
  g.act(0, { type: 'battlePass' });
  g.act(1, { type: 'battlePass' });
  assert.notEqual(g.phase, 'battle');
});

test('Parted Sea: the defender evades and the attacker goes back to its hand', () => {
  const B = { ...LOAD_B, ces: ['parted-sea'] };
  const g = setUp({}, LOAD_A, B); g.current = 1;
  const slot = g.field[0];
  summon(g, 'emiya', slot.uid, 'hit');
  summon(g, 'artoria-pendragon', slot.uid, 'hit');
  assert.equal(g.phase, 'reaction');
  g.act(1, { type: 'evade', ceId: 'parted-sea' });
  assert.ok(g.players[0].servants.hand.includes('artoria-pendragon'));
  assert.equal(slot.occupant.servantId, 'emiya');
  assert.equal(g.current, 1);
});

test("Heracles' Castle of Snow saves him once from the CE hand", () => {
  const A = { ...LOAD_A, servants: ['heracles', 'medusa', 'sasaki-kojiro'], ces: ['castle-of-snow'] };
  const B = { ...LOAD_B, ces: ['heavens-feel', 'jack-o-lantern'] };
  const g = setUp({}, A, B); g.current = 0;
  battle(g, 'heracles', 'emiya');
  while (g.phase === 'battle') { const p = g.battle.toAct; const pl = g.viewFor(p).battle.playable; g.act(p, pl.length ? { type: 'battleCE', ceId: pl[0] } : { type: 'battlePass' }); }
  assert.ok(g.players[0].servants.hand.includes('heracles'));
  assert.ok(g.players[0].ces.used.includes('castle-of-snow'));
});

test("Cú Chulainn's Gáe Bolg turns a close loss into a win", () => {
  const A = { ...LOAD_A, servants: ['artoria-pendragon', 'medusa', 'sasaki-kojiro'], ces: [] };
  const B = { ...LOAD_B, ces: ['star-of-prophecy'] };
  const g = setUp({}, A, B); g.current = 1;
  const { slot } = battle(g, 'cu-chulainn', 'medusa'); // Medusa 450 vs Cú 460: close
  g.act(0, { type: 'battlePass' }); // Medusa's Master has nothing to play: Next
  g.act(1, { type: 'battleCE', ceId: 'star-of-prophecy' });
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.deepEqual(g.players[1].stages.won, [slot.stageId]);
});

test('Götterdämmerung defeats both servants and nobody gets the Holy Grail', () => {
  const B = { ...LOAD_B, stages: ['camelot', 'salem', 'gotterdammerung'] };
  const g = new Game({ seed: 7 });
  g.act(0, { type: 'loadout', ...LOAD_A });
  g.act(1, { type: 'loadout', ...B });
  g.act(0, { type: 'placeStage', stageId: 'fuyuki' });
  g.act(1, { type: 'placeStage', stageId: 'gotterdammerung' });
  g.current = 1;
  const slot = g.field.find(f => f.stageId === 'gotterdammerung');
  summon(g, 'emiya', slot.uid, 'hit');
  summon(g, 'artoria-pendragon', slot.uid, 'hit');
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.deepEqual(g.players[0].servants.defeated, ['artoria-pendragon']);
  assert.deepEqual(g.players[1].servants.defeated, ['emiya']);
  assert.equal(g.players[0].stages.won.length + g.players[1].stages.won.length, 0);
});

test('3 Holy Grails win the game', () => {
  const g = setUp();
  g.players[0].stages.won = ['a', 'b', 'c'];
  g.events = [];
  assert.equal(g.checkWin(), true);
  assert.equal(g.winner, 0);
  assert.match(g.endReason, /3 Holy Grails/);
});

test('defeating the whole enemy team wins the game', () => {
  const g = setUp(); g.current = 0;
  const p1 = g.players[1];
  p1.servants.defeated = ['emiya', 'cu-chulainn']; p1.servants.hand = ['medea'];
  battle(g, 'artoria-pendragon', 'medea');
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 0);
  assert.match(g.endReason, /whole team/);
});

test('opponents never see each other\'s hands', () => {
  const g = setUp();
  const v = g.viewFor(0);
  assert.equal(v.players[1].ces.hand, null);
  assert.equal(v.players[1].servants.hand, null);
  assert.ok(Array.isArray(v.players[0].ces.hand));
});

test("Lancelot's Knight of Owner takes the opponent's Battle CE", () => {
  const A = { ...LOAD_A, servants: ['lancelot', 'medusa', 'sasaki-kojiro'], ces: ['black-knights-helmet'] };
  const B = { ...LOAD_B, ces: ['jack-o-lantern'] };
  const g = setUp({}, A, B); g.current = 1;
  battle(g, 'emiya', 'lancelot');
  assert.deepEqual(g.viewFor(0).battle.playable, []); // Lancelot can't play the helmet before EMIYA plays something
  g.act(0, { type: 'battlePass' });
  g.act(1, { type: 'battleCE', ceId: 'jack-o-lantern' });
  g.act(0, { type: 'battleCE', ceId: 'black-knights-helmet' });
  const s = g.battle ? g.scoreBattle() : g.lastBattle.score;
  assert.ok(s[1].lines.some(([l]) => l === "Jack-o'-lantern (cancelled)"));
  assert.ok(s[0].lines.some(([l, v]) => l === "Knight of Owner: Jack-o'-lantern" && v === 100));
});

test("Diarmuid's Gáe Dearg removes the opponent's Singularity bonus", () => {
  const A = { ...LOAD_A, ces: ['fruitful'] };
  const B = { ...LOAD_B, servants: ['diarmuid', 'cu-chulainn', 'medea'], ces: ['knights-oath'] };
  const g = setUp({}, A, B); g.current = 0;
  battle(g, 'artoria-pendragon', 'diarmuid');
  g.act(1, { type: 'battleCE', ceId: 'knights-oath' });
  const s = g.scoreBattle();
  assert.ok(s[0].lines.some(([l, v]) => /cut by Gáe Dearg/.test(l) && v === 0));
});

test('Extra triangle: Avenger beats Ruler (and Ruler beats Moon Cancer)', () => {
  const { affinityBeats, SETTINGS } = require('../src/engine');
  assert.equal(affinityBeats(SETTINGS, 'Ruler', 'Moon Cancer'), 'affinity');
  assert.equal(affinityBeats(SETTINGS, 'Moon Cancer', 'Avenger'), 'affinity');
  assert.equal(affinityBeats(SETTINGS, 'Avenger', 'Ruler'), 'affinity');
  assert.equal(affinityBeats(SETTINGS, 'Ruler', 'Saber'), null);
});

test("EMIYA's Arts/Buster NP gets +150 from both Projection and Verdant Sound", () => {
  const g = new Game();
  const c = { me: require('../data/servants.json').find(s => s.id === 'emiya') };
  const ce = id => require('../src/engine').CES.find(x => x.id === id);
  assert.equal(g.cePower(ce('projection'), c), 150);
  assert.equal(g.cePower(ce('verdant-sound-of-destruction'), c), 150);
  assert.equal(g.cePower(ce('gandr'), c), 50);
});

test("Angra Mainyu's Verg Avesta takes the winner down with him", () => {
  const A = { ...LOAD_A, servants: ['angra-mainyu', 'medusa', 'sasaki-kojiro'], ces: ['final-fragment'] };
  const B = { ...LOAD_B, ces: ['fruitful'] };
  const g = setUp({}, A, B); g.current = 1;
  battle(g, 'emiya', 'angra-mainyu');
  while (g.phase === 'battle') { const p = g.battle.toAct; const pl = g.viewFor(p).battle.playable; g.act(p, pl.length ? { type: 'battleCE', ceId: pl[0] } : { type: 'battlePass' }); }
  assert.ok(g.players[0].servants.defeated.includes('angra-mainyu'));
  assert.ok(g.players[1].servants.defeated.includes('emiya'));
  assert.equal(g.players[1].stages.won.length, 1);
});

test('Mystic Eyes of Distortion flips class affinity for the servant behind on it', () => {
  const A = { ...LOAD_A, ces: ['fruitful'] };
  const B = { ...LOAD_B, ces: ['mystic-eyes-of-distortion', 'fruitful'] };
  const g = setUp({}, A, B); g.current = 0;
  battle(g, 'artoria-pendragon', 'cu-chulainn'); // Cú (Lancer) is weak to Saber
  assert.ok(g.viewFor(1).battle.playable.includes('mystic-eyes-of-distortion'));
  g.act(1, { type: 'battleCE', ceId: 'mystic-eyes-of-distortion' });
  assert.equal(g.affinitySum(1), 50);
  assert.equal(g.affinitySum(0), -50);
});

test("BB's C.C.C. swaps printed Power", () => {
  const A = { ...LOAD_A, servants: ['bb', 'medusa', 'sasaki-kojiro'], ces: ['a-dream-by-the-wayside'] };
  const B = { ...LOAD_B, ces: ['fruitful'] };
  const g = setUp({}, A, B); g.current = 1;
  battle(g, 'medea', 'bb');
  g.act(0, { type: 'battleCE', ceId: 'a-dream-by-the-wayside' });
  const s = g.battle ? g.scoreBattle() : g.lastBattle.score;
  assert.ok(s[0].lines.some(([l, v]) => /swapped by C.C.C./.test(l) && v === 450));
});

test('a battle with no CEs to play still opens, and each side presses Next', () => {
  const A = { ...LOAD_A, ces: [] };
  const B = { ...LOAD_B, ces: [] };
  const g = setUp({}, A, B); g.current = 0;
  battle(g, 'artoria-pendragon', 'medea');
  assert.equal(g.phase, 'battle');
  assert.ok(g.viewFor(0).battle.score);
  g.act(g.battle.toAct, { type: 'battlePass' });
  assert.equal(g.phase, 'battle');
  g.act(g.battle.toAct, { type: 'battlePass' });
  assert.notEqual(g.phase, 'battle');
});

test('affinity table: Beasts, Shielder and the Foreigner matchups', () => {
  const { classLines, SETTINGS } = require('../src/engine');
  const sum = (a, b) => classLines(SETTINGS, a, b).reduce((t, [, v]) => t + v, 0);
  assert.equal(sum('Shielder', 'Berserker'), 0);
  assert.equal(sum('Berserker', 'Shielder'), 0);
  assert.equal(sum('Berserker', 'Foreigner'), -50);
  assert.equal(sum('Saber', 'Ruler'), -50);
  assert.equal(sum('Ruler', 'Saber'), 0);
  assert.equal(sum('Beast-D', 'Berserker'), 50);
  assert.equal(sum('Avenger', 'Beast-S'), 50);
  assert.equal(sum('Beast-S', 'Avenger'), -50);
  assert.equal(sum('Foreigner', 'Foreigner'), 100);
});
