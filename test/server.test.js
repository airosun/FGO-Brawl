const test = require('node:test');
const assert = require('node:assert');
const { io: connect } = require('socket.io-client');
const { server } = require('../server');

const LOADS = [
  { servants: ['artoria-pendragon', 'medusa', 'sasaki-kojiro'], stages: ['fuyuki', 'shinjuku', 'atlantis'], ces: ['heavens-feel', 'rins-pendant', 'parted-sea', 'crown-of-the-star'] },
  { servants: ['emiya', 'cu-chulainn', 'medea'], stages: ['camelot', 'salem', 'sin'], ces: ['jack-o-lantern', 'trueshot', 'covering-fire', 'necromancy'] },
];

test('two players can play a full match over sockets', { timeout: 20000 }, async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  const a = connect(url, { forceNew: true });
  const b = connect(url, { forceNew: true });
  const problems = [];
  const states = [null, null];
  const sockets = [a, b];
  sockets.forEach((s, i) => {
    s.on('problem', m => problems.push(m));
    s.on('state', st => { states[i] = st; step(i); });
  });

  let done;
  const finished = new Promise(r => (done = r));
  let n = 0;
  const lastKey = [null, null];
  const did = [new Set(), new Set()];
  const once = (i, k, fn) => { if (!did[i].has(k)) { did[i].add(k); fn(); } };
  function step(i) {
    const g = states[i] && states[i].game;
    if (!g) return;
    // act at most once per game state (two updates can arrive before ours lands)
    const key = `${g.phase}|${g.turn}|${g.log.length}|${g.battle ? g.battle.toAct + ':' + g.battle.played[0].length + g.battle.played[1].length : ''}`;
    if (key === lastKey[i]) return;
    lastKey[i] = key;
    if (g.phase === 'over') return done(g);
    if (++n > 4000) return done(g);
    const me = g.players[g.you];
    const s = sockets[i];
    const act = a => setImmediate(() => s.emit('action', a));
    if (g.phase === 'loadout' && !me.lockedIn) return once(i, 'loadout', () => act({ type: 'loadout', ...LOADS[i] }));
    if (g.phase === 'setup' && !me.setupPlaced) return once(i, 'setup', () => act({ type: 'placeStage', stageId: me.stages.hand[0] }));
    if (g.phase === 'refill' && g.refillBy === g.you) return act({ type: 'placeStage', stageId: me.stages.hand[0] });
    if (g.phase === 'reaction' && g.reaction.player === g.you) return act({ type: 'passReaction' });
    if (g.phase === 'battle' && g.battle.toAct === g.you) {
      return act(g.battle.playable.length ? { type: 'battleCE', ceId: g.battle.playable[0] } : { type: 'battlePass' });
    }
    if (g.phase === 'turn' && g.current === g.you) {
      const pool = me.servants.hand.length ? me.servants.hand : g.field.filter(f => f.occupant && f.occupant.player === g.you).map(f => f.occupant.servantId);
      const target = g.field.find(f => !(f.occupant && f.occupant.player === g.you)) || g.field.find(f => f.occupant.servantId !== pool[0]);
      return act({ type: 'startSummon', servantId: pool[0], uid: target.uid });
    }
  }

  a.emit('createRoom', { name: 'Alpha', luckMode: true });
  const code = await new Promise(r => a.once('seat', ({ code }) => r(code)));
  b.emit('joinRoom', { code, name: 'Beta' });

  const g = await finished;
  a.close(); b.close();
  await new Promise(r => server.close(r));
  assert.equal(g.phase, 'over', `game stuck in ${g.phase}; problems: ${problems.join(' | ')}`);
  assert.deepEqual(problems, []);
  // opponents never see each other's hands
  assert.equal(states[0].game.players[1].ces.hand, null);
});
