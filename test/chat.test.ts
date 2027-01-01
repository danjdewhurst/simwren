import { createVoice } from "../src/client/voice.ts";
import { createChat } from "../src/server/chat.ts";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import { game } from "../examples/seed-dash/game.ts";
import { attachRoom } from "../src/server.ts";

test("only admitted chat recipients receive room, team and nearby content", { timeout: 8000 }, async t => {
  const server = createServer();
  let now = 0;
  t.mock.method(performance, "now", () => now);
  let markRecorded!: () => void;
  const recorded = new Promise<void>(resolve => {
    markRecorded = resolve;
  });
  const trace: unknown[] = [];
  let silenced = false;
  const sockets = attachRoom(
    server,
    { ...game, slots: 3, tickMs: 10 },
    () => ({
      record(inputs) {
        trace.push(inputs);
        markRecorded();
      },
      finish() {},
    }),
    {
      radius: 3,
      member: (state, slot) => ({
        silenced,
        team: slot === 2 ? "b" : "a",
        position: state.birds[slot] ?? { x: 4, y: 4 },
      }),
    },
  );
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "ws://127.0.0.1:" + address.port + "/play";
  async function client() {
    const socket = new WebSocket(url);
    const packets: unknown[] = [];
    let revision = 0;
    socket.on("message", (data, binary) => {
      if (binary) packets.push(JSON.parse(data.toString()));
      else revision = JSON.parse(data.toString()).chatRevision;
    });
    await once(socket, "message");
    async function flush() {
      socket.ping();
      await once(socket, "pong");
    }
    const send = (packet: object) => socket.send(Buffer.from(JSON.stringify({ revision, ...packet })));
    send({ action: "join" });
    await flush();
    return {
      socket,
      send,
      flush,
      packets,
      get revision() {
        return revision;
      },
    };
  }
  const a = await client(),
    b = await client(),
    c = await client();
  async function acknowledge() {
    await Promise.all([b.flush(), c.flush()]);
    for (const peer of [b, c]) peer.send({ action: "join" });
    await Promise.all([b.flush(), c.flush()]);
  }
  await a.flush();
  a.send({ action: "join" });
  await acknowledge();
  const full = new WebSocket(url);
  assert.equal((await once(full, "close"))[0], 4001);
  const voice = Buffer.alloc(640, 1).toString("base64");
  const frames = (channel: string) => [
    { action: "text", channel, text: "private", slot: 0 },
    { action: "voice", channel, voice, slot: 0 },
  ];
  async function check(left: unknown[], right: unknown[]) {
    await a.flush();
    await Promise.all([b.flush(), c.flush()]);
    assert.deepEqual(b.packets.splice(0), left);
    assert.deepEqual(c.packets.splice(0), right);
  }
  for (const channel of ["room", "team", "nearby"]) {
    for (const packet of frames(channel)) a.send({ ...packet, slot: 1, team: "b" });
    await check(channel === "nearby" ? [] : frames(channel), channel === "team" ? [] : frames(channel));
  }
  b.send({ action: "mute", target: 0, enabled: true });
  c.send({ action: "block", target: 0, enabled: true });
  await Promise.all([b.flush(), c.flush()]);
  for (const packet of frames("room")) a.send(packet);
  await check(frames("room").slice(0, 1), []);
  c.send(frames("room")[0] as object);
  await c.flush();
  await a.flush();
  assert.deepEqual(a.packets, []);
  b.packets.length = 0;
  a.send({ action: "join" });
  a.send(frames("room")[0] as object);
  await check([], []);
  silenced = true;
  b.send(frames("room")[1] as object);
  await b.flush();
  await c.flush();
  assert.deepEqual(c.packets, []);
  silenced = false;
  const old = b.revision;
  a.socket.close();
  await once(a.socket, "close");
  const replacement = await client();
  assert.notEqual(replacement.revision, old);
  for (const packet of frames("room")) b.send({ ...packet, revision: old });
  await b.flush();
  await replacement.flush();
  assert.deepEqual(replacement.packets, []);
  // The replacement cannot send to a peer that has not yet seen the roster.
  replacement.send(frames("room")[1] as object);
  await replacement.flush();
  await acknowledge();
  assert.deepEqual(b.packets, []);
  assert.deepEqual(c.packets, []);
  b.send({ action: "block", target: 0, enabled: true, revision: old });
  await b.flush();
  now += 1000;
  replacement.send({ action: "voice", channel: "room", voice: "bad" });
  replacement.send({ action: "voice", channel: "unknown", voice });
  replacement.send(frames("room")[1] as object);
  await replacement.flush();
  await Promise.all([b.flush(), c.flush()]);
  assert.deepEqual(b.packets, frames("room").slice(1));
  assert.deepEqual(c.packets, b.packets);
  await recorded;
  assert(trace.length);
  for (const inputs of trace) assert.deepEqual(inputs, [null, null, null]);
});

