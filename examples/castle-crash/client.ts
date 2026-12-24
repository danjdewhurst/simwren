import { connect } from "../../src/client/connection.ts";
import type { Snapshot } from "../../src/game.ts";
import { createScene } from "./scene.ts";
import { type Body, type Move, type Packet, unpack, type View } from "./shared.ts";

function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing Castle Crash control " + selector);
  return node;
}
const status = get("#status"),
  fire = get<HTMLButtonElement>("#fire"),
  replay = get<HTMLButtonElement>("#replay");
const camera = get("#camera"),
  help = get<HTMLDialogElement>("dialog");
const aim = get<HTMLInputElement>("#aim"),
  power = get<HTMLInputElement>("#power");
const weapons = Array.from(document.querySelectorAll<HTMLButtonElement>("section button"));
const teams = [get("#red"), get("#blue")];
const render = createScene(get<HTMLCanvasElement>("canvas"));
const still = matchMedia("(prefers-reduced-motion: reduce)");
let top = false,
  weapon = 0,
  solo = false,
  waiting = false;
let view: View | undefined,
  record: View[] = [];
let blast: (Body & { tick: number }) | undefined;
let replayFrame: View | undefined;
let timer: number | undefined;
function command({ match, round, turn }: View): Move {
  return { match, round, turn, weapon, aim: aim.valueAsNumber, power: power.valueAsNumber };
}
let scheduled = false;
function draw() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const v = replayFrame ?? view;
    if (v) render(v, command(v), top, still.matches, blast);
  });
}
window.onresize = draw;
still.onchange = draw;
aim.oninput = () => {
  get("#direction").textContent = aim.value;
  draw();
};
power.oninput = () => {
  get("#strength").textContent = power.value + "%";
  draw();
};
weapons.forEach((button, i) => {
  button.onclick = () => {
    weapon = i;
    weapons.forEach((el, j) => {
      el.setAttribute("aria-pressed", String(j === i));
    });
    draw();
  };
});
camera.onclick = () => {
  top = !top;
  camera.textContent = top ? "Side view" : "Top view";
  draw();
};
get("#help").onclick = () => help.showModal();
function stopReplay() {
  clearInterval(timer);
  replayFrame = undefined;
  replay.textContent = "↻ Replay";
  draw();
}
replay.onclick = () => {
  if (replayFrame) return stopReplay();
  const frames = record.slice();
  let i = 0;
  replay.textContent = "Back to live";
  replayFrame = frames[0];
  timer = window.setInterval(() => {
    replayFrame = frames[++i];
    if (!replayFrame) stopReplay();
    draw();
  }, 75);
};
let alone = true;
let bot: ReturnType<typeof connect<Packet, Move>> | undefined;
let botMatch: number | undefined;
let pending: Move | undefined;
let playerSlot = -1;
let botShotPending = false;
let latest: Snapshot<Packet> | undefined;
const room = connect<Packet, Move>(
  snapshot => {
    latest = snapshot;
    show(snapshot);
  },
  reason => {
    bot?.close();
    status.textContent = reason === "full" ? "Room full" : "Disconnected · Reload to join";
    fire.disabled = true;
  },
);
function show(snapshot: Snapshot<Packet>) {
  const { state: packet, slot, connected } = snapshot;
  const state = unpack(packet);
  playerSlot = slot;
  alone = !connected[1 - slot];
  const reset = state.match !== view?.match || state.round !== view?.round;
  const previous = view?.bodies.at(-1);
  if (reset || state.turn !== view?.turn) {
    botShotPending = false;
    record = [];
    blast = undefined;
    stopReplay();
  } else if (state.elapsed && previous?.kind === "ball" && state.bodies.length < view.bodies.length) {
    blast = { ...previous, tick: state.elapsed };
  }
  if (state.elapsed || (!reset && view?.elapsed && !state.elapsed)) record.push(state);
  if (state.elapsed !== view?.elapsed || state.turn !== view?.turn || state.winner !== view?.winner) draw();
  view = state;
  teams.forEach((el, i) => {
    el.textContent = i === slot ? "You" : botMatch === state.match ? "Bot" : connected[i] ? "Rival" : "Open";
  });
  if (waiting && !alone && state.match === botMatch) {
    waiting = false;
    if (slot === state.turn % 2 && pending) room.send({ ...pending, match: state.match });
    pending = undefined;
  }
  // A private room pauses without both players, and a bot cannot take the reserved seat.
  const paused = alone && "phase" in snapshot;
  const won = state.winner !== null;
  const mine = state.turn % 2 === slot;
  status.textContent = won
    ? state.winner === 2
      ? "Draw"
      : state.winner === slot
        ? "Victory!"
        : "Defeat"
    : state.elapsed
      ? "Shot " + state.turn + " in flight"
      : mine
        ? "Your turn · Sink the crown"
        : solo
          ? "Bot’s turn"
          : "Rival’s turn";
  fire.disabled = waiting || paused || (!alone && !won && (!mine || !!state.elapsed));
  fire.textContent = won ? "Rematch" : alone && !paused && !mine ? "Add bot" : "Fire!";
  replay.disabled = botShotPending || !!state.elapsed || !record.length;
}

// A local opponent uses the same public socket and validation as a human.
function joinBot() {
  let replyAt: number | undefined;
  let last = -1;
  bot = connect<Packet, Move>(
    ({ state, slot, connected }) => {
      if (
        (pending && state.match !== pending.match + 1) ||
        slot === playerSlot ||
        !connected[playerSlot] ||
        (botMatch !== undefined && state.match !== botMatch)
      ) {
        bot?.close();
        return;
      }
      if (botMatch === undefined) {
        botMatch = state.match;
        // The player's snapshot can arrive first. Do not hold the first shot until the next idle one.
        if (latest?.state.match === botMatch) show(latest);
      }
      if (state.elapsed || state.winner !== null || state.turn % 2 !== slot) {
        replyAt = undefined;
        last = -1;
        return;
      }
      if (
        last === state.turn ||
        view?.match !== state.match ||
        view.round !== state.round ||
        view.turn !== state.turn ||
        view.elapsed
      )
        return;
      replyAt ??= performance.now() + 1250;
      if (replayFrame || performance.now() < replyAt) return;
      last = state.turn;
      const shot = Math.floor(last / 2) + state.round;
      const sent = bot?.send({
        match: state.match,
        round: state.round,
        turn: last,
        weapon: shot % 4,
        aim: [18, -8, 0][shot % 3] ?? 0,
        power: 65,
      });
      if (sent) {
        botShotPending = true;
        replay.disabled = true;
      }
    },
    () => {
      botMatch = undefined;
      pending = undefined;
      solo = false;
      waiting = false;
    },
  );
}
fire.onclick = () => {
  if (!view) return;
  stopReplay();
  if (alone && !solo) {
    pending = command(view);
    waiting = true;
    solo = true;
    fire.disabled = true;
    joinBot();
  } else room.send(command(view));
};
window.onkeydown = e => {
  if (e.code === "Space" && !e.repeat && !help.open && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    fire.click();
  }
};
