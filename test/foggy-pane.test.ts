import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import test from "node:test";
import {
  awayTicks,
  drawerPoints,
  game,
  guessTicks,
  initial,
  invariant,
  judge,
  type Move,
  pointsAt,
  revealTicks,
  roster,
  type State,
  secretDeck,
  shuffled,
  turnTicks,
  type View,
} from "../examples/foggy-pane/game.ts";
import {
  applyInk,
  decode,
  encode,
  grid,
  type Ink,
  isFull,
  type Line,
  maxPoints,
  maxStrokes,
  type Point,
  pointsIn,
  type Stroke,
  slots,
  strokePoints,
} from "../examples/foggy-pane/ink.ts";
import { project } from "../examples/foggy-pane/match.ts";
import { createOutbox } from "../examples/foggy-pane/outbox.ts";
import { createFoggyPaneRooms, secretRules } from "../examples/foggy-pane/serve.ts";
import { words } from "../examples/foggy-pane/words.ts";
import { acceptsCommand } from "../src/game.ts";
import { createRandom } from "../src/random.ts";
import { peer } from "./room-peer.ts";

const deck = ["lighthouse", "hot dog", "kite", "swan", "igloo"];
const dots = (count: number, from = 0): Point[] =>
  Array.from({ length: count }, (_, i) => ({ x: from + i, y: 7 }));
const line = (count: number, more = false, wide = false): Line => ({ line: encode(dots(count)), wide, more });

type Draft = Move | { guess: string } | Line | { tool: "undo" | "clear" };
/** Run one tick. Each command gets the turn and the count of its player, as the page does. */
function step(state: State, moves: Record<number, Draft> = {}) {
  const inputs = Array.from({ length: slots }, (_, slot): Move | null => {
    const draft = moves[slot];
    if (draft === undefined) return null;
    const input = (
      typeof draft === "string" || "turn" in draft
        ? draft
        : { turn: state.turn, n: state.players[slot]?.sent ?? 0, ...draft }
    ) as Move;
    assert(acceptsCommand(game, state, slot, input), JSON.stringify(input));
    return input;
  });
  const next = game.step(state, inputs);
  assert.equal(invariant(next), undefined);
  return next;
}
function wait(state: State, ticks: number) {
  let next = state;
  for (let tick = 0; tick < ticks; tick++) next = step(next);
  return next;
}
const begin = (active = 3) => step(initial(deck, active), { 0: "start" });
const change = (state: State, slot: number, name: "joined" | "resumed" | "disconnected") => {
  const next = roster(state, slot, name, 0);
  assert.equal(invariant(next), undefined);
  return next;
};
const scores = (state: State) => state.players.map(({ score }) => score);

test("eight bots play a whole round and every tick replays", () => {
  const { result, trace, summary } = project.playtest();
  assert(result.ok);
  assert.equal(summary.repeatable, true);
  assert.equal(result.state.turn, slots);
  assert(result.state.result.every(({ score }) => score > 0));
  assert(project.replay(JSON.parse(JSON.stringify(trace))).ok);
  // If this hash changes, an old trace no longer replays. Raise the revision, so the report names the cause.
  const states = JSON.stringify([trace.initialState, trace.steps.map(step => step.expectedState)]);
  const sha256 = createHash("sha256").update(states).digest("hex").slice(0, 16);
  assert.deepEqual([project.rulesRevision, sha256], ["2", "3abc37e6de547825"]);
});

test("altered commands and idle players keep every invariant", () => {
  const result = project.fuzz({ runs: 1, seed: 5 });
  assert(result.ok, JSON.stringify(result));
  for (const name of ["start", "line,more,n,turn,wide", "n,tool,turn", "guess,n,turn"])
    assert((result.commands?.[name]?.accepted ?? 0) > 0, name);
});

