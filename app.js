const express = require("express");
const path = require("path");

const LEADERBOARD_KEY = "game_leaderboard";
const VIEWS_KEY = "post_views"; // hash: field = user/post id, value = view count
const MAX_ID_LENGTH = 40;
const MAX_POINTS = 1_000_000;

// Returns the trimmed id, or null if it is not a string of 1-40 characters.
function cleanId(value) {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id.length >= 1 && id.length <= MAX_ID_LENGTH ? id : null;
}

const idError = `id must be a string of 1-${MAX_ID_LENGTH} characters`;

function createApp(redis) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1kb" }));
  app.use(express.static(path.join(__dirname, "public")));

  // Fail fast instead of waiting for a reconnect.
  function requireRedis(req, res, next) {
    if (redis.status !== "ready") {
      return res.status(503).json({ success: false, error: "Redis is not available" });
    }
    next();
  }

  // Forward rejected promises to the error handler (Express 4 does not).
  const route = (fn) => (req, res, next) => fn(req, res).catch(next);

  app.get("/ping", requireRedis, route(async (req, res) => {
    const pong = await redis.ping();
    res.json({ success: true, redis: pong, status: redis.status });
  }));

  // HINCRBY post_views {id} 1, only for ids that exist in the leaderboard.
  app.post("/post/:id/view", requireRedis, route(async (req, res) => {
    const id = cleanId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: idError });

    if ((await redis.zscore(LEADERBOARD_KEY, id)) === null) {
      return res.status(404).json({
        success: false,
        error: `"${id}" is not in the leaderboard. Add them via POST /leaderboard/score first.`,
      });
    }
    const totalViews = await redis.hincrby(VIEWS_KEY, id, 1);
    res.json({
      success: true,
      postId: id,
      totalViews,
      redisCommand: `HINCRBY ${VIEWS_KEY} ${id} 1`,
    });
  }));

  app.get("/post/:id/views", requireRedis, route(async (req, res) => {
    const id = cleanId(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: idError });
    const count = await redis.hget(VIEWS_KEY, id);
    res.json({ success: true, postId: id, totalViews: count === null ? 0 : Number(count) });
  }));

  // Body: { userId: string (1-40 chars), points: finite number, |points| <= 1,000,000 }
  app.post("/leaderboard/score", requireRedis, route(async (req, res) => {
    const body = req.body;
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ success: false, error: "Request body must be a JSON object" });
    }
    const userId = cleanId(body.userId);
    if (!userId) {
      return res.status(400).json({
        success: false,
        error: `userId must be a string of 1-${MAX_ID_LENGTH} characters`,
      });
    }
    const { points } = body;
    if (typeof points !== "number" || !Number.isFinite(points) || Math.abs(points) > MAX_POINTS) {
      return res.status(400).json({
        success: false,
        error: `points must be a finite number between -${MAX_POINTS} and ${MAX_POINTS}`,
      });
    }

    const newScore = await redis.zincrby(LEADERBOARD_KEY, points, userId);
    res.json({
      success: true,
      userId,
      pointsAdded: points,
      newTotalScore: parseFloat(newScore),
      redisCommand: `ZINCRBY ${LEADERBOARD_KEY} ${points} ${userId}`,
    });
  }));

  app.get("/leaderboard", requireRedis, route(async (req, res) => {
    // Flat array: [member1, score1, member2, score2, ...]
    const raw = await redis.zrevrange(LEADERBOARD_KEY, 0, 9, "WITHSCORES");
    const leaderboard = [];
    for (let i = 0; i < raw.length; i += 2) {
      leaderboard.push({ rank: i / 2 + 1, userId: raw[i], score: parseFloat(raw[i + 1]) });
    }
    res.json({
      success: true,
      total: leaderboard.length,
      redisCommand: `ZREVRANGE ${LEADERBOARD_KEY} 0 9 WITHSCORES`,
      leaderboard,
    });
  }));

  // Registered before /leaderboard/:userid/rank so the path is not shadowed.
  app.delete("/leaderboard/reset", requireRedis, route(async (req, res) => {
    const results = await redis.multi().del(LEADERBOARD_KEY).del(VIEWS_KEY).exec();
    let keysDeleted = 0;
    for (const [err, n] of results) {
      if (err) throw err;
      keysDeleted += n;
    }
    res.json({
      success: true,
      message: "Leaderboard and view counters cleared",
      keysDeleted,
      redisCommand: `DEL ${LEADERBOARD_KEY} ${VIEWS_KEY}`,
    });
  }));

  app.get("/leaderboard/:userid/rank", requireRedis, route(async (req, res) => {
    const userId = cleanId(req.params.userid);
    if (!userId) return res.status(400).json({ success: false, error: idError });

    // One round-trip for rank and score.
    const [[rankErr, rank], [scoreErr, score]] = await redis
      .pipeline()
      .zrevrank(LEADERBOARD_KEY, userId)
      .zscore(LEADERBOARD_KEY, userId)
      .exec();
    if (rankErr) throw rankErr;
    if (scoreErr) throw scoreErr;

    if (rank === null) {
      return res.status(404).json({ success: false, userId, error: "User not found in leaderboard" });
    }
    res.json({
      success: true,
      userId,
      rank: rank + 1, // Redis ranks start at 0
      score: parseFloat(score),
      redisCommand: `ZREVRANK ${LEADERBOARD_KEY} ${userId}  (+ ZSCORE in pipeline)`,
    });
  }));

  app.use((req, res) => {
    res.status(404).json({ success: false, error: "Not found" });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === "entity.parse.failed") {
      return res.status(400).json({ success: false, error: "Invalid JSON body" });
    }
    if (err.type === "entity.too.large") {
      return res.status(413).json({ success: false, error: "Request body too large" });
    }
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ success: false, error: "Bad request" });
    }
    console.error("Request failed:", err.message);
    // A command that failed while the connection dropped is a 503, not a 500.
    if (redis.status !== "ready") {
      return res.status(503).json({ success: false, error: "Redis is not available" });
    }
    res.status(500).json({ success: false, error: "Internal server error" });
  });

  return app;
}

module.exports = { createApp, LEADERBOARD_KEY, VIEWS_KEY };
