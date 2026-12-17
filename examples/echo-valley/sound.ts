import { spatialMix } from "../../src/client/spatial3d.ts";

type Point = { x: number; y: number; z: number };

function channel(context: AudioContext) {
  const volume = context.createGain();
  const stereo = context.createStereoPanner();
  let placed = false;
  volume.connect(stereo).connect(context.destination);
  return {
    input: volume,
    place(listener: Point, yaw: number, source: Point) {
      const { gain, pan } = spatialMix(listener, yaw, source);
      if (!placed) {
        volume.gain.value = gain;
        stereo.pan.value = pan;
        placed = true;
        return;
      }
      volume.gain.setTargetAtTime(gain, context.currentTime, 0.02);
      stereo.pan.setTargetAtTime(pan, context.currentTime, 0.02);
    },
  };
}

function forest(context: AudioContext) {
  // Filtered noise, with slow gusts that open the filter.
  const noise = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const wind = context.createBufferSource();
  wind.buffer = noise;
  wind.loop = true;
  const filter = context.createBiquadFilter();
  filter.frequency.value = 650;
  const gust = context.createOscillator();
  gust.frequency.value = 0.13;
  const depth = context.createGain();
  depth.gain.value = 320;
  gust.connect(depth).connect(filter.frequency);
  const level = context.createGain();
  level.gain.value = 0.055;
  wind.connect(filter).connect(level).connect(context.destination);
  gust.start();
  wind.start();
}

function note(output: GainNode, start: number, duration: number, from: number, to: number, peak: number) {
  const tone = output.context.createOscillator();
  tone.frequency.setValueAtTime(from, start);
  tone.frequency.exponentialRampToValueAtTime(to, start + duration);
  const envelope = output.context.createGain();
  envelope.gain.setValueAtTime(0, start);
  envelope.gain.linearRampToValueAtTime(peak, start + 0.012);
  envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  tone.connect(envelope).connect(output);
  tone.start(start);
  tone.stop(start + duration);
}

function scene(context: AudioContext) {
  forest(context);
  const call = channel(context);
  const steps = [0, 1].map(() => ({ ...channel(context), next: 0 }));
  let nextCall = 0;
  return (listener: Point, yaw: number, players: readonly (Point & { motion: string })[], animal: Point) => {
    const now = context.currentTime;
    call.place(listener, yaw, animal);
    if (now >= nextCall) {
      note(call.input, now, 0.22, 900, 1550, 0.18);
      note(call.input, now + 0.19, 0.3, 1350, 850, 0.15);
      nextCall = now + 2.2;
    }
    steps.forEach((step, index) => {
      const player = players[index];
      if (!player) return;
      step.place(listener, yaw, player);
      if (now < step.next || (player.motion !== "walk" && player.motion !== "run")) return;
      note(step.input, now, 0.14, index === 0 ? 195 : 245, 65, 0.13);
      step.next = now + (player.motion === "run" ? 0.25 : 0.42);
    });
  };
}

export function createSound() {
  let context: AudioContext | undefined;
  let play: ReturnType<typeof scene> | undefined;
  function disable() {
    play = undefined;
    void context?.close();
    context = undefined;
  }
  return {
    async enable() {
      context ??= new AudioContext();
      const audio = context;
      try {
        await audio.resume();
        if (context === audio) play ??= scene(audio);
      } catch (error) {
        if (context === audio) disable();
        throw error;
      }
    },
    disable,
    update(...args: Parameters<ReturnType<typeof scene>>) {
      play?.(...args);
    },
  };
}
