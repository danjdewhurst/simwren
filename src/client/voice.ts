// Run the microphone at the AudioContext sample rate. Never send partial frames.
// The audio thread calls a processor until it returns false, even after its node disconnects.
const processor = `
class Packetizer extends AudioWorkletProcessor {
  frame = new DataView(new ArrayBuffer(640))
  offset = 0
  live = true
  constructor() {
    super()
    this.port.onmessage = () => { this.live = false }
  }
  process(inputs) {
    for (const sample of inputs[0][0] ?? []) {
      this.frame.setInt16(this.offset, Math.max(-1,Math.min(1,sample))*32767,true)
      this.offset += 2
      if(this.offset === 640){
        this.port.postMessage(this.frame.buffer)
        this.offset = 0
      }
    }
    return this.live
  }
}
registerProcessor("packetizer",Packetizer)`;

/** One local microphone and a short, independent playback queue per remote slot. */
export function createVoice(send: (voice: string) => void, status: (message: string) => void) {
  let context: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let node: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let ready: Promise<void> | undefined;
  let generation = 0;
  let held = false;
  let closed = false;
  const queues = new Map<number, { end: number; clips: Set<AudioBufferSourceNode> }>();
  function audio() {
    context ??= new AudioContext({ sampleRate: 16000 });
    return context;
  }
  async function listen() {
    if (closed) return;
    try {
      await audio().resume();
    } catch {
      if (!closed) status("Audio unavailable. Use text.");
    }
  }
  function stop() {
    generation++;
    held = false;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    source?.disconnect();
    source = undefined;
    // Any message ends the processor.
    node?.port.postMessage("stop");
    node?.port.close();
    node?.disconnect();
    node = undefined;
    if (!closed) status("Mic off");
  }
  async function start() {
    if (closed || held) return;
    held = true;
    const id = ++generation;
    status("Waiting for microphone…");
    try {
      const ctx = audio();
      void listen();
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (id !== generation) {
        for (const track of input.getTracks()) track.stop();
        return;
      }
      stream = input;
      for (const track of input.getTracks())
        track.onended = () => {
          if (id === generation) stop();
        };
      if (!ready) {
        const url = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }));
        ready = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      }
      await ready;
      if (id !== generation) return;
      node = new AudioWorkletNode(ctx, "packetizer", { numberOfOutputs: 0 });
      node.port.onmessage = event => {
        if (id === generation) send(btoa(String.fromCharCode(...new Uint8Array(event.data))));
      };
      source = ctx.createMediaStreamSource(input);
      source.connect(node);
      status("Mic live");
    } catch {
      if (id === generation) {
        stop();
        status("Mic unavailable. Use text.");
      }
    }
  }
  function play(slot: number, voice: string) {
    if (context?.state !== "running") return;
    const ctx = context;
    const queue = queues.get(slot) ?? { end: 0, clips: new Set<AudioBufferSourceNode>() };
    if (queue.end > ctx.currentTime + 0.25) return;
    const data = new DataView(Uint8Array.from(atob(voice), c => c.charCodeAt(0)).buffer);
    const buffer = ctx.createBuffer(1, 320, 16000);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < 320; i++) samples[i] = data.getInt16(i * 2, true) / 32768;
    const clip = ctx.createBufferSource();
    clip.buffer = buffer;
    clip.connect(ctx.destination);
    queue.clips.add(clip);
    clip.onended = () => queue.clips.delete(clip);
    const when = Math.max(queue.end, ctx.currentTime);
    clip.start(when);
    queue.end = when + buffer.duration;
    queues.set(slot, queue);
  }
  function clear(slot: number) {
    for (const clip of queues.get(slot)?.clips ?? []) clip.stop();
    queues.delete(slot);
  }
  function close() {
    if (closed) return;
    closed = true;
    stop();
    for (const slot of queues.keys()) clear(slot);
    void context?.close();
  }
  return { listen, start, stop, play, clear, close };
}
