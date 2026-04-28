# 🃏 BLUFF — Multiplayer LAN Card Game

## Quick Start (3 Steps)

### Step 1 — Install Node.js
Download from https://nodejs.org → choose **LTS version** → install it.

### Step 2 — Install & Run the game
Open a terminal / command prompt in this folder, then run:

```bash
npm install
node server.js
```

You'll see output like:
```
╔══════════════════════════════════════╗
║       BLUFF — Multiplayer Server     ║
╠══════════════════════════════════════╣
║  Local:   http://localhost:3000      ║
║  Network: http://192.168.1.42:3000   ║  ← Share THIS with friends
╚══════════════════════════════════════╝
```

### Step 3 — Share the Network URL
- **You** open: `http://localhost:3000`
- **Friends** open the `http://192.168.x.x:3000` URL on their phones/laptops
- Everyone must be on the **same WiFi**

---

## How to Play

1. One person clicks **Create Game** → gets a 5-letter code (e.g. `XK7PQ`)
2. Friends click **Join Game** → enter that code + their name
3. Host clicks **Start Game** when everyone is in
4. Each turn: select cards from your hand, declare a rank, click **Play**
5. Anyone can call **BLUFF** on the previous play
   - If it **was** a bluff → the liar takes the pile
   - If it **wasn't** → the accuser takes the pile
6. First player to empty their hand **wins!**

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Friends can't connect | Make sure everyone is on the same WiFi. Try disabling Windows Firewall temporarily. |
| "npm not found" | Install Node.js from nodejs.org first |
| Port 3000 in use | Run `PORT=3001 node server.js` (Mac/Linux) or set env var on Windows |
| Page won't load | Try `http://` not `https://` |

---

## Requirements
- Node.js 16+ 
- All players on same WiFi network
- Any modern browser (Chrome, Safari, Firefox, Edge)
# Anjan-human
