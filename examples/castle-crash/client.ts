import { connect } from "../../src/client/connection.ts";
import type { Body, Move, View } from "./game.ts";
import { createScene } from "./scene.ts";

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
let top = false,
  weapon = 0,
  solo = false,
  waiting = false;
let view: View | undefined,
  record: View[] = [];
let blast: (Body & { tick: number }) | undefined;
let replayFrame: View | undefined;
let timer: number | undefined;
function command(turn: number): Move {
  return { turn, weapon, aim: aim.valueAsNumber, power: power.valueAsNumber };
}
let scheduled = false;
function draw() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const v = replayFrame ?? view;
    if (v) render(v, command(v.turn), top, blast);
  });
}
window.onresize = draw;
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
const room = connect<View, Move>(
  ({ state, slot, connected }) => {
    alone = !connected[1 - slot];
    const previous = view?.bodies.at(-1);
    if (state.turn !== view?.turn) blast = undefined;
    else if (state.elapsed && previous?.kind === "ball" && state.bodies.length < (view?.bodies.length ?? 0)) {
      blast = { ...previous, tick: state.elapsed };
    }
    if (state.elapsed && state.turn !== view?.turn) {
      stopReplay();
      record = [];
    }
    if (state.elapsed || (view?.elapsed && !state.elapsed)) record.push(state);
    if (!state.elapsed && state.winner === null && state.turn !== view?.turn) {
      record = [];
      stopReplay();
    }
    if (state.elapsed !== view?.elapsed || state.turn !== view?.turn || state.winner !== view?.winner) draw();
    view = state;
    teams.forEach((el, i) => {
      el.textContent = i === slot ? "You" : solo ? "Bot" : connected[i] ? "Rival" : "Open";
    });
    if (waiting && !alone) {
      waiting = false;
      if (slot === state.turn % 2) room.send(command(state.turn));
    }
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
    fire.disabled = waiting || (!alone && !won && (!mine || !!state.elapsed));
    fire.textContent = won ? "Rematch" : alone && !mine ? "Add bot" : "Fire!";
    replay.disabled = !!state.elapsed || !record.length;
  },
  reason => {
    status.textContent = reason === "full" ? "Room full" : "Disconnected · Reload to join";
    fire.disabled = true;
  },
);

// A local opponent uses the same public socket and validation as a human.
function joinBot() {
  let last = -1;
  const bot = connect<View, Move>(
    ({ state, slot }) => {
      if (state.elapsed || state.winner !== null || state.turn % 2 !== slot || last === state.turn) return;
      last = state.turn;
      const shot = Math.floor(last / 2);
      const turn = last;
      setTimeout(
        () => bot.send({ turn, weapon: shot % 4, aim: [18, -8, 0][shot % 3] ?? 0, power: 65 }),
        1250,
      );
    },
    () => {
      solo = false;
      waiting = false;
    },
  );
}
fire.onclick = () => {
  if (!view) return;
  stopReplay();
  if (alone && !solo) {
    waiting = true;
    solo = true;
    fire.disabled = true;
    joinBot();
  } else room.send(command(view.turn));
};
window.onkeydown = e => {
  if (e.code === "Space" && !e.repeat && !help.open && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    fire.click();
  }
};
