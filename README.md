# Redis Live Leaderboard

An Express and ioredis API that keeps a game leaderboard in a Redis sorted set, with a sports-ground scoreboard as its dashboard.

![Node.js](https://img.shields.io/badge/Node.js-22.9%2B-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-8-DC382D?logo=redis&logoColor=white)
![ioredis](https://img.shields.io/badge/ioredis-6-DC382D)
![Tests](https://img.shields.io/badge/tests-node%3Atest-informational)
![License](https://img.shields.io/badge/license-ISC-blue)

![The dashboard: a painted scoreboard with name planks and number plates, next to the forms](docs/screenshot.png)

## Features

- Add points to a user, rank users by score, and look up one user's rank and score.
- Count views per user, stored in one Redis hash. Only users already on the leaderboard can get views.
- Reset the leaderboard and the view counters in one transaction.
- Input checks: user IDs are trimmed strings of 1 to 40 characters, points are finite numbers between -1,000,000 and 1,000,000, request bodies are limited to 1 KB.
- JSON errors for everything: 400 for bad input, 404 for unknown users and routes, 503 when Redis is unavailable, 500 with a generic message otherwise.
- Requests fail immediately with 503 while Redis is down (no offline command queue). The client reconnects with a delay that grows by 200 ms per attempt, capped at 5 seconds.
- Graceful shutdown on SIGINT and SIGTERM: the HTTP server and the Redis connection are closed.
- Dashboard in `public/`, served from the same origin with no build step. It reads the top ten every 5 seconds: changed digits flip and names trade places when ranks change.
- The dashboard names the last Redis command, says in plain words what it did, and keeps a log of the commands. When Redis is down the flag drops and the last known scores stay up, marked as possibly old.
- Names are written as text, never as HTML.

## Flow

```mermaid
flowchart LR
    B[Dashboard / curl] -->|HTTP JSON| A[Express app.js]
    A -->|validate input| A
    A -->|ioredis| R[(Redis)]
    R -->|sorted set game_leaderboard| A
    R -->|hash post_views| A
    A -->|JSON| B
```

## Endpoints and Redis commands

Redis keys: `game_leaderboard` (sorted set, member = user ID) and `post_views` (hash, field = user ID).
N is the number of members in the sorted set, M is the number of elements returned.

| Endpoint | Redis command | Complexity |
|---|---|---|
| `POST /leaderboard/score` | `ZINCRBY game_leaderboard points userId` | O(log N) |
| `GET /leaderboard` | `ZREVRANGE game_leaderboard 0 9 WITHSCORES` | O(log N + M), M = 10 at most |
| `GET /leaderboard/:userid/rank` | `ZREVRANK` and `ZSCORE` in one pipeline | O(log N) and O(1) |
| `POST /post/:id/view` | `ZSCORE game_leaderboard id`, then `HINCRBY post_views id 1` | O(1) each |
| `GET /post/:id/views` | `HGET post_views id` | O(1) |
| `DELETE /leaderboard/reset` | `MULTI`, `DEL game_leaderboard`, `DEL post_views`, `EXEC` | O(N) for the sorted set and O(K) for the hash, K = number of counters |
| `GET /ping` | `PING` | O(1) |

Request and response shapes:

```
POST /leaderboard/score   {"userId": "alice", "points": 100}
  -> {"success": true, "userId": "alice", "pointsAdded": 100, "newTotalScore": 100, ...}
GET  /leaderboard
  -> {"success": true, "total": 1, "leaderboard": [{"rank": 1, "userId": "alice", "score": 100}], ...}
```

Ranks in responses start at 1 (Redis ranks start at 0).

## Run

Requirements: Node.js 22.9 or newer (the npm scripts use `--env-file-if-exists`), and Docker for the Redis container.

```bash
git clone https://github.com/DevGami/projects.git
cd projects/03-backend-systems/redis-live-leaderboard
docker compose up -d
npm install
npm start
```

Open http://localhost:3000. Stop Redis with `docker compose down` (add `-v` to delete the data volume).

The Compose file starts `redis:8-alpine` as project `redis-leaderboard`, with a healthcheck and a named volume, and publishes the port on 127.0.0.1 only. If port 6379 is already taken on your machine, start it on another port and point the app at it:

```bash
REDIS_PORT=6390 docker compose up -d
REDIS_URL=redis://127.0.0.1:6390 npm start
```

`npm run dev` does the same as `npm start` with `node --watch`.

## Environment variables

Read from the environment, or from a `.env` file in the project folder if one exists (copy `.env.example`). `.env` is git-ignored.

| Variable | Default | Used by |
|---|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6379` | server |
| `PORT` | `3000` | server |
| `REDIS_PORT` | `6379` | `docker-compose.yml` only (host port) |
| `REDIS_TEST_URL` | `redis://127.0.0.1:6379/15` | tests |

## Tests

```bash
docker compose up -d
npm test
```

The tests use the built-in `node:test` runner and `fetch` against a real Redis. They use logical database 15 (override with `REDIS_TEST_URL`), flush it before every test, and refuse to run against database 0. If Redis cannot be reached, the Redis-backed tests are skipped with a message and the one test that needs no Redis still runs.

Covered: adding and accumulating scores, ranking order and the top-10 limit, rank lookup, 404 responses, input validation (bad IDs, points, JSON, body size), view counting, reset clearing both keys, the 503 response without a Redis connection, and that internal errors are not returned to the client.

## Project layout

```
app.js                 createApp(redis): routes, validation, error handlers
server.js              reads the environment, connects to Redis, starts the server
public/app.js          forms, refresh, connection state
public/board.js        scoreboard: places, planks, flipping plates
public/commands.js     plain-words explanations and the command log
public/                also index.html, style.css and two SVG files
test/api.test.mjs      API tests
docker-compose.yml     Redis 8 for local use
.env.example           environment variable template
```
