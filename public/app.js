import { createBoard, formatScore } from "./board.js";
import { clearLog, formatTime, log, showCommand } from "./commands.js";

const REFRESH_MS = 5000;
const PING_MS = 10000;
const CONFIRM_MS = 3000;
const MAX_ID_LENGTH = 40;
const MAX_POINTS = 1_000_000;

const byId = (id) => document.getElementById(id);
const board = createBoard(byId("slots"), pickPlayer);

// ── Talking to the server ────────────────────────────────────────────────────

async function request(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    setConnection("offline", "The server is not answering");
    throw new Error("The server is not answering");
  }
  const data = await response.json();
  if (response.status === 503) setConnection("offline", "Redis is not answering");
  else if (response.ok) setConnection("connected");
  if (!data.success) throw new Error(data.error ?? "The request failed");
  return data;
}

// ── Connection state: flag, status line and the "play stopped" plank ─────────

let connection = "connecting";
let lastScores = null; // the last leaderboard that was read, as JSON

function setConnection(state, reason) {
  if (state === "offline") {
    const effect = lastScores === null ? "so there are no scores to show" : "so these scores may be old";
    if (lastScores === null) byId("boardNote").textContent = "No scores read yet.";
    byId("stopped").textContent = `Play stopped. ${reason}, ${effect}. Trying again every 5 seconds.`;
  }
  if (state === connection) return;

  if (state === "offline") log(`${reason}. Reconnecting.`, "error");
  else if (connection === "offline") log("Connected again.", "success");
  connection = state;
  byId("flag").dataset.state = state;
  byId("stopped").hidden = state !== "offline";
  byId("redisStatus").textContent = state === "connected" ? "Redis connected" : "Redis offline, reconnecting…";
}

// ── Reading the leaderboard ──────────────────────────────────────────────────

let latestRead = 0;

function showLeaderboard(leaderboard) {
  board.render(leaderboard);
  byId("totalPlayers").textContent = leaderboard.length;
  byId("topPlayer").textContent = leaderboard[0]?.userId ?? "Nobody yet";
  byId("topScore").textContent = formatScore(leaderboard[0]?.score ?? 0);
  byId("lastUpdated").textContent = formatTime();
  byId("boardNote").textContent = leaderboard.length
    ? "Pick a name to use it in the forms."
    : "No players yet. Add points to hang the first name.";
}

/** A quiet read is the 5-second refresh: it is only reported when the scores changed. */
async function readLeaderboard({ quiet = false } = {}) {
  const read = ++latestRead;
  try {
    const data = await request("/leaderboard");
    if (read !== latestRead) return; // a newer read or a reset is on its way
    showLeaderboard(data.leaderboard);

    const scores = JSON.stringify(data.leaderboard);
    const changedElsewhere = quiet && lastScores !== null && scores !== lastScores;
    lastScores = scores;
    if (changedElsewhere) {
      showCommand(data.redisCommand, "The scores were changed somewhere else. This read of the top ten picked it up.");
    }
    if (!quiet || changedElsewhere) log(`${data.redisCommand}: read ${data.total} players`, "command");
    return data;
  } catch (error) {
    if (!quiet) log(error.message, "error");
  }
}

// ── Forms ────────────────────────────────────────────────────────────────────

/** Runs `action` on submit and prints its answer, or the error, under the form. */
function handleForm(id, action) {
  const form = byId(id);
  const reply = form.querySelector(".reply");
  reply.textContent = reply.dataset.hint;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      reply.textContent = await action();
      reply.className = "reply success";
    } catch (error) {
      reply.textContent = error.message;
      reply.className = "reply error";
      if (!(error instanceof InputError)) log(error.message, "error");
    }
  });
}

class InputError extends Error {}

function readId(inputId) {
  const input = byId(inputId);
  const id = input.value.trim();
  if (id && id.length <= MAX_ID_LENGTH) return id;
  input.focus();
  throw new InputError(id ? `A name can be at most ${MAX_ID_LENGTH} characters.` : "Enter a player’s name.");
}

function readPoints() {
  const text = byId("scorePoints").value.trim();
  const points = Number(text);
  if (text !== "" && Number.isFinite(points) && Math.abs(points) <= MAX_POINTS) return points;
  byId("scorePoints").focus();
  throw new InputError("Enter points between -1,000,000 and 1,000,000.");
}

handleForm("scoreForm", async () => {
  const userId = readId("scoreUserId");
  const points = readPoints();
  const data = await request("/leaderboard/score", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, points }),
  });
  showCommand(data.redisCommand);
  log(`${data.redisCommand}: now ${formatScore(data.newTotalScore)}`, "command");
  // On a phone the form sits below the board, so go back up to see the change.
  byId("slots").scrollIntoView({ block: "nearest" });
  await readLeaderboard();
  return `${data.userId} now has ${formatScore(data.newTotalScore)}.`;
});

handleForm("rankForm", async () => {
  const data = await request(`/leaderboard/${encodeURIComponent(readId("rankUserId"))}/rank`);
  showCommand(data.redisCommand);
  log(`${data.redisCommand}: rank ${data.rank}`, "command");
  return `${data.userId} is number ${data.rank} with ${formatScore(data.score)}.`;
});

handleForm("viewForm", async () => {
  const data = await request(`/post/${encodeURIComponent(readId("postId"))}/view`, { method: "POST" });
  showCommand(data.redisCommand);
  log(`${data.redisCommand}: ${data.totalViews} in total`, "command");
  return `${data.postId}: ${data.totalViews} ${data.totalViews === 1 ? "view" : "views"}.`;
});

// Clearing needs a second click within three seconds.
let confirmTimer = null;

function askAgain(isAsking) {
  clearTimeout(confirmTimer);
  confirmTimer = isAsking ? setTimeout(() => askAgain(false), CONFIRM_MS) : null;
  byId("resetBtn").textContent = isAsking ? "Click again to clear" : "Clear the board";
}

handleForm("resetForm", async () => {
  if (!confirmTimer) {
    askAgain(true);
    return "This cannot be undone.";
  }
  askAgain(false);
  const data = await request("/leaderboard/reset", { method: "DELETE" });
  latestRead += 1; // drop any read that started before the reset
  lastScores = "[]";
  showLeaderboard([]);
  showCommand(data.redisCommand);
  log(`${data.redisCommand}: ${data.keysDeleted} keys deleted`, "command");
  return "The board is clear.";
});

/** Clicking a name on the board puts it in every form. */
function pickPlayer(userId) {
  for (const id of ["scoreUserId", "rankUserId", "postId"]) byId(id).value = userId;
  byId("scorePoints").focus();
  byId("scorePoints").select();
}

// ── Start ────────────────────────────────────────────────────────────────────

byId("refreshBtn").addEventListener("click", async () => {
  const data = await readLeaderboard();
  if (data) showCommand(data.redisCommand);
});
byId("clearLogBtn").addEventListener("click", clearLog);

log("Waiting for the first command.");
readLeaderboard();
setInterval(() => readLeaderboard({ quiet: true }), REFRESH_MS);
setInterval(() => request("/ping").catch(() => {}), PING_MS);
