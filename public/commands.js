// Says in plain words what the Redis command in a server reply does, and keeps the log.

const MAX_LOG_ENTRIES = 50;

const MEANINGS = {
  ZINCRBY: "Added the points to one member of a sorted set. Redis keeps the set in score order, so nothing had to be sorted again.",
  ZREVRANGE: "Read the ten highest members of the sorted set, already in order.",
  ZREVRANK: "Counted how many players are ahead of this one, without reading them.",
  HINCRBY: "Added 1 to this player’s field in the hash of post views.",
  DEL: "Deleted the scores and the view counts together, in one transaction.",
};

const byId = (id) => document.getElementById(id);

export const formatTime = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** `command` is the redisCommand text from a server reply. */
export function showCommand(command, meaning) {
  const name = command.split(" ", 1)[0];
  byId("commandName").textContent = name;
  byId("commandMeaning").textContent = meaning ?? MEANINGS[name] ?? "";
  byId("commandText").textContent = command;
}

export function log(message, type = "info") {
  const list = byId("commandLog");
  const entry = document.createElement("li");
  entry.className = type;
  const time = document.createElement("time");
  time.textContent = formatTime();
  entry.append(time, message);
  list.prepend(entry);
  while (list.children.length > MAX_LOG_ENTRIES) list.lastElementChild.remove();
}

export function clearLog() {
  byId("commandLog").replaceChildren();
  log("Log cleared.");
}
