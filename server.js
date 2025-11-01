// server.js — Simple 4-player Call Break (Call Break / Call-Bridge variant) + Socket.IO v4
import express from "express";
import http from "http";
import { Server } from "socket.io";

const app = express();
app.get("/", (_, res) => res.send("✅ Simple4Player server running."));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: [
      "https://launch.playcanvas.com",
      "https://playcanv.as",
      "https://playcanvas.com",
      "http://localhost:3000"
    ],
    methods: ["GET", "POST"]
  }
});

// -------- In-memory rooms --------
/** rooms[roomCode] = {
 *   players: [{id,name,ready}], state: { ... see below ... }
 * }
 */
const rooms = Object.create(null);

// ---------- Helpers ----------
const SUITS = ["S", "H", "D", "C"];
const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
const rv = (c) => RANKS.indexOf(c.slice(0,-1));
const suit = (c) => c.slice(-1);
const short = (id) => id?.slice(0,6) || "";

function seedShuffle(seed=Date.now()>>>0){
  function rnd(){ seed^=seed<<13; seed>>>=0; seed^=seed>>17; seed>>>=0; seed^=seed<<5; seed>>>=0; return (seed>>>0)/0x100000000; }
  const deck=[]; for(const s of SUITS) for(const r of RANKS) deck.push(r+s);
  for(let i=deck.length-1;i>0;i--){ const j=Math.floor(rnd()*(i+1)); [deck[i],deck[j]]=[deck[j],deck[i]]; }
  return deck;
}
function deal(deck, order){ // 13 each
  const hands={}; for(let i=0;i<4;i++) hands[order[i]] = deck.slice(i*13,(i+1)*13).sort((a,b)=> {
    const so = {"S":0,"H":1,"D":2,"C":3}[suit(a)] - {"S":0,"H":1,"D":2,"C":3}[suit(b)];
    return so || rv(a)-rv(b);
  });
  return hands;
}
function highestSpade(trick){
  const sp = trick.filter(p=>suit(p.card)==="S");
  if (!sp.length) return null;
  return sp.reduce((a,b)=> rv(b.card)>rv(a.card)?b:a);
}
function trickWinner(trick, leadSuit){
  let w = trick[0];
  for (let i=1;i<trick.length;i++){
    const c = trick[i];
    const ws=suit(w.card), cs=suit(c.card);
    if (cs==="S" && ws!=="S") w=c;
    else if (cs===ws && rv(c.card)>rv(w.card)) w=c;
    else if (ws!=="S" && cs!=="S" && cs===leadSuit && ws!==leadSuit) w=c;
  }
  return w.uid;
}
function legalCards(hand, st, uid){
  const set=new Set(); const trick=st.currentTrick||[], lead=st.leadSuit;
  const turn = (st.turnOrder||[])[st.turnIndex];
  if (turn!==uid) return set;
  if (trick.length===0){ hand.forEach(c=>set.add(c)); return set; }
  const hasLead = hand.some(c=>suit(c)===lead);
  if (hasLead){ hand.filter(c=>suit(c)===lead).forEach(c=>set.add(c)); return set; }
  const sp = hand.filter(c=>suit(c)==="S");
  if (sp.length){
    const high = highestSpade(trick);
    if (high){
      const higher = sp.filter(c=>rv(c)>rv(high.card));
      (higher.length? higher : sp).forEach(c=>set.add(c));
    } else sp.forEach(c=>set.add(c));
    return set;
  }
  hand.forEach(c=>set.add(c)); return set;
}

// ---------- Room utils ----------
function roomOf(socket){ return Object.keys(socket.rooms).find(r => r!==socket.id); }
function broadcastPlayers(room){
  const r = rooms[room]; if (!r) return;
  io.to(room).emit("players", r.players.map(p=>({ id:p.id, name:p.name, ready:p.ready })));
}
function broadcastState(room){
  const r = rooms[room]; if (!r) return;
  io.to(room).emit("state", r.state);
}

