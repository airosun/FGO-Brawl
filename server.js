// FGO-Brawl server: Express serves the page, Socket.IO runs the rooms.
// The rules engine (src/engine.js) is the only source of truth; clients only
// ever see the view the engine builds for them.

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Game, RuleError, SERVANTS, STAGES, CES, SETTINGS } = require('./src/engine');
const cpu = require('./src/cpu');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
// image-layout.json is read on each request so a new file shows up without code changes
const readLayout = () => { try { return JSON.parse(require('fs').readFileSync(path.join(__dirname, 'data', 'image-layout.json'), 'utf8')); } catch { return { sprites: {}, cards: {} }; } };
app.get('/api/data', (_req, res) => res.json({ servants: SERVANTS, stages: STAGES, ces: CES, settings: SETTINGS, layout: readLayout() }));
app.get('/healthz', (_req, res) => res.send('ok'));

const rooms = new Map(); // code -> room

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  while (rooms.has(code));
  return code;
}

function broadcast(room, events = []) {
  room.seats.forEach((seat, i) => {
    if (!seat || !seat.socketId) return;
    const sock = io.sockets.sockets.get(seat.socketId);
    if (!sock) return;
    const lobby = { code: room.code, seats: room.seats.map(s => s && { name: s.name, connected: !!s.socketId || !!s.cpu, cpu: !!s.cpu }), luckMode: room.luckMode, cpuLevel: room.cpuLevel || null };
    sock.emit('state', { lobby, game: room.game ? room.game.viewFor(i) : null });
    // private events (like a Meditation peek) go only to their player
    events.filter(e => e.player === undefined || e.type !== 'peek' || e.player === i).forEach(e => sock.emit('event', e));
  });
  scheduleSummonTimeout(room);
  // give human players time to watch the animations before the CPU moves again
  const FX_MS = { manifest: 1200, battleStarted: 1800, cePlayed: 1400, battleResult: 4200 };
  // Götterdämmerung plays longer animations (Ragnarök on the reveal and the double KO)
  const ragnarok = e => (e.type === 'battleStarted' && e.stageId === 'gotterdammerung') || (e.type === 'battleResult' && e.doubleKO);
  room.fxDelay = events.reduce((sum, e) => sum + (ragnarok(e) ? 3600 : FX_MS[e.type] || 0), 0);
  scheduleCpu(room);
}

// Let the CPU seat take its next action after a short "thinking" pause.
function scheduleCpu(room) {
  const g = room.game;
  const seat = room.seats.findIndex(s => s && s.cpu);
  if (!g || seat < 0 || g.phase === 'over' || room.cpuTimer) return;
  const move = cpu.decide(g, seat, room.cpuLevel);
  if (!move) return;
  room.cpuTimer = setTimeout(() => {
    room.cpuTimer = null;
    if (room.game !== g) return;
    try {
      const a = { ...move.action, now: Date.now() };
      broadcast(room, g.act(seat, a));
    } catch (e) {
      console.error('CPU move failed:', e.message);
      // fall back to a safe move so the game never stalls
      try {
        if (g.phase === 'battle' && g.battle.toAct === seat) broadcast(room, g.act(seat, { type: 'battlePass' }));
        else if (g.phase === 'reaction') broadcast(room, g.act(seat, { type: 'passReaction' }));
        else if (g.phase === 'summon') broadcast(room, g.act(seat, { type: 'stopSummon', elapsedMs: 0, now: Date.now() }));
      } catch (e2) { console.error('CPU fallback failed:', e2.message); }
      scheduleCpu(room);
    }
  }, move.delayMs + (move.action.type === 'stopSummon' ? 0 : room.fxDelay || 0));
  room.fxDelay = 0;
}

function scheduleSummonTimeout(room) {
  clearTimeout(room.summonTimer);
  const g = room.game;
  if (!g || g.phase !== 'summon') return;
  const ms = g.summon.timeLimitSeconds * 1000 + 600 - (Date.now() - g.summon.startedAt);
  room.summonTimer = setTimeout(() => {
    if (room.game !== g || g.phase !== 'summon') return;
    broadcast(room, g.timeoutSummon());
  }, Math.max(0, ms));
}