test("voice limits reset after one second and membership is checked for each packet", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const packets: Buffer[] = [];
  const receiver = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (b: Buffer) => packets.push(b),
  } as unknown as WebSocket;
  const chat = createChat<string>(
    {
      radius: 1,
      member: (team, id) => {
        if (team === "failure") throw new Error("unavailable");
        if (!team && id === 1) return undefined;
        return { team: id === 0 ? "blue" : team };
      },
    },
    [null, receiver],
  );
  for (const slot of [0, 1]) chat.receive("blue", slot, JSON.stringify({ action: "join", revision: 1 }), 1);
  const voice = JSON.stringify({
    action: "voice",
    voice: Buffer.alloc(640).toString("base64"),
    channel: "team",
    revision: 1,
  });
  for (let i = 0; i < 61; i++) chat.receive("blue", 0, voice, 1);
  assert.equal(packets.length, 60);
  now = 1000;
  for (const team of ["", "failure", "red", "blue"]) chat.receive(team, 0, voice, 1);
  assert.equal(packets.length, 61);
});

test("a third seat change cannot undo a block between existing peers", () => {
  const packets: Buffer[] = [];
  const receiver = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (b: Buffer) => packets.push(b),
  } as unknown as WebSocket;
  const chat = createChat({ radius: 1, member: () => ({}) }, [receiver, receiver, null]);
  const join = (revision: number) => {
    for (const slot of [0, 1]) chat.receive({}, slot, JSON.stringify({ action: "join", revision }), revision);
  };
  join(1);
  chat.reset(2, 2);
  chat.receive({}, 0, JSON.stringify({ action: "block", target: 1, enabled: true, revision: 1 }), 2);
  join(2);
  const say = () =>
    chat.receive({}, 1, JSON.stringify({ action: "text", text: "hello", channel: "room", revision: 2 }), 2);
  say();
  assert.equal(packets.length, 0);
  chat.receive({}, 0, JSON.stringify({ action: "block", target: 1, enabled: false, revision: 2 }), 2);
  say();
  assert.equal(packets.length, 1);
});

for (const rate of [48000, 44100, 16000, 8000])
  test(`the microphone of a ${rate} Hz device sends 16 kHz voice`, async t => {
    type Packetizer = { port: { onmessage?: () => void }; process: (inputs: number[][][]) => boolean };
    let Processor: (new () => Packetizer) | undefined;
    let sent: (data: ArrayBuffer) => void = () => {};
    let offline = true;
    class FakeContext {
      sampleRate: number;
      audioWorklet = {
        async addModule(url: string) {
          if (offline) throw new DOMException("No module", "AbortError");
          const code = await resolveObjectURL(url)?.text();
          class Base {
            port = { postMessage: (data: ArrayBuffer) => sent(data) };
          }
          const register = (_: string, made: typeof Processor) => {
            Processor = made;
          };
          new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", code ?? "")(
            Base,
            register,
            rate,
          );
        },
      };
      constructor(options?: { sampleRate: number }) {
        this.sampleRate = options?.sampleRate ?? rate;
      }
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        // Firefox refuses a stream with another rate than the context.
        if (this.sampleRate !== rate) throw new DOMException("Other sample rate", "NotSupportedError");
        return { connect() {}, disconnect() {} };
      }
    }
    class FakeNode {
      port = { close() {}, postMessage() {}, onmessage: (_: { data: ArrayBuffer }) => {} };
      constructor() {
        sent = data => this.port.onmessage({ data });
      }
      disconnect() {}
    }
    const mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    for (const [name, value] of Object.entries({
      AudioContext: FakeContext,
      AudioWorkletNode: FakeNode,
      navigator: { mediaDevices },
    })) {
      const before = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { configurable: true, value });
      t.after(() => {
        if (before) Object.defineProperty(globalThis, name, before);
        else Reflect.deleteProperty(globalThis, name);
      });
    }
    const frames: Buffer[] = [];
    const states: string[] = [];
    const voice = createVoice(
      frame => frames.push(Buffer.from(frame, "base64")),
      state => states.push(state),
    );
    // One failed load must not turn the microphone off until the page reloads.
    await voice.start();
    assert.equal(states.at(-1), "Mic unavailable. Use text.");
    offline = false;
    await voice.start();
    assert.equal(states.at(-1), "Mic live");
    assert(Processor);
    const Made = Processor;
    // One second of a tone, in the blocks of a browser.
    const record = (frequency: number) => {
      frames.length = 0;
      const processor = new Made();
      const wave = Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * frequency * i) / rate) / 2);
      for (let i = 0; i < rate; i += 128) processor.process([[wave.slice(i, i + 128)]]);
      const bytes = Buffer.concat(frames);
      // Skip the first frame, where the tone starts with a click.
      return Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2) / 32767).slice(320);
    };
    const samples = record(500);
    assert(frames.length === 49 || frames.length === 50, `${frames.length} frames`);
    assert(frames.every(frame => frame.length === 640));
    const rises = samples.filter((value, i) => value >= 0 && (samples[i - 1] ?? 0) < 0).length;
    assert(Math.abs(rises - (frames.length - 1) * 10) <= 1, `${rises} waves in ${frames.length} frames`);
    const peak = (tone: number[]) => Math.max(...tone);
    assert(Math.abs(peak(samples) - 0.5) < 0.01, `The peak is ${peak(samples)}`);
    // 16 kHz voice cannot hold a tone above 8 kHz. Without a filter it returns as another, audible tone.
    if (rate > 20_000)
      for (const frequency of [9000, 10_000, 12_000, 15_000]) {
        const alias = peak(record(frequency));
        assert(alias < 0.005, `A ${frequency} Hz tone leaves the peak ${alias}`);
      }
    if (rate > 10_000) {
      const speech = peak(record(5000));
      assert(speech > 0.45, `A 5 kHz tone has the peak ${speech}`);
    }
    voice.close();
  });