// ---------- Socket handlers ----------
io.on("connection", (socket) => {
  console.log("🟢 connected:", socket.id);

  socket.on("join", ({ roomCode, name }, cb) => {
    const room = roomCode || "ABCD";
    socket.join(room);

    if (!rooms[room]) rooms[room] = { players: [], state: null };

    const r = rooms[room];
    // add or update
    let p = r.players.find(x=>x.id===socket.id);
    if (!p) { p = { id: socket.id, name: name||short(socket.id), ready: false }; r.players.push(p); }
    else { p.name = name || p.name; }

    cb && cb({ ok: true, players: r.players, state: r.state });
    broadcastPlayers(room);
  });

  socket.on("ready", ({ roomCode, ready }) => {
    const room = roomCode || roomOf(socket); if (!room || !rooms[room]) return;
    const p = rooms[room].players.find(x=>x.id===socket.id); if (!p) return;
    p.ready = !!ready;
    broadcastPlayers(room);
  });

  socket.on("start", ({ roomCode }) => {
    const room = roomCode || roomOf(socket); if (!room || !rooms[room]) return;
    const r = rooms[room];
    const readyIds = r.players.filter(p=>p.ready).map(p=>p.id);
    if (readyIds.length !== 4) return; // need 4 ready players

    const order = readyIds.slice(); // simple order: join order
    const seed = (Math.random()*0xFFFFFFFF)>>>0;
    const deck = seedShuffle(seed);
    const hands = deal(deck, order);

    r.state = {
      phase: "bidding",
      turnOrder: order,
      turnIndex: 0,          // player 0 leads bid
      hands,                 // uid -> [cards]
      calls: Object.fromEntries(order.map(u=>[u,null])),
      trickIndex: 0,
      leadSuit: null,
      currentTrick: [],
      takenTricks: Object.fromEntries(order.map(u=>[u,0])),
      scores: Object.fromEntries(order.map(u=>[u,0]))
    };
    broadcastState(room);
  });

  socket.on("bid", ({ roomCode, value }) => {
    const room = roomCode || roomOf(socket); if (!room || !rooms[room]) return;
    const st = rooms[room].state; if (!st || st.phase!=="bidding") return;
    const uid = socket.id;
    if (!(uid in st.calls)) return;

    // set bid only if not yet set
    if (typeof st.calls[uid] !== "number") st.calls[uid] = Math.max(0, Math.min(13, value|0));

    // next player's bid turn
    st.turnIndex = (st.turnIndex+1) % 4;

    // all bids in?
    if (Object.values(st.calls).every(v => typeof v === "number")) {
      st.phase = "playing";
      st.leadSuit = null;
      st.currentTrick = [];
      st.trickIndex = 0;
      st.turnIndex = 0; // first in order leads first trick
    }
    broadcastState(room);
  });

  socket.on("play", ({ roomCode, card }) => {
    const room = roomCode || roomOf(socket); if (!room || !rooms[room]) return;
    const st = rooms[room].state; if (!st || st.phase!=="playing") return;
    const uid = socket.id;

    const turnUid = st.turnOrder[st.turnIndex];
    if (turnUid !== uid) return; // not your turn

    const hand = (st.hands[uid]||[]).slice();
    const idx = hand.indexOf(card);
    if (idx === -1) return;

    // legality
    const legal = legalCards(hand, st, uid);
    if (!legal.has(card)) return;

    // lead suit if first
    if (st.currentTrick.length === 0) st.leadSuit = suit(card);

    // apply move
    hand.splice(idx,1);
    st.hands[uid] = hand;
    st.currentTrick.push({ uid, card });

    // advance turn
    st.turnIndex = (st.turnIndex+1)%4;

    // resolve trick
    if (st.currentTrick.length === 4) {
      const winUid = trickWinner(st.currentTrick, st.leadSuit);
      st.takenTricks[winUid] = (st.takenTricks[winUid]||0)+1;
      st.currentTrick = [];
      st.leadSuit = null;
      st.trickIndex += 1;
      st.turnIndex = st.turnOrder.indexOf(winUid);

      // hand finished?
      const allEmpty = st.turnOrder.every(u => (st.hands[u]||[]).length===0);
      if (allEmpty || st.trickIndex >= 13) {
        // scoring (custom rule): if tricks >= call+2 => -10*call
        for (const u of st.turnOrder) {
          const call = Number(st.calls?.[u] ?? 0);
          const tricks = Number(st.takenTricks?.[u] ?? 0);
          let delta;
          if (tricks >= call + 2) delta = -(10*call);
          else if (tricks >= call) delta = (10*call) + (tricks - call);
          else delta = -(10*call);
          st.scores[u] = Number(st.scores?.[u] || 0) + delta;
        }
        st.phase = "scoring";
      }
    }

    broadcastState(room);
  });

  socket.on("disconnect", (reason) => {
    console.log("🔴 disconnected:", socket.id, reason);
    // remove from any room
    const rname = roomOf(socket);
    if (!rname || !rooms[rname]) return;
    const r = rooms[rname];
    r.players = r.players.filter(p=>p.id!==socket.id);

    // if game had them, keep state but they can rejoin by id (not persisted in this simple demo)
    broadcastPlayers(rname);
    broadcastState(rname);
  });
});

const PORT = process.env.PORT || 10000;
server.listen(PORT, () => console.log(`🚀 Server running on ${PORT}`));
