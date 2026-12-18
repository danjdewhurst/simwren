import * as T from "three/webgpu";
import { type Graph, GraphError, mirror, water, parseGraph, ports, types } from "./graph.ts";
import { createMaterial } from "./material.ts";

function get<E extends HTMLElement = HTMLButtonElement>(id: string) {
  return document.getElementById(id) as E;
}
function message(text: string, error = false) {
  get("status").textContent = text;
  get("status").classList.toggle("error", error);
}

// A small studio panorama supplies bright windows, a floor and a horizon.
const studio = document.createElement("canvas");
studio.width = 512;
studio.height = 256;
const ctx = studio.getContext("2d");
if (!ctx) throw new Error("Canvas unavailable");
const sky = ctx.createLinearGradient(0, 0, 0, 256);
for (const [i, c] of ["#899bb0", "#253245", "#66829a", "#132032", "#547286", "#152030"].entries())
  sky.addColorStop(i / 5, c);
ctx.fillStyle = sky;
ctx.fillRect(0, 0, 512, 256);
ctx.fillStyle = "white";
for (const x of [25, 175, 324, 430]) {
  ctx.fillRect(x, 45, 48, 15);
  for (let i = 0; i < 5; i++) ctx.fillRect(x + i * 9, 93, 8, 30);
}
const scene = new T.Scene();
scene.environment = new T.CanvasTexture(studio);
scene.environment.colorSpace = T.SRGBColorSpace;
scene.environment.mapping = T.EquirectangularReflectionMapping;
scene.environmentIntensity = 1.3;
const light = new T.DirectionalLight(0xffffff, 1.5);
light.position.set(2, 3, 2);
scene.add(light);
const camera = new T.PerspectiveCamera(39, 1, 0.1, 20);
camera.position.z = 3.4;
const sphere = new T.SphereGeometry(1, 96, 64);
const plane = new T.PlaneGeometry(2, 2);
let surface = createMaterial(mirror);
const model = new T.Mesh(sphere as T.BufferGeometry, surface.material);
scene.add(model);
const mesh = get<HTMLSelectElement>("mesh");
mesh.onchange = () => {
  model.geometry = mesh.selectedIndex ? plane : sphere;
  model.rotation.x = mesh.selectedIndex ? -0.68 : 0;
};
const choice = get<HTMLSelectElement>("renderer");
let renderer: T.WebGPURenderer | undefined;
async function release(value: T.WebGPURenderer | undefined) {
  try {
    await value?.dispose();
  } catch {
    /* A lost device may already have released its resources. */
  }
}
function failed(value: T.WebGPURenderer) {
  if (value !== renderer) return;
  renderer = undefined;
  get("stage").replaceChildren();
  get("backend").textContent = "Preview stopped · switch renderer to retry";
  release(value);
}
async function start() {
  let next: T.WebGPURenderer | undefined;
  choice.disabled = true;
  try {
    next = new T.WebGPURenderer({ alpha: true, antialias: true, forceWebGL: !choice.selectedIndex });
    const candidate = next;
    let lost = false;
    next.onDeviceLost = () => {
      lost = true;
      failed(candidate);
    };
    next.setSize(640, 640, false);
    await next.init();
    next.render(scene, camera);
    if (lost) throw new Error("Device lost");
    const previous = renderer;
    renderer = next;
    release(previous);
    get("stage").replaceChildren(next.domElement);
    const gpu = "isWebGPUBackend" in next.backend;
    get("backend").textContent = gpu ? "WebGPU" : choice.selectedIndex ? "WebGL 2 fallback" : "WebGL 2";
  } catch {
    release(next);
    get("backend").textContent = renderer
      ? "Switch failed · previous renderer active"
      : "Preview unavailable · try WebGL 2";
  } finally {
    choice.disabled = false;
  }
}
choice.onchange = start;
let seconds = 0,
  last = 0,
  paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
