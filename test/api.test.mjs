import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import Redis from "ioredis";
import { createApp } from "../app.js";

// Tests run against a real Redis on a separate logical database that is
// flushed before every test. Never point REDIS_TEST_URL at data you care about.
const TEST_URL = process.env.REDIS_TEST_URL || "redis://127.0.0.1:6379/15";

function makeClient() {
  const client = new Redis(TEST_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 1000,
    retryStrategy: () => null,
  });
  client.on("error", () => {});
  return client;
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
    );
  });
}

const send = (base, method, path, body) =>
  fetch(base + path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const score = (base, userId, points) => send(base, "POST", "/leaderboard/score", { userId, points });

describe("without a Redis connection", () => {
  let server, base;
  before(async () => {
    // Never connected, so the client status stays "wait".
    ({ server, base } = await listen(createApp(makeClient())));
  });
  after(() => server.close());

  it("answers 503 JSON for data routes", async () => {
    const res = await send(base, "GET", "/leaderboard");
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { success: false, error: "Redis is not available" });
  });
});

const probe = makeClient();
let available = true;
try {
  await probe.connect();
} catch {
  available = false;
} finally {
  probe.disconnect();
}
const skip = available ? false : `Redis is not reachable at ${TEST_URL}; start it with "docker compose up -d" or set REDIS_TEST_URL`;
if (skip) console.warn(`SKIPPED: ${skip}`);

