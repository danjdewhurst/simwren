import { createHash } from "node:crypto";
import type { Project } from "../../src/project3d.ts";

type Scene = Project["levels"][number];
const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
function describe(project: Project) {
  const entries = new Map<string, string>();
  entries.set("Start", project.start);
  entries.set("Scene order", JSON.stringify(project.levels.map(l => l.id)));
  entries.set("Asset order", JSON.stringify(project.assets.map(l => l.id)));
  for (const { id, vertices, gltf, ...rest } of project.assets) {
    const key = "Asset / " + id;
    entries.set(key, JSON.stringify(rest));
    entries.set(
      key + " / geometry",
      gltf ? "glTF " + hash(gltf) : vertices.length / 9 + " triangles · " + hash(JSON.stringify(vertices)),
    );
  }
  for (const level of project.levels) {
    const { objects, heights, ...rest } = level;
    const key = "Scene / " + level.id + " / ";
    for (const [k, v] of Object.entries(rest)) entries.set(key + k, JSON.stringify(v));
    heights.forEach((row, i) => void entries.set(key + "height row " + i, JSON.stringify(row)));
    const ids = objects.map((p, i) => p.objectId ?? "#" + i);
    entries.set(key + "order", JSON.stringify(ids));
    objects.forEach(
      ({ objectId: _id, ...v }, i) => void entries.set(key + "object " + ids[i], JSON.stringify(v)),
    );
  }
  if (project.prefabs) entries.set("Prefabs", JSON.stringify(project.prefabs));
  return entries;
}
function map(project: Project, scene: Scene | undefined, other: Scene | undefined, ref: string) {
  const heading = "<h3>" + escapeHtml(ref) + "</h3>";
  if (!scene) return heading + "Scene absent";
  const colors = new Map(project.assets.map(a => [a.id, a.color]));
  const marks = scene.heights.flatMap((row, z) =>
    row.map(
      (h, x) =>
        `<rect x="${x * 20}" y="${z * 20}" width="19" height="19" fill="hsl(154 30% ${86 - h * 4}%)"/>`,
    ),
  );
  scene.objects.forEach((p, i) => {
    const prior = p.objectId ? other?.objects.find(o => o.objectId === p.objectId) : other?.objects[i];
    const changed = JSON.stringify(prior) !== JSON.stringify(p);
    marks.push(`<g transform="translate(${p.x * 20 + 10} ${p.z * 20 + 10}) rotate(${-(p.rotation ?? 0)})"><title>${escapeHtml(JSON.stringify(p))}</title>
    ${changed ? '<circle r="12" fill="none" stroke="#b94118" stroke-width="3"/>' : ""}
    <rect x="-7" y="-7" width="14" height="14" rx="3" fill="${escapeHtml(colors.get(p.asset) ?? "#123")}"/><path d="M0 -6V0" stroke="white" stroke-width="2"/></g>`);
  });
  for (const p of scene.gems)
    marks.push(
      `<path transform="translate(${p.x * 20 + 10} ${p.z * 20 + 10})" d="M0 -7L6 0L0 7L-6 0Z" fill="#ffc944" stroke="#8a6010"/>`,
    );
  for (const [i, p] of scene.spawns.entries())
    marks.push(
      `<text x="${p.x * 20 + 10}" y="${p.z * 20 + 15}" text-anchor="middle" fill="#174e94" font-weight="bold">${i + 1}</text>`,
    );
  return heading + '<svg role="img" aria-label="Top view" viewBox="0 0 420 340">' + marks.join("") + "</svg>";
}
export function report(left: Project, right: Project, a: string, b: string) {
  const before = describe(left),
    after = describe(right);
  const changes = [...new Set([...before.keys(), ...after.keys()])].filter(
    k => before.get(k) !== after.get(k),
  );
  const rows = changes.map(
    k =>
      `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(before.get(k) ?? "Absent")}</td><td>${escapeHtml(after.get(k) ?? "Absent")}</td></tr>`,
  );
  const scenes = [...new Set([...left.levels, ...right.levels].map(l => l.id))].map(id => {
    const x = left.levels.find(l => l.id === id),
      y = right.levels.find(l => l.id === id);
    return `<section><h2>${escapeHtml(x?.name ?? y?.name ?? "")} <small> / ${escapeHtml(id)}</small></h2>
    <div><article>${map(left, x, y, a)}</article><article>${map(right, y, x, b)}</article></div></section>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Studio revision review</title><style>
  body{max-width:980px;margin:32px auto;padding:0 22px;background:#f4f7f6;color:#12363a;font:16px/1.45 system-ui;overflow-wrap:anywhere}
  header,div{display:flex;align-items:center;justify-content:space-between;gap:18px}header{color:#076858;font-weight:700;border-bottom:1px solid #bfd4ce;padding-bottom:16px}
  div{align-items:start}article{flex:1;min-width:0}h2{margin:22px 0 4px}small{color:#516b69;font-weight:400}
  h3{margin:0 0 10px;font:600 15px monospace;color:#126b5c}section,table{background:white;border:1px solid #dae4e0;border-radius:14px}
  section{padding:0 24px 16px;margin:18px 0}svg{width:100%;max-height:320px}table{width:100%;table-layout:fixed;border-spacing:0;text-align:left}
  td,th{padding:12px;vertical-align:top;border-top:1px solid #dae4e0}thead th{border:none;color:#076858}td{font:14px/1.5 monospace}td:last-child{background:#ecf9f3}
  </style><header>Simwren Studio &nbsp; / &nbsp; Revision review<span>${changes.length} changes</span></header>
  <p>Rings mark changed objects. Numbers mark spawns. Diamonds mark gems.</p>
  ${scenes.join("")}<table><thead><tr><th>Field</th><th>${escapeHtml(a)}</th><th>${escapeHtml(b)}</th></tr></thead><tbody>${rows.join("")}</tbody></table></html>`;
}