test("a round needs three players, gives each one turn and ends with the result", () => {
  assert.equal(acceptsCommand(game, initial(deck, 2), 0, "start"), false);
  assert.equal(acceptsCommand(game, initial(deck, 3), 3, "start"), false);
  let state = step(initial(deck, 3), { 2: "start" });
  const turns: [number, string][] = [];
  while (state.phase !== "final") {
    assert.equal(state.phase, "draw");
    turns.push([state.drawer, state.word]);
    assert.equal(acceptsCommand(game, state, 0, "start"), false);
    state = wait(state, turnTicks);
    assert.deepEqual([state.phase, state.ending], ["reveal", "time"]);
    state = wait(state, revealTicks);
  }
  assert.deepEqual(turns, [
    [0, "lighthouse"],
    [1, "hot dog"],
    [2, "kite"],
  ]);
  assert.deepEqual(
    state.result.map(({ slot, place }) => [slot, place]),
    [
      [0, 1],
      [1, 1],
      [2, 1],
    ],
  );
  // The next round goes on with new words and a new turn number.
  state = step(state, { 1: "start" });
  assert.deepEqual([state.round, state.turn, state.word, state.result], [2, 4, "swan", []]);
});

test("a fast guess gives more points, and the turn ends when everyone found the word", () => {
  let state = step(begin(), { 1: { guess: "Light House!" } });
  assert.equal(pointsAt(turnTicks), 100);
  assert.equal(pointsAt(1), 51);
  assert.deepEqual([state.phase, state.players[1]?.found, scores(state)[1]], ["draw", true, 0]);
  assert.equal(acceptsCommand(game, state, 1, { turn: 1, n: 1, guess: "kite" }), false);
  state = wait(state, 299);
  state = step(state, { 2: { guess: "the lighthouse" } });
  assert.deepEqual([state.phase, state.ending], ["reveal", "all"]);
  assert.deepEqual(scores(state).slice(0, 3), [2 * drawerPoints, 100, 75]);
  // Two correct guesses in one tick give the same points.
  const both = step(begin(), { 1: { guess: "lighthouse" }, 2: { guess: "lighthouse" } });
  assert.deepEqual(scores(both).slice(0, 3), [50, 100, 100]);
});

test("a guess matches without case, spaces, accents, article or plural, and a close one shows no text", () => {
  for (const guess of ["hot dog", "HOTDOG", " a hot-dog ", "Hót Dogs", "the hot dog"])
    assert.equal(judge(guess, "hot dog"), "found", guess);
  // These would give the word to the others, so the log must not repeat them.
  for (const guess of ["hot dig", "hotdo", "hhot dog", "two hot dogs?", "red hot dog", "chotdog"])
    assert.equal(judge(guess, "hot dog"), "close", guess);
  for (const guess of ["dog", "hot", "cold cat", "кот", "ho"])
    assert.equal(judge(guess, "hot dog"), "miss", guess);
  let state = step(begin(), { 1: { guess: "lighthuse" }, 2: { guess: " <b>boat</b> " } });
  assert.deepEqual(
    state.log.map(({ slot, kind, text }) => [slot, kind, text]),
    [
      [1, "close", ""],
      [2, "miss", "<b>boat</b>"],
    ],
  );
  // One guess in a second, so a program cannot try the whole list.
  const again = { turn: 1, n: 1, guess: "tower" };
  for (let tick = 1; tick < guessTicks; tick++) {
    assert.equal(acceptsCommand(game, state, 1, again), false);
    state = step(state);
  }
  assert.equal(acceptsCommand(game, step(state), 1, again), true);
});

