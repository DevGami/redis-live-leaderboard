const Redis = require("ioredis");
const { createApp } = require("./app");

const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379";
const PORT = Number(process.env.PORT) || 3000;

const redis = new Redis(REDIS_URL, {
  // Reject commands while disconnected instead of queueing them.
  enableOfflineQueue: false,
  // Reconnect after 200 ms, 400 ms, ... capped at 5 s.
  retryStrategy: (times) => Math.min(times * 200, 5000),
});

redis.on("ready", () => console.log("Redis connected"));
redis.on("error", (err) => console.error("Redis error:", err.message));
redis.on("close", () => console.warn("Redis connection closed"));

const server = createApp(redis).listen(PORT, (err) => {
  // Express 5 reports listen errors here, for example a port already in use.
  if (err) throw err;
  console.log(`Server listening on http://localhost:${PORT}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 5000).unref();
  server.close(async () => {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
    process.exit(0);
  });
  server.closeAllConnections();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