function frame(now: number) {
  if (!paused) seconds += (now - last) / 1000;
  last = now;
  surface.update(seconds);
  const current = renderer;
  if (current)
    try {
      current.render(scene, camera);
    } catch {
      failed(current);
    }
  requestAnimationFrame(frame);
}
function motion() {
  get("pause").textContent = paused ? "Play" : "Pause";
}
get("pause").onclick = () => {
  paused = !paused;
  motion();
};
motion();

const library = get<HTMLSelectElement>("library");
const name = get<HTMLInputElement>("name");
const samples = new Map<string, Graph>([
  ["Polished teal", mirror],
  ["Ripple water", water],
]);
const key = "simwren.materials.v1";
let graph = structuredClone(mirror);
let selection = library.value;
let revision = 0;
let baseline: string | null | undefined;
let preview = structuredClone(mirror);
name.oninput = () => {
  revision++;
};
const history: { preview: Graph; graph: Graph; name: string; selection: string }[] = [];
function remember() {
  revision++;
  history.push({ preview, graph: structuredClone(graph), name: name.value, selection });
  if (history.length > 80) history.shift();
}
function draw() {
  const svg = document.querySelector("svg");
  if (!svg) return;
  svg.replaceChildren();
  const rect = svg.getBoundingClientRect();
  for (const port of ports) {
    const source = graph.links[port];
    if (!source) continue;
    const from = get(source).parentElement?.parentElement;
    if (!from) continue;
    const a = from.getBoundingClientRect(),
      b = get("to-" + port).parentElement?.getBoundingClientRect();
    if (!b) continue;
    const x = a.right - rect.left,
      y = a.top + a.height / 2 - rect.top,
      end = b.left - rect.left - 17,
      h = b.top + b.height / 2 - rect.top,
      mid = (x + end) / 2;
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", `M${x} ${y} C${mid} ${y} ${mid} ${h} ${end} ${h}`);
    path.setAttribute("stroke", from.style.getPropertyValue("--tone"));
    path.setAttribute("stroke-width", "3");
    path.setAttribute("fill", "none");
    svg.append(path);
  }
}
function show(data: Graph) {
  const next = createMaterial(data);
  model.material = next.material;
  surface.dispose();
  surface = next;
  preview = structuredClone(data);
}
function refresh() {
  get("undo").disabled = !history.length;
  for (const port of ports) {
    get<HTMLInputElement>(port).value = String(graph[port]);
    get<HTMLSelectElement>("to-" + port).value = graph.links[port];
    get("value-" + port).textContent = String(graph[port]);
  }
  draw();
  try {
    show(graph);
    get("save").disabled = get("export").disabled = false;
    message("Valid graph · Select a Surface input to change its source.");
  } catch (error) {
    get("save").disabled = get("export").disabled = true;
    message(String(error) + " · Last valid preview", true);
  }
}
for (const [i, port] of ports.entries()) {
  const tone = ["#78f5d1", "#d483ff", "#73baff", "#fada76", "#ff997d"][i] ?? "white";
  const card = document.createElement("article");
  card.style.setProperty("--tone", tone);
  const control =
    port === "texture"
      ? "<select><option>grain</option><option>checker</option></select>"
      : port === "colour"
        ? '<input type="color">'
        : '<input type="range" min="0" max="1" step=".01">';
  card.innerHTML = `<h2>${port}<small>${types[port]}</small></h2><label>${control}<output id="value-${port}"></output></label>`;
  get("sources").append(card);
  const field = card.querySelector("input,select") as HTMLInputElement | HTMLSelectElement;
  field.id = port;
  field.setAttribute("aria-label", port);
  field.oninput = () => {
    get("value-" + port).textContent = field.value;
  };
  field.onchange = () => {
    remember();
    graph = { ...graph, [port]: port === "colour" || port === "texture" ? field.value : Number(field.value) };
    refresh();
  };
  const label = document.createElement("label");
  label.style.setProperty("--tone", tone);
  label.textContent = port[0]?.toUpperCase() + port.slice(1);
  const select = document.createElement("select");
  select.id = "to-" + port;
  select.add(new Option("Off", ""));
  for (const source of ports) select.add(new Option(source, source));
  label.append(select);
  get("surface").append(label);
  select.onchange = () => {
    remember();
    graph.links[port] = select.value as typeof port | "";
    refresh();
  };
}
new ResizeObserver(draw).observe(get("sources"));
function openGraph(title: string, input: unknown) {
  const next = parseGraph(input);
  remember();
  graph = next;
  name.value = title;
  selection = library.value = title;
  refresh();
}
library.onchange = () => openGraph(library.value, samples.get(library.value));
get("undo").onclick = () => {
  const previous = history.pop();
  if (!previous) return;
  revision++;
  show(previous.preview);
  graph = previous.graph;
  name.value = previous.name;
  selection = library.value = previous.selection;
  refresh();
};
function add(title: string, data: Graph) {
  if (!samples.has(title)) library.add(new Option(title, title));
  samples.set(title, data);
}
get("save").onclick = async () => {
  const title = name.value.trim();
  if (!title || title.length > 48 || title === "Polished teal" || title === "Ripple water")
    return message("Choose a new name of 1–48 characters.", true);
  if (baseline === undefined || !navigator.locks)
    return message("Cannot save safely · Export JSON instead.", true);
  if (samples.has(title) && !confirm("Replace " + title + "? Undo cannot restore the saved copy.")) return;
  const request = ++revision;
  const snapshot = parseGraph(graph);
  const prior = samples.get(title);
  try {
    await navigator.locks.request(key, () => {
      if (samples.get(title) !== prior)
        return message("This material changed · Save again to replace it.", true);
      if (localStorage.getItem(key) !== baseline)
        return message("Library changed · Export JSON and reload before saving.", true);
      const saved = new Map(Array.from(samples).slice(2));
      saved.set(title, snapshot);
      const data = JSON.stringify({ active: title, entries: [...saved] });
      localStorage.setItem(key, data);
      baseline = data;
      add(title, snapshot);
      if (request !== revision) return;
      selection = library.value = name.value = title;
      message("Saved " + title);
    });
  } catch {
    message("Cannot save locally · Export JSON instead.", true);
  }
};
get("export").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(parseGraph(graph), null, 2)], { type: "application/json" }),
  );
  a.download = (name.value.trim() || "material") + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