/** The plurals that do more than add an "s". An empty text means that the word has no other plural. */
const plurals: Record<string, string> = Object.fromEntries(
  `barbecue barbecues, birdhouse birdhouses, bookshelf bookshelves, broccoli, butterfly butterflies,
  cactus cactuses, cherry cherries, compass compasses, dragonfly dragonflies, eyeglasses, fireworks, goldfish goldfishes, grapes,
  hourglass hourglasses, jellyfish jellyfishes, mailbox mailboxes, octopus octopuses, ostrich ostriches,
  pancakes, sandwich sandwiches, scissors, snowman snowmen, spaghetti, stairs, strawberry strawberries,
  toothbrush toothbrushes, tornado tornadoes, volcano volcanoes, witch witches`
    .split(",")
    .map(pair => pair.trim().split(" "))
    .map(([word, plural = ""]) => [word, plural]),
);

test("the usual plural of every word counts as found, and no form of the word enters the log", () => {
  for (const word of Object.keys(plurals)) assert(words.includes(word), word);
  for (const word of words) {
    // A new word with such an ending needs its plural in the list above.
    if (/(?:[sxzfo]|ch|sh|man|[^aeiou]y)$/.test(word) && !plurals[word])
      assert(word in plurals || ["avocado", "flamingo", "igloo", "kangaroo"].includes(word), word);
    const plural = plurals[word] ?? `${word}s`;
    if (plural)
      for (const guess of [plural, `the ${plural}`]) assert.equal(judge(guess, word), "found", guess);
    for (const form of [word, plural || word])
      for (const guess of [`my ${form}`, `${form}!x`, form.slice(0, -1)])
        assert.notEqual(judge(guess, word), "miss", `${guess} for ${word}`);
  }
  for (const [guess, word] of [
    ["cacti", "cactus"],
    ["octopi", "octopus"],
    ["avocadoes", "avocado"],
    ["tornados", "tornado"],
    ["eyeglass", "eyeglasses"],
    ["grape", "grapes"],
  ] as const)
    assert.notEqual(judge(guess, word), "miss", guess);
  const state = step({ ...begin(), word: "butterfly" }, { 1: { guess: "butterflies" } });
  assert.deepEqual([state.log[0]?.kind, state.log[0]?.text], ["found", ""]);
});

test("each pass of the words has a new secret order, and no word comes twice in a row", () => {
  const play = (secret: string) => {
    let state = initial(deck, 3, secret);
    const said: string[] = [];
    while (said.length < deck.length * 40) {
      state = step(
        state,
        state.phase === "final" ? { 0: "start" } : state.phase === "lobby" ? { 0: "start" } : {},
      );
      if (state.phase === "draw") said.push(state.word);
      if (state.clock) state = { ...state, clock: 1 };
    }
    return said;
  };
  const said = play("one");
  const passes = Array.from({ length: 40 }, (_, i) => said.slice(i * deck.length, (i + 1) * deck.length));
  for (const pass of passes) assert.deepEqual([...pass].sort(), [...deck].sort());
  assert.deepEqual(passes[0], deck);
  assert(new Set(passes.map(pass => pass.join())).size > 20);
  assert(said.every((word, i) => word !== said[i - 1]));
  // The first pass tells nothing about the second one without the secret.
  assert.notDeepEqual(play("two"), said);
  assert.deepEqual(play("one"), said);
});

/** Every text in a value, without the ink, whose characters can spell anything. */
function texts(value: unknown, key = ""): string[] {
  if (typeof value === "string") return key === "points" ? [] : [value];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, item]) => texts(item, name));
}
const letters = (text: string) => text.toLowerCase().replace(/[^a-z]/g, "");

