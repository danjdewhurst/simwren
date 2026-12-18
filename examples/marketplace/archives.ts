// Exact JSON bytes for the offline sample packs. Keep digests in the reviewed catalogue.
function archive(file: string, content: string) {
  return JSON.stringify({ format: "simwren-pack", version: 1, file, content });
}
function pyramid(height: number) {
  return archive(
    "peak.obj",
    `v -1 0 -1
v 1 0 -1
v 1 0 1
v -1 0 1
v 0 ${height} 0
f 1 5 2
f 2 5 3
f 3 5 4
f 4 5 1
f 1 2 3
f 1 3 4
`,
  );
}
export const archives = new Map([
  ["summit@1", pyramid(1)],
  ["summit@2", pyramid(2)],
  [
    "crossing@1",
    archive(
      "crossing.json",
      JSON.stringify({
        format: "simwren-level",
        version: 1,
        id: "crossing",
        tiles: ["..~..", "..=..", "..~.."],
        legend: { ".": { name: "grass" }, "~": { name: "water", solid: true }, "=": { name: "bridge" } },
        spawns: [{ id: "start", kind: "player", x: 0, y: 1 }],
      }),
    ),
  ],
  [
    "mist@1",
    archive(
      "wind.json",
      JSON.stringify({
        ticksPerDay: 600,
        daysPerSeason: 5,
        weatherTicks: 100,
        seed: 17,
        westWind: -3,
        eastWind: 2,
      }),
    ),
  ],
  [
    "pulse@1",
    archive(
      "pulse.ts.txt",
      "export function pulse(tick: number) {\n  return 1 - Math.abs((tick % 60) / 30 - 1);\n}\n",
    ),
  ],
  ["legacy@1", archive("beacon.ts.txt", "export const brightness = 1;\n")],
]);
