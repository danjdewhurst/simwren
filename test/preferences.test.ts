import assert from "node:assert/strict";
import test from "node:test";
import { playerPreferences, type PlayerPreferences } from "../src/client/ui.ts";

const defaults: PlayerPreferences = {
  controls: { take: { key: "1", gamepad: 0, touch: "left" }, skip: { key: "s", gamepad: 1, touch: "right" } },
  sound: { on: false, muted: false, music: 0.5, effects: 0.8 },
  subtitles: true,
  subtitleScale: 1,
  reducedMotion: false,
  palette: "default",
};

test("preferences reject conflicts atomically and recover per player", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  };
  const open = (id = "a") => playerPreferences(id, defaults, storage);
  const a = open();
  const next = a.read();
  next.subtitleScale = 2;
  next.sound.muted = true;
  next.controls.take = { key: "ArrowUp", gamepad: 4, touch: "left" };
  assert.deepEqual(a.read(), defaults);
  assert.equal(a.save(next).persisted, true);
  for (const [field, value] of Object.entries({ key: "s", gamepad: 1, touch: "right" })) {
    const bad = a.read();
    Object.assign(bad.controls.take ?? {}, { [field]: value });
    assert.deepEqual(a.save(bad).problem, { reason: "conflict", field, action: "skip" });
  }
  assert.equal(a.save({ ...next, subtitleScale: Infinity }).problem?.reason, "invalid");
  assert.deepEqual(open().read(), next);
  assert.deepEqual(open("b").read(), defaults);
  a.reset();
  assert.deepEqual(open().read(), defaults);
  for (const corrupt of [
    "{",
    JSON.stringify({ version: 2, value: next }),
    JSON.stringify({ version: 1, value: { ...next, controls: {} } }),
  ]) {
    for (const key of data.keys()) data.set(key, corrupt);
    assert.deepEqual(open().read(), defaults);
  }
});
test("denied storage retains valid edits in memory", () => {
  const deny = () => {
    throw new Error("disabled");
  };
  const p = playerPreferences("a", defaults, { getItem: deny, setItem: deny });
  assert.deepEqual(p.save({ ...defaults, subtitles: false }), { problem: null, persisted: false });
  assert.equal(p.read().subtitles, false);
  p.reset();
  assert.deepEqual(p.read(), defaults);
});