test("no view shows the word or a correct guess before the turn ends, except to the drawer", () => {
  const random = createRandom(11);
  let state = initial(shuffled(4).slice(0, 30), slots);
  const seen = new Set<string>();
  const said = ["found", "close", "miss", "none"] as const;
  for (let tick = 0; tick < 1800; tick++) {
    const { phase, word, drawer } = state;
    const recorded = JSON.parse(JSON.stringify(state));
    // No later word of the deck may be visible either.
    const hidden = state.deck.slice(state.turn - 1, state.turn + slots).map(letters);
    for (let slot = 0; slot < slots; slot++) {
      const view = game.view(state, slot);
      // The same check covers a recorded view and the messages of a room.
      const shown = [view, project.snapshot(recorded, slot).state];
      for (const secret of ["deck", "secret", "players", "guesses", "strokes", "log"])
        assert(
          shown.every(item => !(secret in (item as object))),
          secret,
        );
      const open = phase === "reveal" || (phase === "draw" && slot === drawer);
      assert.equal(view.word, open ? word : "", `slot ${slot} in ${phase}`);
      seen.add(`${phase} ${slot === drawer}`);
      if (open) continue;
      if (!word) continue;
      for (const text of shown.flatMap(item => texts(item)).map(letters))
        assert(!hidden.some(secret => text.includes(secret)), `slot ${slot}`);
    }
    const moves: Record<number, Draft> = {};
    if (phase === "lobby" || phase === "final") moves[random.integer(slots)] = "start";
    else if (phase === "draw")
      state.players.forEach((player, slot) => {
        if (slot === drawer) moves[slot] = line(3, tick % 9 > 0);
        else if (!player.found && !player.wait) {
          const kind = random.pick(said);
          if (kind === "none") return;
          const guess = { found: word.toUpperCase(), close: `my ${word}`.slice(0, 24), miss: "zzz" }[kind];
          if (kind !== "found" || random.integer(12) === 0) moves[slot] = { guess };
        }
      });
    if (phase === "draw" && state.clock > 60) state = { ...state, clock: 60 };
    state = step(state, moves);
  }
  assert.deepEqual(
    [...seen].sort(),
    ["draw false", "draw true", "final false", "reveal false", "reveal true"].concat("lobby false").sort(),
  );
});

test("only the drawer draws, a guesser guesses, and a late command cannot reach the next turn", () => {
  const state = begin();
  const mark = { turn: 1, n: 0 };
  const ok = (slot: number, input: unknown) => acceptsCommand(game, state, slot, input);
  assert.equal(ok(0, { ...mark, ...line(1) }), true);
  assert.equal(ok(1, { ...mark, ...line(1) }), false);
  assert.equal(ok(1, { ...mark, tool: "clear" }), false);
  assert.equal(ok(0, { ...mark, guess: "kite" }), false);
  assert.equal(ok(1, { ...mark, guess: "kite" }), true);
  assert.equal(ok(5, { ...mark, guess: "kite" }), false);
  for (const wrong of [{ turn: 2 }, { turn: 0 }, { n: 1 }])
    assert.equal(ok(0, { ...mark, ...line(1), ...wrong }), false, JSON.stringify(wrong));
  for (const guess of [
    "",
    " ",
    "...",
    "123",
    "x".repeat(25),
    "a\u0000b",
    "li\u200bght",
    "a\nb",
    "\u202ekite",
    5,
  ])
    assert.equal(ok(1, { ...mark, guess }), false, JSON.stringify(guess));
  for (const text of ["", "abc", "abcde", "ab d", "ab\u00e9d", encode(dots(strokePoints + 1)), ["abcd"]])
    assert.equal(ok(0, { ...mark, line: text, wide: false, more: false }), false, JSON.stringify(text));
  for (const input of [null, "clear", {}, { ...mark, tool: "fill" }, { ...mark, ...line(1), extra: 1 }])
    assert.equal(ok(0, input), false, JSON.stringify(input));
});