function startGame(room) {
  room.game = new Game({ names: room.seats.map(s => s.name), luckMode: room.luckMode, seed: crypto.randomInt(2 ** 31) });
}

io.on('connection', socket => {
  let room = null;
  let seatIndex = -1;

  const err = msg => socket.emit('problem', msg);

  function sit(r, i, name, token) {
    room = r;
    seatIndex = i;
    r.seats[i] = { name, token, socketId: socket.id };
    clearTimeout(r.forfeitTimers?.[i]);
    socket.join(r.code);
    socket.emit('seat', { code: r.code, seat: i, token });
  }

  socket.on('createRoom', ({ name, luckMode, vsCpu, cpuLevel } = {}) => {
    name = String(name || '').trim().slice(0, 20) || 'Master 1';
    const r = { code: makeCode(), seats: [null, null], game: null, luckMode: !!luckMode, forfeitTimers: [] };
    rooms.set(r.code, r);
    sit(r, 0, name, crypto.randomUUID());
    if (vsCpu) {
      r.cpuLevel = cpu.DIFFICULTY[cpuLevel] ? cpuLevel : 'normal';
      const label = { easy: 'Easy', normal: 'Normal', hard: 'Hard' }[r.cpuLevel];
      r.seats[1] = { name: `CPU (${label})`, cpu: true, socketId: null, token: null };
      startGame(r);
    }
    broadcast(r);
  });

  socket.on('joinRoom', ({ code, name, token } = {}) => {
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return err('No room with that code.');
    name = String(name || '').trim().slice(0, 20) || 'Master 2';
    // rejoin your old seat after a refresh or disconnect
    const back = r.seats.findIndex(s => s && token && s.token === token);
    if (back >= 0) { sit(r, back, r.seats[back].name, token); return broadcast(r); }
    const free = r.seats.findIndex(s => !s);
    if (free < 0) return err('That room is full.');
    sit(r, free, name, crypto.randomUUID());
    if (r.seats.every(Boolean) && !r.game) startGame(r);
    broadcast(r);
  });

  socket.on('action', action => {
    if (!room || !room.game) return err('Join a game first.');
    try {
      const a = { ...action };
      if (a.type === 'startSummon' || a.type === 'stopSummon') a.now = Date.now();
      broadcast(room, room.game.act(seatIndex, a));
    } catch (e) {
      if (e instanceof RuleError) return err(e.message);
      console.error(e);
      err('Something went wrong on the server.');
    }
  });

  // Random team: close to the Power budget, with Singularities and CEs that suit it.
  socket.on('randomTeam', (_payload, reply) => {
    if (typeof reply === 'function') reply(cpu.buildLoadout(Math.random, SETTINGS.powerBudget));
  });

  socket.on('rematch', () => {
    if (!room || !room.game || room.game.phase !== 'over') return;
    room.rematch = room.rematch || new Set();
    room.rematch.add(seatIndex);
    room.seats.forEach((s, i) => { if (s && s.cpu) room.rematch.add(i); });
    if (room.rematch.size === 2) { room.rematch = null; startGame(room); }
    broadcast(room);
  });

  socket.on('disconnect', () => {
    if (!room || seatIndex < 0 || !room.seats[seatIndex]) return;
    const r = room;
    const i = seatIndex;
    r.seats[i].socketId = null;
    broadcast(r);
    const secs = SETTINGS.disconnectForfeitSeconds;
    r.forfeitTimers[i] = setTimeout(() => {
      if (r.seats[i] && !r.seats[i].socketId) {
        if (r.game && r.game.phase !== 'over') broadcast(r, r.game.act(i, { type: 'forfeit' }));
        if (r.seats.every(s => !s || s.cpu || !s.socketId)) { clearTimeout(r.cpuTimer); rooms.delete(r.code); }
      }
    }, secs * 1000);
    r.forfeitTimers[i].unref?.();
  });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) server.listen(PORT, () => console.log(`FGO-Brawl on http://localhost:${PORT}`));
module.exports = { server, rooms };
