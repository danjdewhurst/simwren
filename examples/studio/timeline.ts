import { capture, type Sample, tickTimer } from "./profile.ts";
import type { createViewport } from "./viewport.ts";

const lanes = [
  ["frameMs", "Frame · ms", "Display", "#80d6ff"],
  ["ticks", "Ticks", "CPU", "#7be5bc"],
  ["stepMs", "Step · ms", "CPU", "#7be5bc"],
  ["physicsMs", "Physics · ms", "CPU", "#efbe74"],
  ["renderMs", "Submit · ms", "Graphics", "#c7adff"],
  ["calls", "Draw calls", "Graphics", "#c7adff"],
  ["gpuMs", "GPU · ms", "Graphics", "#ffa1bc"],
  ["heapMiB", "Heap · MiB", "Memory", "#f5da7f"],
  ["rx", "In · bytes", "Network", "#87dbeb"],
  ["tx", "Out · bytes", "Network", "#87dbeb"],
] as const;

// Associate asynchronous results with the original frame, even across buffer rollover.
export function graphics(gl: WebGL2RenderingContext) {
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const pending = new Map<WebGLQuery, Sample>();
  const totals = new WeakMap<Sample, { left: number; ms: number }>();
  function clear() {
    for (const q of pending.keys()) gl.deleteQuery(q);
    pending.clear();
  }
  function poll() {
    if (!ext || !pending.size) return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      clear();
      return;
    }
    for (const [q, sample] of pending) {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const total = totals.get(sample);
      if (total) {
        total.ms += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        if (--total.left === 0) sample.gpuMs = total.ms;
      }
      gl.deleteQuery(q);
      pending.delete(q);
    }
  }
  return {
    clear,
    poll,
    render(sample: Sample, draw: () => number) {
      const query = ext && pending.size < 16 ? gl.createQuery() : null;
      // A skipped or discarded query leaves the frame incomplete.
      const total = totals.get(sample) ?? { left: 0, ms: 0 };
      total.left++;
      totals.set(sample, total);
      sample.gpuMs = null;
      if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      const start = performance.now();
      try {
        sample.calls += draw();
      } finally {
        sample.renderMs += performance.now() - start;
        if (query) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          pending.set(query, sample);
        }
      }
    },
  };
}

