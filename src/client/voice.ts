// Firefox refuses a microphone in an AudioContext with another sample rate, so the browser chooses the rate.
// Each 16 kHz sample is a windowed sinc over the input around it. The filter removes the sound above 8 kHz,
// which would otherwise fold back into the speech. Never send partial frames.
// The audio thread calls a processor until it returns false, even after its node disconnects.
const processor = `
class Packetizer extends AudioWorkletProcessor {
  frame = new DataView(new ArrayBuffer(640))
  offset = 0
  live = true
  scale = Math.max(1, sampleRate / 16000)
  reach = Math.ceil(16 * this.scale)
  size = 2 * this.reach
  // Holds each sample twice, so the last samples are always one run.
  line = new Float32Array(2 * this.size)
  at = 0
  // Time to the next output, in 1/16000 of an input sample.
  due = 0
  filters = new Map()
  constructor() {
    super()
    this.port.onmessage = () => { this.live = false }
  }
  process(inputs) {
    for (const sample of inputs[0][0] ?? []) {
      this.line[this.at] = this.line[this.at + this.size] = sample
      this.at = (this.at + 1) % this.size
      for (; this.due < 16000; this.due += sampleRate) {
        const filter = this.filter(this.due)
        let sum = 0
        for (let i = 0; i < this.size; i++) sum += this.line[this.at + i] * filter[i]
        this.write(sum)
      }
      this.due -= 16000
    }
    return this.live
  }
  // A rate has few distinct times, such as 1 for 48000 Hz and 160 for 44100 Hz.
  filter(due) {
    let filter = this.filters.get(due)
    if (!filter) {
      filter = Float32Array.from({ length: this.size }, (_, i) => {
        const time = i + 1 - this.reach - due / 16000
        const angle = Math.PI * 0.9 * time / this.scale
        return (angle ? Math.sin(angle) / angle : 1) * Math.cos(Math.PI * time / this.size) ** 2
      })
      const total = filter.reduce((sum, value) => sum + value)
      filter = filter.map(value => value / total)
      this.filters.set(due, filter)
    }
    return filter
  }
  write(sample) {
    this.frame.setInt16(this.offset, Math.max(-1,Math.min(1,sample))*32767,true)
    this.offset += 2
    if(this.offset === 640){
      this.port.postMessage(this.frame.buffer)
      this.offset = 0
    }
  }
}
registerProcessor("packetizer",Packetizer)`;

/** One local microphone and a short, independent playback queue per remote slot. */
export function createVoice(send: (voice: string) => void, status: (message: string) => void) {
  let context: AudioContext | undefined;
  let microphone: AudioContext | undefined;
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
      microphone ??= new AudioContext();
      const ctx = microphone;
      void listen();
      // This rejects only if close() comes first.
      ctx.resume().catch(() => {});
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
        // The next press of the button loads the module again.
        ready.catch(() => {
          ready = undefined;
        });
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
    void microphone?.close();
  }
  return { listen, start, stop, play, clear, close };
}