test("points survive the text form, and a long line continues in a new stroke", () => {
  const corners = [
    { x: 0, y: 0 },
    { x: grid - 1, y: grid - 1 },
    { x: 63, y: 64 },
    { x: 4000, y: 5 },
  ];
  assert.deepEqual(decode(encode(corners)), corners);
  let strokes = applyInk([], line(60));
  const [first] = strokes;
  strokes = applyInk(strokes, line(64, true, true));
  assert.deepEqual(
    strokes.map(({ id, more, wide, points }) => [id, more, wide, points.length / 4]),
    [
      [1, false, false, 64],
      [2, true, false, 60],
    ],
  );
  assert.equal(first?.points.length, 240, "The older list must not change");
  strokes = applyInk(strokes, line(1, false, true));
  assert.equal(strokes.length, 3);
  // Undo takes back the whole line, not only its last part.
  strokes = applyInk(applyInk(strokes, "undo"), "undo");
  assert.deepEqual(strokes, []);
  assert.deepEqual(applyInk([], "undo"), []);
  assert.equal(applyInk([], line(2, true))[0]?.more, false);
  assert.deepEqual(applyInk(applyInk([], line(5)), "clear"), []);
});

test("a full pane takes no more ink but still counts the command", () => {
  let strokes: readonly Stroke[] = [];
  for (let i = 0; i < 60; i++) strokes = applyInk(strokes, line(64, i % 2 > 0));
  assert.equal(pointsIn(strokes), maxPoints);
  let spots: readonly Stroke[] = [];
  for (let i = 0; i < maxStrokes + 20; i++) spots = applyInk(spots, line(1));
  assert.equal(spots.length, maxStrokes);
  const state = step({ ...begin(), strokes }, { 0: line(9) });
  assert.deepEqual([pointsIn(state.strokes), state.players[0]?.sent], [maxPoints, 1]);
  assert.equal(pointsIn(step(state, { 0: { tool: "clear" } }).strokes), 0);
});

test("a full pane refuses a new line and the rest of it, and never adds that to the last line", () => {
  let spots: readonly Stroke[] = [];
  for (let i = 0; i < maxStrokes - 1; i++) spots = applyInk(spots, line(1));
  assert.equal(isFull(spots), false);
  spots = applyInk(spots, line(1));
  assert.equal(isFull(spots), true);
  assert(pointsIn(spots) < maxPoints);
  let state: State = { ...begin(), strokes: spots };
  for (const ink of [line(1), line(9, true), line(9, true)]) state = step(state, { 0: ink });
  assert.deepEqual([state.strokes, state.players[0]?.sent], [spots, 3]);
  // Undo makes space again.
  state = step(step(state, { 0: { tool: "undo" } }), { 0: line(9) });
  assert.deepEqual([state.strokes.length, pointsIn(state.strokes)], [maxStrokes, maxStrokes + 8]);
});

test("the turn ends without points when the drawer stays away", () => {
  let state = step(begin(), { 1: { guess: "lighthouse" } });
  state = change(state, 0, "disconnected");
  state = wait(state, awayTicks - 1);
  assert.equal(state.phase, "draw");
  // A return in time goes on with the same turn and picture.
  const back = step(change(state, 0, "resumed"));
  assert.deepEqual([back.phase, back.away, game.view(back, 0).word], ["draw", 0, "lighthouse"]);
  state = step(state);
  assert.deepEqual([state.phase, state.ending, scores(state)[1]], ["reveal", "away", 0]);
  state = wait(state, revealTicks);
  assert.deepEqual([state.drawer, state.word], [1, "hot dog"]);
});

test("the turn waits a short time for a guesser who drops, and not for one who stays away", () => {
  const state = change(step(begin(), { 1: { guess: "lighthouse" } }), 2, "disconnected");
  // A reload that takes one tick changes nothing for the player.
  const back = change(step(state), 2, "resumed");
  assert.equal(step(back).phase, "draw");
  const found = step(back, { 2: { guess: "lighthouse" } });
  assert.deepEqual([found.phase, found.ending], ["reveal", "all"]);
  const left = wait(state, awayTicks - 1);
  assert.equal(left.phase, "draw");
  const ended = step(left);
  assert.deepEqual([ended.phase, ended.ending], ["reveal", "all"]);
  // The next turn starts without this player, so it does not wait.
  const next = wait(ended, revealTicks);
  assert.deepEqual([next.phase, next.drawer], ["draw", 1]);
  assert.equal(step(next, { 0: { guess: "hot dog" } }).phase, "reveal");
});

