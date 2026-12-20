import type { Snapshot } from "../../game.ts";
import { createReplay } from "./replay.ts";

/** Bind a player timeline to a game-owned container. Call reset when the connection closes. */
export function bindReplay<View>(
  container: HTMLElement,
  tickMs: number,
  render: (frame: Snapshot<View> | undefined) => void,
  durationMs = 30000,
) {
  const replay = createReplay<View>(tickMs, durationMs);
  const toggle = document.createElement("button");
  const timeline = document.createElement("input");
  const speed = document.createElement("select");
  const live = document.createElement("button");
  const elapsed = document.createElement("span");
  toggle.type = live.type = "button";
  live.textContent = "Live";
  timeline.type = "range";
  timeline.setAttribute("aria-label", "Replay position");
  speed.setAttribute("aria-label", "Playback speed");
  speed.add(new Option("1×", "1"));
  speed.add(new Option("½×", "0.5"));
  container.replaceChildren(toggle, timeline, elapsed, speed, live);

  let animation = 0;
  let wasActive = false;
  function refresh() {
    cancelAnimationFrame(animation);
    const frame = replay.view(performance.now());
    const { first, last, tick, playing, active } = replay;
    if (wasActive && !active && container.contains(document.activeElement))
      container.focus({ preventScroll: true });
    wasActive = active;
    toggle.textContent = !active ? "Replay" : playing ? "Pause" : "Play";
    toggle.disabled = timeline.disabled = last <= first;
    timeline.min = String(first);
    timeline.max = String(last);
    timeline.value = String(active ? tick : last);
    const seconds = (((last - (active ? tick : first)) * tickMs) / 1000).toFixed(1);
    elapsed.textContent = (active ? "−" : "") + seconds + " s";
    timeline.setAttribute("aria-valuetext", active ? seconds + " seconds before clip end" : "Live");
    live.disabled = !active;
    render(frame);
    if (playing) animation = requestAnimationFrame(refresh);
  }
  function play() {
    replay.play(performance.now(), speed.value === "0.5" ? 0.5 : 1);
  }
  toggle.onclick = () => {
    if (replay.playing) replay.pause();
    else play();
    refresh();
  };
  speed.onchange = () => {
    if (replay.playing) play();
    refresh();
  };
  timeline.oninput = () => {
    replay.seek(timeline.valueAsNumber);
    refresh();
  };
  live.onclick = () => {
    replay.live();
    refresh();
  };
  refresh();
  return {
    get active() {
      return replay.active;
    },
    receive(snapshot: Snapshot<View> & { epoch?: unknown }) {
      replay.receive(snapshot);
      if (!replay.active) refresh();
    },
    reset() {
      replay.reset();
      refresh();
    },
  };
}