describe("leaderboard API", { skip }, () => {
  let redis, server, base;

  before(async () => {
    redis = makeClient();
    await redis.connect();
    assert.notEqual(redis.options.db, 0, "refusing to run against database 0");
    ({ server, base } = await listen(createApp(redis)));
  });
  beforeEach(() => redis.flushdb());
  after(async () => {
    server?.close();
    await redis?.quit();
  });

  it("adds scores and accumulates them per user", async () => {
    let res = await score(base, "alice", 100);
    assert.equal(res.status, 200);
    const first = await res.json();
    assert.equal(first.newTotalScore, 100);
    res = await score(base, "alice", 25.5);
    assert.equal((await res.json()).newTotalScore, 125.5);
  });

  it("trims user ids", async () => {
    const res = await score(base, "  bob  ", 10);
    assert.equal((await res.json()).userId, "bob");
    assert.equal((await send(base, "GET", "/leaderboard/bob/rank")).status, 200);
  });

  it("lists users by descending score with 1-based ranks", async () => {
    await score(base, "low", 10);
    await score(base, "high", 300);
    await score(base, "mid", 150);
    const body = await (await send(base, "GET", "/leaderboard")).json();
    assert.deepEqual(
      body.leaderboard.map((e) => [e.rank, e.userId, e.score]),
      [[1, "high", 300], [2, "mid", 150], [3, "low", 10]]
    );
  });

  it("returns at most 10 entries", async () => {
    for (let i = 0; i < 12; i++) await score(base, `u${i}`, i + 1);
    const body = await (await send(base, "GET", "/leaderboard")).json();
    assert.equal(body.total, 10);
    assert.equal(body.leaderboard[0].userId, "u11");
  });

  it("returns rank and score for one user", async () => {
    await score(base, "a", 5);
    await score(base, "b", 50);
    const res = await send(base, "GET", "/leaderboard/a/rank");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.rank, 2);
    assert.equal(body.score, 5);
  });

  it("handles ids that need URL encoding", async () => {
    await score(base, "a/b c", 7);
    const res = await send(base, "GET", `/leaderboard/${encodeURIComponent("a/b c")}/rank`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).userId, "a/b c");
  });

  it("returns 404 JSON for an unknown user rank", async () => {
    const res = await send(base, "GET", "/leaderboard/nobody/rank");
    assert.equal(res.status, 404);
    assert.equal((await res.json()).success, false);
  });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await send(base, "GET", "/nope");
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { success: false, error: "Not found" });
  });

  describe("validation", () => {
    const badBodies = {
      "missing userId": { points: 1 },
      "empty userId": { userId: "", points: 1 },
      "blank userId": { userId: "   ", points: 1 },
      "object userId": { userId: { a: 1 }, points: 1 },
      "numeric userId": { userId: 5, points: 1 },
      "41-character userId": { userId: "x".repeat(41), points: 1 },
      "missing points": { userId: "a" },
      "string points": { userId: "a", points: "5" },
      "empty-string points": { userId: "a", points: "" },
      "boolean points": { userId: "a", points: true },
      "array points": { userId: "a", points: [] },
      "null points": { userId: "a", points: null },
      "points over the limit": { userId: "a", points: 1_000_001 },
      "points under the limit": { userId: "a", points: -1_000_001 },
      "array body": [],
    };
    for (const [name, body] of Object.entries(badBodies)) {
      it(`rejects ${name}`, async () => {
        const res = await send(base, "POST", "/leaderboard/score", body);
        assert.equal(res.status, 400);
        assert.equal((await res.json()).success, false);
      });
    }

    it("rejects a points value that overflows to Infinity", async () => {
      // JSON.stringify would turn Infinity into null, so send the raw text.
      const res = await send(base, "POST", "/leaderboard/score", '{"userId":"a","points":1e999}');
      assert.equal(res.status, 400);
    });

    it("accepts a 40-character userId and the point limits", async () => {
      assert.equal((await score(base, "x".repeat(40), 1_000_000)).status, 200);
      assert.equal((await score(base, "y", -1_000_000)).status, 200);
    });

    it("rejects malformed JSON with a JSON 400", async () => {
      const res = await send(base, "POST", "/leaderboard/score", "{not json");
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { success: false, error: "Invalid JSON body" });
    });

    it("rejects a request with no body", async () => {
      const res = await send(base, "POST", "/leaderboard/score");
      assert.equal(res.status, 400);
      assert.equal((await res.json()).success, false);
    });

    it("rejects an oversized body", async () => {
      const res = await send(base, "POST", "/leaderboard/score", { userId: "a", points: 1, pad: "x".repeat(2000) });
      assert.equal(res.status, 413);
    });

    it("rejects over-long ids in URL parameters", async () => {
      const long = "x".repeat(41);
      assert.equal((await send(base, "GET", `/leaderboard/${long}/rank`)).status, 400);
      assert.equal((await send(base, "POST", `/post/${long}/view`)).status, 400);
      assert.equal((await send(base, "GET", `/post/${long}/views`)).status, 400);
    });

    it("does not leak internal error details", async () => {
      await redis.set("game_leaderboard", "not a sorted set");
      const res = await score(base, "a", 1);
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), { success: false, error: "Internal server error" });
    });
  });

  describe("post views", () => {
    it("counts views for users on the leaderboard", async () => {
      await score(base, "alice", 1);
      let res = await send(base, "POST", "/post/alice/view");
      assert.equal(res.status, 200);
      assert.equal((await res.json()).totalViews, 1);
      res = await send(base, "POST", "/post/alice/view");
      assert.equal((await res.json()).totalViews, 2);
      const body = await (await send(base, "GET", "/post/alice/views")).json();
      assert.equal(body.totalViews, 2);
    });

    it("returns 404 when viewing a post of an unknown user", async () => {
      const res = await send(base, "POST", "/post/ghost/view");
      assert.equal(res.status, 404);
      assert.equal(await redis.hlen("post_views"), 0);
    });

    it("reports 0 views for a post that was never viewed", async () => {
      const body = await (await send(base, "GET", "/post/none/views")).json();
      assert.equal(body.totalViews, 0);
    });
  });

  describe("reset", () => {
    it("clears the leaderboard and the view counters", async () => {
      await score(base, "alice", 10);
      await send(base, "POST", "/post/alice/view");
      const res = await send(base, "DELETE", "/leaderboard/reset");
      assert.equal(res.status, 200);
      assert.equal((await res.json()).keysDeleted, 2);

      assert.equal((await (await send(base, "GET", "/leaderboard")).json()).total, 0);
      assert.equal((await (await send(base, "GET", "/post/alice/views")).json()).totalViews, 0);
      assert.equal(await redis.dbsize(), 0);
    });

    it("succeeds on an empty database", async () => {
      const res = await send(base, "DELETE", "/leaderboard/reset");
      assert.equal(res.status, 200);
      assert.equal((await res.json()).keysDeleted, 0);
    });
  });

  it("answers /ping with PONG", async () => {
    const body = await (await send(base, "GET", "/ping")).json();
    assert.equal(body.redis, "PONG");
  });
});
