import express from "express";
import http from "http";
import { Server } from "socket.io";

const app = express();
app.get("/", (req, res) => res.send("✅ Simple4Player server running."));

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

// --- Basic multiplayer events ---
io.on("connection", (socket) => {
  console.log("🟢 Client connected:", socket.id);

  socket.on("join", (data, cb) => {
    console.log("📩 Join request:", data);
    socket.join("default-room");
    cb && cb({ ok: true, msg: "Joined room!", id: socket.id });
  });

  socket.on("disconnect", (reason) => {
    console.log("🔴 Disconnected:", socket.id, reason);
  });
});

const PORT = process.env.PORT || 10000;
server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
