// The scoreboard: ten fixed places, name planks that move between them, and
// number plates that flip when a digit changes.

const PLACES = 10;
const TRADE_MS = 550;
const FLIP_MS = 160;

const numberFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const stillness = window.matchMedia("(prefers-reduced-motion: reduce)");

export const formatScore = (score) => numberFormat.format(score);

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function createBoard(list, onPick) {
  const planks = new Map(); // userId -> { el, plates, score, spoken }
  let isFirstRender = true;

  const slots = Array.from({ length: PLACES }, (_, index) => {
    const slot = element("li", "slot");
    slot.append(element("span", "place", String(index + 1)));
    list.append(slot);
    return slot;
  });

  function createPlank(userId) {
    const el = element("div", "plank");
    const name = element("button", "name", userId);
    name.type = "button";
    name.title = "Use this name in the forms";
    if (userId.length > 14) name.classList.add("long");
    name.addEventListener("click", () => onPick(userId));
    const plates = element("span", "plates");
    plates.setAttribute("aria-hidden", "true");
    const spoken = element("span", "sr-only");
    el.append(name, spoken, plates);
    return { el, plates, spoken, score: null };
  }

  function render(leaderboard) {
    const animate = !isFirstRender && !stillness.matches;
    const before = new Map();
    for (const [userId, plank] of planks) before.set(userId, plank.el.getBoundingClientRect().top);

    const staying = new Set(leaderboard.map((player) => player.userId));
    for (const [userId, plank] of planks) {
      if (staying.has(userId)) continue;
      plank.el.remove();
      planks.delete(userId);
    }

    let scoreChanged = false;
    leaderboard.forEach(({ userId, score }, index) => {
      if (!planks.has(userId)) planks.set(userId, createPlank(userId));
      const plank = planks.get(userId);
      if (plank.score !== score) {
        scoreChanged ||= plank.score !== null;
        hangPlates(plank.plates, formatScore(score), animate && plank.score !== null);
        plank.spoken.textContent = `${formatScore(score)} points`;
        plank.score = score;
      }
      // Moving a focused name would drop the focus, so move only what changed place.
      if (plank.el.parentElement !== slots[index]) moveKeepingFocus(plank.el, slots[index]);
    });

    if (animate) {
      // The plates turn first, then the planks are carried to their new places.
      const delay = scoreChanged ? FLIP_MS * 2 : 0;
      for (const [userId, { el }] of planks) tradePlaces(el, before.get(userId), delay);
    }
    isFirstRender = false;
  }

  return { render };
}

function moveKeepingFocus(plank, slot) {
  const focused = plank.contains(document.activeElement) ? document.activeElement : null;
  slot.append(plank);
  focused?.focus({ preventScroll: true });
}

/** FLIP: start from the old position and slide to the one the layout gave us. */
function tradePlaces(plank, oldTop, delay) {
  if (oldTop === undefined) {
    plank.animate(
      [{ opacity: 0, transform: "translateY(-14px)" }, { opacity: 1, transform: "none" }],
      { duration: 300, easing: "ease-out" }
    );
    return;
  }
  const distance = oldTop - plank.getBoundingClientRect().top;
  if (Math.abs(distance) < 1) return;

  // A plank going up is carried in front of the ones coming down.
  const isRising = distance > 0;
  plank.style.zIndex = isRising ? 2 : 1;
  plank.animate(
    [
      { transform: `translateY(${distance}px)` },
      { transform: `translateY(${distance / 2}px) scale(${isRising ? 1.03 : 0.98})` },
      { transform: "none" },
    ],
    { duration: TRADE_MS, delay, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "backwards" }
  ).finished.then(() => (plank.style.zIndex = ""), () => {});
}

/** One plate per character, matched from the right so only changed digits flip. */
function hangPlates(row, text, animate) {
  const characters = [...text];
  row.style.setProperty("--count", characters.length);
  while (row.children.length > characters.length) row.firstElementChild.remove();
  while (row.children.length < characters.length) row.prepend(element("span", "plate"));

  [...row.children].forEach((plate, index) => {
    const character = characters[index];
    if (plate.dataset.value === character) return;
    plate.dataset.value = character;
    if (animate) flipPlate(plate, character);
    else showCharacter(plate, character);
  });
}

function showCharacter(plate, character) {
  plate.textContent = character;
  plate.classList.toggle("mark", /[,.]/.test(character));
}

async function flipPlate(plate, character) {
  const lift = plate.animate(
    [{ transform: "rotateX(0)" }, { transform: "rotateX(90deg)" }],
    { duration: FLIP_MS, easing: "ease-in" }
  );
  await lift.finished.catch(() => {});
  // A newer score may have replaced this one while the plate was turning.
  if (plate.dataset.value !== character) return;
  showCharacter(plate, character);
  plate.animate(
    [{ transform: "rotateX(-90deg)" }, { transform: "rotateX(14deg)", offset: 0.7 }, { transform: "rotateX(0)" }],
    { duration: FLIP_MS * 1.6, easing: "ease-out" }
  );
}
