const test = require('node:test');
const assert = require('node:assert');
const { Game } = require('../src/engine');
const cpu = require('../src/cpu');

test('random loadouts are always legal', () => {
  for (let i = 0; i < 40; i++) {
    const g = new Game({ seed: i });
    assert.doesNotThrow(() => g.act(0, { type: 'loadout', ...cpu.buildLoadout() }));
  }
});

for (const level of ['easy', 'normal', 'hard']) {
  test(`CPU vs CPU (${level}) always finishes`, () => {
    for (let i = 0; i < 40; i++) {
      const g = new Game({ seed: 100 + i, luckMode: i % 2 === 0 });
      let n = 0, now = 0;
      while (g.phase !== 'over' && n++ < 3000) {
        const s = cpu.waitingOn(g)[0];
        const m = cpu.decide(g, s, level);
        now += 1000;
        g.act(s, { ...m.action, now: m.action.type === 'stopSummon' ? now + m.action.elapsedMs : now });
      }
      assert.equal(g.phase, 'over');
    }
  });
}
