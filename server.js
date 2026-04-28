const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const os = require('os');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname, 'public')));

// ──────────────────────────────────────────────
//  GAME STATE STORE
// ──────────────────────────────────────────────
const sessions = {};   // sessionId → GameSession
const clients  = {};   // clientId  → { ws, sessionId, playerId }

// ──────────────────────────────────────────────
//  DECK HELPERS
// ──────────────────────────────────────────────
const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
const SUITS = ['♠','♥','♦','♣'];

function createDeck() {
  const deck = [];
  for (const suit of SUITS)
    for (const rank of RANKS)
      deck.push({ rank, suit });
  return shuffle(deck);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ──────────────────────────────────────────────
//  SESSION MANAGEMENT
// ──────────────────────────────────────────────
function createSession(hostName) {
  const sessionId = Math.random().toString(36).slice(2, 7).toUpperCase();
  sessions[sessionId] = {
    id: sessionId,
    hostId: null,
    players: [],        // { id, name, hand, eliminated, connected, clientId }
    pile: [],
    currentPlayer: 0,
    round: 1,
    lastClaim: null,    // { playerId, count, rank, actualCards }
    log: [],
    status: 'lobby',    // lobby | playing | finished
    createdAt: Date.now()
  };
  return sessionId;
}

function getSession(id) { return sessions[id] || null; }

function addPlayerToSession(sessionId, clientId, name) {
  const session = getSession(sessionId);
  if (!session) return null;
  if (session.status !== 'lobby') return null;
  if (session.players.length >= 6) return null;

  const playerId = session.players.length;
  session.players.push({
    id: playerId,
    name,
    hand: [],
    eliminated: false,
    connected: true,
    clientId
  });

  if (playerId === 0) session.hostId = clientId;

  clients[clientId] = { ws: clients[clientId]?.ws, sessionId, playerId };
  return playerId;
}

function startGame(sessionId) {
  const session = getSession(sessionId);
  if (!session || session.players.length < 2) return false;

  const deck = createDeck();
  const per = Math.floor(deck.length / session.players.length);
  session.players.forEach((p, i) => {
    p.hand = deck.slice(i * per, (i + 1) * per);
    p.eliminated = false;
  });

  session.pile = [];
  session.currentPlayer = 0;
  session.round = 1;
  session.lastClaim = null;
  session.log = [];
  session.status = 'playing';
  sessionLog(session, 'GAME', `Game started with ${session.players.length} players!`, 'system');
  return true;
}

// ──────────────────────────────────────────────
//  GAME LOGIC
// ──────────────────────────────────────────────
function doPlay(session, playerId, cardIndices, declaredRank) {
  const player = session.players[playerId];
  if (!player || session.currentPlayer !== playerId) return { ok: false, msg: 'Not your turn' };
  if (!RANKS.includes(declaredRank)) return { ok: false, msg: 'Invalid rank' };
  if (!cardIndices.length || cardIndices.length > 4) return { ok: false, msg: 'Play 1–4 cards' };

  const sorted = [...new Set(cardIndices)].sort((a,b) => b - a);
  if (sorted.some(i => i < 0 || i >= player.hand.length)) return { ok: false, msg: 'Invalid card index' };

  const played = sorted.map(i => player.hand[i]);
  sorted.forEach(i => player.hand.splice(i, 1));
  session.pile.push(...played);

  session.lastClaim = { playerId, count: played.length, rank: declaredRank, actualCards: played };
  sessionLog(session, player.name, `played ${played.length} card${played.length!==1?'s':''} claiming ${played.length}×${declaredRank}`);

  if (player.hand.length === 0) {
    resolveWin(session, playerId);
    return { ok: true };
  }

  advanceTurn(session);
  return { ok: true };
}

function doCallBluff(session, accuserId) {
  if (!session.lastClaim) return { ok: false, msg: 'Nothing to call bluff on' };
  if (session.lastClaim.playerId === accuserId) return { ok: false, msg: "Can't call bluff on yourself" };

  const { playerId, count, rank, actualCards } = session.lastClaim;
  const accuser = session.players[accuserId];
  const accused = session.players[playerId];

  const isBluff = actualCards.some(c => c.rank !== rank);
  sessionLog(session, accuser.name, `called BLUFF on ${accused.name}!`, 'bluff');

  let result;
  if (isBluff) {
    sessionLog(session, '🎯 CAUGHT', `${accused.name} was bluffing! Takes the pile (${session.pile.length} cards).`, 'caught');
    accused.hand.push(...session.pile);
    result = { caught: true, accusedName: accused.name, accuserName: accuser.name, pileCount: session.pile.length, actualCards, claimedRank: rank };
  } else {
    sessionLog(session, '😏 WRONG', `${accused.name} was honest! ${accuser.name} takes the pile (${session.pile.length} cards).`, 'bluff');
    accuser.hand.push(...session.pile);
    result = { caught: false, accusedName: accused.name, accuserName: accuser.name, pileCount: session.pile.length, actualCards, claimedRank: rank };
  }

  session.pile = [];
  session.lastClaim = null;
  advanceTurn(session);
  return { ok: true, bluffResult: result };
}

function advanceTurn(session) {
  const alive = session.players.filter(p => !p.eliminated);
  if (alive.length <= 1) { resolveWin(session, alive[0]?.id ?? 0); return; }

  let next = (session.currentPlayer + 1) % session.players.length;
  while (session.players[next].eliminated) next = (next + 1) % session.players.length;
  if (next <= session.currentPlayer) session.round++;
  session.currentPlayer = next;
}

function resolveWin(session, winnerId) {
  const winner = session.players[winnerId];
  session.status = 'finished';
  sessionLog(session, '🏆 WINNER', `${winner.name} wins the game!`, 'system');
  broadcastSession(session, { type: 'gameOver', winnerId, winnerName: winner.name });
}

function sessionLog(session, actor, msg, type = '') {
  session.log.push({ actor, msg, type, time: Date.now() });
  if (session.log.length > 100) session.log.shift();
}

// ──────────────────────────────────────────────
//  BROADCAST
// ──────────────────────────────────────────────
function broadcastSession(session, extra = {}) {
  session.players.forEach(player => {
    const cid = player.clientId;
    const c = clients[cid];
    if (!c || !c.ws || c.ws.readyState !== WebSocket.OPEN) return;

    // Build player-specific view (only their own hand revealed)
    const view = buildStateView(session, player.id);
    send(c.ws, { type: 'state', ...view, ...extra });
  });
}

function buildStateView(session, forPlayerId) {
  return {
    sessionId: session.id,
    status: session.status,
    round: session.round,
    currentPlayer: session.currentPlayer,
    lastClaim: session.lastClaim ? {
      playerId: session.lastClaim.playerId,
      count: session.lastClaim.count,
      rank: session.lastClaim.rank
      // actualCards hidden from players
    } : null,
    pileCount: session.pile.length,
    log: session.log.slice(-30),
    players: session.players.map(p => ({
      id: p.id,
      name: p.name,
      handCount: p.hand.length,
      eliminated: p.eliminated,
      connected: p.connected,
      isYou: p.id === forPlayerId,
      hand: p.id === forPlayerId ? p.hand : undefined
    }))
  };
}

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function broadcastLobby(session) {
  session.players.forEach(player => {
    const c = clients[player.clientId];
    if (!c?.ws || c.ws.readyState !== WebSocket.OPEN) return;
    send(c.ws, {
      type: 'lobby',
      sessionId: session.id,
      players: session.players.map(p => ({ id: p.id, name: p.name, connected: p.connected })),
      isHost: player.clientId === session.hostId,
      yourId: player.id
    });
  });
}

// ──────────────────────────────────────────────
//  WEBSOCKET HANDLER
// ──────────────────────────────────────────────
wss.on('connection', (ws) => {
  const clientId = uuidv4();
  clients[clientId] = { ws, sessionId: null, playerId: null };

  send(ws, { type: 'connected', clientId });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    const client = clients[clientId];

    switch (msg.type) {

      case 'createSession': {
        const name = (msg.name || 'Host').slice(0, 16);
        const sid = createSession(name);
        const pid = addPlayerToSession(sid, clientId, name);
        clients[clientId] = { ws, sessionId: sid, playerId: pid };
        send(ws, { type: 'sessionCreated', sessionId: sid, playerId: pid });
        broadcastLobby(getSession(sid));
        break;
      }

      case 'joinSession': {
        const sid = (msg.sessionId || '').toUpperCase().trim();
        const name = (msg.name || 'Guest').slice(0, 16);
        const session = getSession(sid);
        if (!session) { send(ws, { type: 'error', msg: 'Session not found. Check the code.' }); break; }
        if (session.status !== 'lobby') { send(ws, { type: 'error', msg: 'Game already started.' }); break; }
        if (session.players.length >= 6) { send(ws, { type: 'error', msg: 'Session is full (max 6 players).' }); break; }
        const pid = addPlayerToSession(sid, clientId, name);
        clients[clientId] = { ws, sessionId: sid, playerId: pid };
        send(ws, { type: 'sessionJoined', sessionId: sid, playerId: pid });
        broadcastLobby(session);
        break;
      }

      case 'startGame': {
        const session = getSession(client.sessionId);
        if (!session) break;
        if (session.hostId !== clientId) { send(ws, { type: 'error', msg: 'Only the host can start.' }); break; }
        if (session.players.length < 2) { send(ws, { type: 'error', msg: 'Need at least 2 players.' }); break; }
        startGame(session.id);
        broadcastSession(session, { type: 'gameStarted' });
        break;
      }

      case 'playCards': {
        const session = getSession(client.sessionId);
        if (!session || session.status !== 'playing') break;
        const result = doPlay(session, client.playerId, msg.cardIndices, msg.declaredRank);
        if (!result.ok) { send(ws, { type: 'error', msg: result.msg }); break; }
        broadcastSession(session);
        break;
      }

      case 'callBluff': {
        const session = getSession(client.sessionId);
        if (!session || session.status !== 'playing') break;
        if (session.currentPlayer !== client.playerId) { send(ws, { type: 'error', msg: 'Not your turn' }); break; }
        const result = doCallBluff(session, client.playerId);
        if (!result.ok) { send(ws, { type: 'error', msg: result.msg }); break; }
        broadcastSession(session, result.bluffResult ? { type: 'bluffResult', ...result.bluffResult } : {});
        break;
      }

      case 'passTurn': {
        const session = getSession(client.sessionId);
        if (!session || session.status !== 'playing') break;
        if (session.currentPlayer !== client.playerId) break;
        const player = session.players[client.playerId];
        sessionLog(session, player.name, 'passed the turn.');
        advanceTurn(session);
        broadcastSession(session);
        break;
      }

      case 'restartGame': {
        const session = getSession(client.sessionId);
        if (!session || session.hostId !== clientId) break;
        startGame(session.id);
        broadcastSession(session, { type: 'gameStarted' });
        break;
      }

      case 'ping':
        send(ws, { type: 'pong' });
        break;
    }
  });

  ws.on('close', () => {
    const c = clients[clientId];
    if (c?.sessionId) {
      const session = getSession(c.sessionId);
      if (session && c.playerId != null) {
        const player = session.players[c.playerId];
        if (player) {
          player.connected = false;
          sessionLog(session, player.name, 'disconnected.', 'system');
          if (session.status === 'lobby') broadcastLobby(session);
          else broadcastSession(session);
        }
      }
    }
    delete clients[clientId];
  });
});

// ──────────────────────────────────────────────
//  CLEANUP OLD SESSIONS (every 30 min)
// ──────────────────────────────────────────────
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000; // 2 hours
  Object.keys(sessions).forEach(id => {
    if (sessions[id].createdAt < cutoff) delete sessions[id];
  });
}, 30 * 60 * 1000);

// ──────────────────────────────────────────────
//  START SERVER
// ──────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║       BLUFF — Multiplayer Server     ║');
  console.log('╠══════════════════════════════════════╣');
  console.log(`║  Local:   http://localhost:${PORT}       ║`);

  // Show LAN IPs
  const nets = os.networkInterfaces();
  Object.values(nets).forEach(list => {
    list.forEach(n => {
      if (n.family === 'IPv4' && !n.internal) {
        const ip = `http://${n.address}:${PORT}`;
        const padded = ip.padEnd(30);
        console.log(`║  Network: ${padded} ║`);
      }
    });
  });

  console.log('╚══════════════════════════════════════╝');
  console.log('\n  Share the Network URL with friends on the same WiFi!\n');
});