test("a new player guesses at once, draws in the next round and never sees the word of a lost drawer", () => {
  let state = change(begin(), 3, "joined");
  assert.deepEqual([state.phase, state.order, state.players[3]?.active], ["draw", [1, 2], true]);
  state = step(state, { 3: { guess: "lighthouse" } });
  assert.equal(state.players[3]?.found, true);

  // A new player takes the seat of the drawer. The old turn ends before the first view.
  const lost = change(step(state, { 0: line(4) }), 0, "disconnected");
  const taken = change(lost, 0, "joined");
  assert.deepEqual([taken.phase, taken.ending, scores(taken)], ["reveal", "away", Array(slots).fill(0)]);

  // An absent player keeps a place in the order and the points. A new one in that seat gets neither.
  const away = change(state, 1, "disconnected");
  assert.deepEqual(change(away, 1, "resumed"), state);
  const heir = change(change(state, 3, "disconnected"), 3, "joined");
  assert.deepEqual([heir.players[3]?.found, heir.log.length], [false, 0]);
  let next = wait(step(wait(away, awayTicks), { 2: { guess: "lighthouse" } }), revealTicks);
  assert.deepEqual([next.drawer, next.order], [2, [1]]);
  next = wait(change(next, 1, "resumed"), turnTicks + revealTicks);
  assert.deepEqual([next.drawer, next.order], [1, []]);
  assert.throws(() => roster(state, slots, "joined", 0), /Unknown Foggy Pane seat/);
});

test("a round with one player left goes to the result, and a new player gets no old win", () => {
  let state = step(begin(), { 1: { guess: "lighthouse" } });
  state = change(change(wait(state, turnTicks - 1), 1, "disconnected"), 2, "disconnected");
  state = wait(state, revealTicks);
  assert.equal(state.phase, "final");
  assert.deepEqual(
    state.result.map(({ slot, score, gone }) => [slot, score, gone]),
    [
      [1, 100, false],
      [0, 25, false],
    ],
  );
  state = change(state, 1, "joined");
  assert.deepEqual(state.result[0], { slot: 1, score: 100, place: 1, gone: true });
  assert.equal(scores(state)[1], 0);
});

test("random seat changes and commands keep every invariant", () => {
  const random = createRandom(3);
  let state = initial(shuffled(2), 1);
  let rounds = 0;
  for (let tick = 0; tick < 4000; tick++) {
    if (random.integer(25) === 0) {
      const slot = 1 + random.integer(slots - 1);
      const name = state.players[slot]?.active ? "disconnected" : random.pick(["joined", "resumed"] as const);
      const before = JSON.stringify(state);
      const next = change(state, slot, name);
      assert.equal(JSON.stringify(state), before);
      state = next;
    }
    if (state.clock > 60) state = { ...state, clock: 60 };
    const moves: Record<number, Draft> = {};
    state.players.forEach((_, slot) => {
      const mark = { turn: state.turn, n: state.players[slot]?.sent ?? 0 };
      const options: Move[] = [
        "start",
        { ...mark, ...line(1 + random.integer(64), random.integer(2) > 0) },
        { ...mark, tool: random.pick(["undo", "clear"]) },
        { ...mark, guess: random.integer(8) ? "a cat" : state.word || "a cat" },
      ];
      const pick = random.pick(options);
      if (acceptsCommand(game, state, slot, pick)) moves[slot] = pick;
    });
    state = step(state, moves);
    rounds = state.round;
  }
  assert(rounds > 5, `${rounds} rounds`);
});