const file = get<HTMLInputElement>("file");
get("import").onclick = () => file.click();
file.onchange = async () => {
  const item = file.files?.[0];
  if (!item) return;
  file.value = "";
  const request = ++revision;
  try {
    if (item.size > 16384) return message("Import rejected · Graph exceeds 16 KiB", true);
    const text = await item.text();
    if (request !== revision) return;
    openGraph(item.name.replace(/\.json$/i, ""), JSON.parse(text));
  } catch (error) {
    if (request === revision)
      message(
        error instanceof GraphError
          ? error.message + " · Import rejected"
          : "Import rejected · Check the graph JSON.",
        true,
      );
  }
};
name.value = "Teal copy";
refresh();
try {
  const saved = localStorage.getItem(key);
  if (saved !== null) {
    const validated = new Map<string, Graph>();
    const { entries, active } = JSON.parse(saved);
    if (!Array.isArray(entries)) throw new Error("Invalid library");
    for (const [title, input] of entries) {
      if (typeof title !== "string" || !title.trim() || samples.has(title) || validated.has(title))
        throw new Error("Invalid material name");
      validated.set(title, parseGraph(input));
    }
    if (!validated.has(active)) throw new Error("Invalid active material");
    for (const [title, input] of validated) add(title, input);
    openGraph(active, samples.get(active));
    history.length = 0;
    get("undo").disabled = true;
  }
  baseline = saved;
} catch {
  message("Library unavailable · Export JSON instead.", true);
}
await start();
requestAnimationFrame(frame);