export function timeline(view: ReturnType<typeof createViewport>, network: boolean) {
  if (!document.querySelector('meta[name="simwren-profile"]')) return;
  const host = document.createElement("div");
  host.id = "profiler";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
 :host{position:fixed;z-index:1000;right:12px;top:76px;width:min(462px,94vw);color:#eff8fc;font:13px system-ui;box-shadow:0 8px 28px #10232944;border-radius:14px;overflow:auto;max-height:70vh;background:#122931f7}
 header,footer{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:10px 12px}
 :host(.compact){width:auto;top:auto;bottom:96px}:host(.compact) header>*:not(#toggle),:host(.compact) canvas,:host(.compact) footer{display:none}
 #toggle,output{margin-right:auto}button,select{font:inherit;color:inherit;border:1px solid #507077;background:#203d46;border-radius:7px;padding:5px 8px;cursor:pointer}
 button:hover{background:#345860}canvas{display:block;width:100%;cursor:crosshair}input{width:100%;accent-color:#7be5bc}output{color:#aed2d6;font-variant-numeric:tabular-nums}
 </style><header><button id="toggle" aria-expanded="true">Hide profiler</button><select aria-label="Subsystem"><option>All</option><option>Display</option><option>CPU</option><option>Graphics</option><option>Memory</option><option>Network</option></select><button>Pause</button><button>Export JSON</button></header><canvas width="924" aria-label="Frame history"></canvas><footer><input type="range" min="0" aria-label="Inspect frame"><output></output><button>Peak frame</button></footer>`;
  document.body.append(host);
  const canvas = root.querySelector("canvas");
  const ctx = canvas?.getContext("2d");
  const filter = root.querySelector("select");
  const slider = root.querySelector("input");
  const output = root.querySelector("output");
  const [toggle, pause, save, peak] = root.querySelectorAll("button");
  if (!toggle || !canvas || !ctx || !filter || !slider || !output || !pause || !save || !peak) {
    host.remove();
    return;
  }
  toggle.onclick = () => {
    const compact = host.classList.toggle("compact");
    toggle.textContent = compact ? "Show profiler" : "Hide profiler";
    toggle.setAttribute("aria-expanded", String(!compact));
  };
  host.onkeydown = e => {
    if (e.key.startsWith("Arrow") || (e.composedPath()[0] === filter && /^[wasd]$/i.test(e.key)))
      e.stopPropagation();
  };
  host.addEventListener("focusin", e => e.stopPropagation());
  const log = capture(network);
  const timer = tickTimer();
  const frames = log.frames;
  let painted: Sample[] = [];
  let paused = false;
  let gpu: ReturnType<typeof graphics> | undefined;
  const paint = () => {
    painted = frames.slice();
    const rows = lanes.filter(row => filter.value === "All" || filter.value === row[2]);
    canvas.height = rows.length * 52;
    ctx.scale(2, 2);
    ctx.font = "13px system-ui";
    slider.max = String(Math.max(0, frames.length - 1));
    if (!paused) slider.value = slider.max;
    const index = slider.valueAsNumber;
    const selected = frames[index];
    const width = 240 / Math.max(1, frames.length);
    output.textContent =
      (network ? "Hosted" : "Local") + " · " + (selected ? index + 1 : 0) + " / " + frames.length + " frames";
    rows.forEach(([key, title, , color], i) => {
      const y = i * 26;
      ctx.fillStyle = i % 2 ? "#213b44" : "#19333b";
      ctx.fillRect(0, y, 462, 26);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.fillText(title, 12, y + 18);
      const value = selected?.[key];
      ctx.textAlign = "right";
      ctx.fillText(value == null ? "Unavailable" : String(+value.toFixed(3)), 450, y + 18);
      const max = Math.max(0.001, ...frames.map(s => s[key] ?? 0));
      frames.forEach((s, j) => {
        const h = (20 * (s[key] ?? 0)) / max;
        ctx.fillRect(116 + j * width, y + 23 - h, width, h);
      });
      ctx.fillStyle = "#fff";
      ctx.fillRect(116 + (index + 0.5) * width, y, 1, 26);
    });
  };
  let last = performance.now(),
    updated = 0;
  const freeze = (index: number) => {
    if (!frames.length) return;
    log.discardPartial();
    paused = true;
    pause.textContent = "Resume";
    slider.max = String(frames.length - 1);
    slider.value = String(index);
    paint();
  };
  pause.onclick = () => {
    if (!paused) return freeze(frames.length - 1);
    paused = false;
    pause.textContent = "Pause";
    last = performance.now();
  };
  const inspect = (index: number) => {
    if (index < 0 || index >= painted.length) return;
    frames.splice(0, frames.length, ...painted);
    freeze(index);
  };
  slider.oninput = () => inspect(slider.valueAsNumber);
  canvas.onpointerdown = e =>
    inspect(Math.floor((((e.offsetX * 462) / canvas.clientWidth - 116) * painted.length) / 240));
  filter.onchange = paint;
  peak.onclick = () =>
    freeze(frames.reduce((best, s, i) => (s.frameMs > (frames[best]?.frameMs ?? 0) ? i : best), 0));
  save.onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([log.json()], { type: "application/json" }));
    a.download = "profile.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  view.observeRender((gl, draw) => {
    if (paused) {
      draw();
      return;
    }
    gpu ??= graphics(gl);
    gpu.render(log.current, draw);
  });
  let id = 0;
  const frame = () => {
    if (!paused) {
      const now = performance.now();
      gpu?.poll();
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      log.finish(now - last, memory?.usedJSHeapSize);
      last = now;
      if (now - updated > 150) {
        paint();
        updated = now;
      }
    }
    id = requestAnimationFrame(frame);
  };
  id = requestAnimationFrame(frame);
  return {
    physics(active: boolean) {
      if (!paused) timer.physics(active);
    },
    step<T>(step: () => T) {
      if (paused) return step();
      const { result, timing } = timer.measure(step);
      log.tick(timing);
      return result;
    },
    snapshot(tick: number | undefined, state: unknown) {
      if (!paused) log.snapshot(tick, state);
    },
    traffic(direction: "rx" | "tx", bytes: number) {
      if (!paused) log.traffic(direction, bytes);
    },
    end() {
      cancelAnimationFrame(id);
      gpu?.clear();
      view.observeRender();
      if (!paused) freeze(frames.length - 1);
      pause.disabled = true;
    },
    close() {
      cancelAnimationFrame(id);
      gpu?.clear();
      view.observeRender();
      host.remove();
    },
  };
}