test("lost, late and repeated commands leave the same picture on both sides", () => {
  const random = createRandom(8);
  let state = begin();
  let epoch = 1;
  let sequence = 0;
  let ack = 0;
  let waiting: { sequence: number; input: Move }[] = [];
  let lost = 0;
  const outbox = createOutbox(input => {
    if (random.integer(6) === 0) return false;
    waiting.push({ sequence: ++sequence, input: input as Move });
    return sequence;
  });
  // The page reads a snapshot before a player can draw.
  outbox.receive({ slot: 0, ack, epoch, state: game.view(state, 0) });
  let expected: readonly Stroke[] = [];
  const add = (ink: Ink) => {
    expected = applyInk(expected, ink);
    outbox.add(ink);
  };
  for (let tick = 0; tick < 1500 && state.clock > 10; tick++) {
    if (tick < 300) {
      if (random.integer(40) === 0) add(random.pick(["undo", "undo", "clear"]));
      const start = random.integer(12) === 0;
      for (let i = 0; i < random.integer(9); i++)
        add({ line: encode([{ x: tick, y: i }]), wide: tick % 5 === 0, more: !(start && !i) });
    }
    // The page shows its own ink at once, whatever is still on the way.
    assert.deepEqual(outbox.preview(state.strokes), expected, `tick ${tick}`);
    if (random.integer(3) === 0) {
      // Another player comes or goes, so the room forgets the waiting commands.
      lost += waiting.length;
      waiting = [];
      epoch++;
    }
    // The network can hold a command back for some ticks.
    const arrived = random.integer(4) ? waiting.splice(0) : [];
    const last = arrived.at(-1);
    if (last) ack = last.sequence;
    // The room keeps only one command for each tick.
    lost += Math.max(0, arrived.length - 1);
    const input = last && acceptsCommand(game, state, 0, last.input) ? last.input : null;
    state = game.step(
      state,
      Array.from({ length: slots }, (_, slot) => (slot ? null : input)),
    );
    outbox.receive({ slot: 0, ack, epoch, state: game.view(state, 0) });
  }
  assert(lost > 20);
  assert.equal(outbox.size, 0);
  assert.deepEqual(state.strokes, expected);
  // Ink for an old turn must not reach the next one.
  outbox.add(line(3));
  outbox.receive({ slot: 0, ack, epoch, state: { phase: "draw", turn: 2, sent: 0, found: [] } });
  assert.equal(outbox.size, 0);
});

test("a guess that waits behind the correct one is not sent", () => {
  let state = begin();
  let sequence = 0;
  let input: Move | null = null;
  const sent: string[] = [];
  const outbox = createOutbox(command => {
    input = command as Move;
    if ("guess" in command) sent.push(command.guess);
    return ++sequence;
  });
  const receive = () => outbox.receive({ slot: 1, ack: sequence, epoch: 1, state: game.view(state, 1) });
  receive();
  // The room refuses the second one until the wait is over, so the outbox keeps it and tries again.
  for (const guess of ["boat", "lighthouse", "tower"]) outbox.add({ guess });
  for (let tick = 0; tick < 3 * guessTicks; tick++) {
    input = null;
    receive();
    const move = input;
    state = step(state, move && acceptsCommand(game, state, 1, move) ? { 1: move } : {});
  }
  assert.equal(state.players[1]?.found, true);
  assert.equal(outbox.size, 0);
  assert.deepEqual([sent[0], sent.at(-1)], ["boat", "lighthouse"]);
});

test("the word list has unique words that a player can type", () => {
  assert(words.length > 150);
  assert.equal(new Set(words.map(letters)).size, words.length);
  for (const word of words) {
    assert.match(word, /^[a-z]+(?: [a-z]+)*$/);
    assert(word.length > 2 && word.length <= 24, word);
    assert.equal(judge(word, word), "found");
  }
});

test("a live room sends small changes, hides the word and gives each room its own words", async t => {
  const { server, sockets, rooms } = createFoggyPaneRooms();
  t.after(async () => {
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const endpoint = `ws://127.0.0.1:${address.port}/play`;
  type Partial = { fields: View; changed: (Stroke | object)[]; base: number | null; tick: number };
  const fields = (frame: unknown) => (frame as Partial).fields;
  async function room() {
    const creator = peer(endpoint, { type: "create" });
    await creator.until(frame => frame.phase === "playing", 20_000);
    const { invite } = creator.seat;
    assert(invite);
    const guests = [];
    for (let i = 0; i < 2; i++) {
      const guest = peer(endpoint, { type: "join", invite });
      await guest.until(frame => frame.phase === "playing", 20_000);
      guests.push(guest);
    }
    const all = [creator, ...guests];
    await creator.until(frame => frame.connected.filter(Boolean).length === 3, 20_000);
    creator.send("start");
    for (const player of all) await player.until(frame => fields(frame).phase === "draw", 20_000);
    return all;
  }
  const [drawer, guesser, third] = await room();
  assert(drawer && guesser && third);
  const { word, turn } = fields(drawer.frame);
  assert(words.includes(word));
  const messages: string[] = [];
  for (const { socket } of [guesser, third]) socket.on("message", data => messages.push(String(data)));
  for (let n = 0; n < 12; n++) {
    drawer.send({ turn, n, ...line(64, n > 0) });
    await guesser.until(frame => fields(frame).phase === "draw", 20_000);
    await drawer.until(frame => fields(frame).sent > n, 20_000);
  }
  guesser.send({ turn, n: 0, guess: word });
  await third.until(frame => fields(frame).found[1] === true, 20_000);
  for (const message of messages) {
    for (const text of texts(JSON.parse(message))) assert(!letters(text).includes(letters(word)));
    assert(!message.includes(word));
  }
  // The picture has 768 points, so a full one needs more than 3 kB. A change needs one stroke at most.
  const largest = Math.max(...messages.map(message => message.length));
  assert(largest < 1800, `${largest} bytes`);
  // Each room makes its own secret. Compare whole orders, because two rooms can start with the same word.
  const [one, two] = [secretRules.initial(), secretRules.initial()];
  assert.notEqual(one.secret, two.secret);
  for (const { deck, secret } of [one, two]) {
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.deepEqual(deck, secretDeck(words, secret, 0));
    assert.deepEqual([...deck].sort(), [...words].sort());
  }
  assert.notDeepEqual(one.deck, two.deck);
});

test("the rooms command serves Foggy Pane without its word list", { timeout: 60_000 }, async t => {
  const args = ["examples/cli.ts", "rooms", "--game", "foggy-pane", "--port", "0", "--json"];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
  const exited = once(child, "close");
  t.after(() => child.kill("SIGKILL"));
  const [ready] = await once(createInterface({ input: child.stdout }), "line", { signal: t.signal });
  const { url, rooms } = JSON.parse(ready);
  assert.equal(rooms, "private");
  const own = ["", "client.js", "ink.js", "outbox.js", "pen.js", "art.js"];
  const shared = ["src/client/ui.js", "src/client/connection.js", "src/client/rooms.js"];
  for (const file of [...own, ...shared]) {
    const response = await fetch(url + file, { signal: t.signal });
    assert.equal(response.status, 200, file);
    const body = await response.text();
    assert.doesNotMatch(body, /from "node:|(?:game|words)\.js/, file);
    // Common words such as "camera" can occur in code, but a list of them cannot.
    const found = words.filter(word => new RegExp(`\\b${word}\\b`).test(body));
    assert(found.length < 3, `${file} has ${found.join()}`);
  }
  for (const file of ["serve", "bot", "match", "game", "words"])
    for (const type of ["js", "ts"])
      assert.equal((await fetch(`${url}${file}.${type}`, { signal: t.signal })).status, 404, file);
  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  // A value import from the rules would bring the list to the browser.
  for (const file of ["client", "ink", "outbox", "pen", "art"]) {
    const source = await readFile(`examples/foggy-pane/${file}.ts`, "utf8");
    assert.doesNotMatch(source, /^import (?!type).*from "\.\/(?:game|words)\.ts"/m, file);
  }
});
