import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseProject, projectLevel } from "../../src/project3d.ts";
import { inspectLayout, runLayout } from "../layout-corpus.ts";
import { createGame } from "../../examples/studio/game.ts";

// Reports and session files carry this version. Raise it with every change to a brief, layout or outcome.
export const version = 2;
export const tasks = {
  rename: {
    seed: 42,
    hash: "212a10db4223a12341f5b47e752ddeb8fd8a4ba5504cec0f45da4bf90885dd97",
    name: "Reed Hollow",
    brief: "Rename the starting level to Reed Hollow and save the complete project.",
  },
  fork: {
    seed: 127,
    hash: "1d1745f1d5e329e22a1b58c45e364006ea26713d70502f26e0f431960643c013",
    name: "North Pier",
    brief:
      "Keep the original level. Copy it, name the copy North Pier, set it as start and save the complete project.",
  },
};
export type Task = keyof typeof tasks;
export const phases = ["cold", "warm"] as const;
type Phase = (typeof phases)[number];
export type Trial = {
  task: Task;
  phase: Phase;
  authorMs: number;
  interventions: number;
  failure:
    | null
    | "timeout"
    | "abandoned"
    | "invalid project"
    | "wrong edit"
    | "load"
    | "edit"
    | "download"
    | "route";
  measurementFailed?: boolean;
  tickUs?: number;
  frameMs?: number;
  heapBytes?: number;
  transferBytes?: number;
};
export function fixture(task: Task) {
  const { result } = runLayout(tasks[task].seed);
  const project = parseProject(result.level);
  if (
    createHash("sha256")
      .update(JSON.stringify(projectLevel(project)))
      .digest("hex") !== tasks[task].hash
  )
    throw new Error("Fixture changed. Version the protocol before use.");
  return project;
}

export function evaluate(task: Task, input: unknown): Pick<Trial, "failure" | "tickUs"> {
  let project: ReturnType<typeof parseProject>;
  try {
    if (
      !input ||
      typeof input !== "object" ||
      !("projectVersion" in input) ||
      input.projectVersion !== 1 ||
      "version" in input
    )
      return { failure: "invalid project" };
    project = parseProject(input);
  } catch {
    return { failure: "invalid project" };
  }
  const original = fixture(task);
  const edited = projectLevel(project);
  const base = projectLevel(original);
  if (
    !isDeepStrictEqual(edited, { ...base, name: tasks[task].name }) ||
    project.levels.some(l => l.exits?.length) ||
    project.levels.length !== (task === "fork" ? 2 : 1) ||
    (task === "fork" &&
      !project.levels.some(
        l => l.id !== project.start && isDeepStrictEqual(projectLevel(project, l.id), base),
      ))
  )
    return { failure: "wrong edit" };
  try {
    const { commands } = inspectLayout(edited);
    const game = createGame(edited, true);
    let state = game.initial();
    const start = performance.now();
    for (const command of commands) state = game.step(state, [command, null]);
    const tickUs = (1000 * (performance.now() - start)) / commands.length;
    if (!state.won) throw new Error("Fixture route failed");
    return { failure: null, tickUs };
  } catch {
    return { failure: "route" };
  }
}

export function scoreSession(value: unknown): Trial {
  if (!value || typeof value !== "object") throw new Error("Expected a trial");
  const { task, phase, authorMs, interventions, failure, project } = value as Record<string, unknown>;
  if (
    (task !== "rename" && task !== "fork") ||
    (phase !== "cold" && phase !== "warm") ||
    typeof authorMs !== "number" ||
    !Number.isSafeInteger(authorMs) ||
    authorMs < 0 ||
    authorMs > 540000 ||
    typeof interventions !== "number" ||
    !Number.isSafeInteger(interventions) ||
    interventions < 0 ||
    (failure !== undefined && failure !== "timeout" && failure !== "abandoned") ||
    (failure === undefined) === (project === undefined) ||
    (failure === "timeout" && authorMs !== 540000)
  )
    throw new Error("Check task, phase, time, intervention count and exactly one project or failure");
  return { task, phase, authorMs, interventions, ...(failure ? { failure } : evaluate(task, project)) };
}
function stats(values: number[]) {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.length === 1 ? null : values.reduce((s, x) => s + (x - mean) ** 2, 0) / (values.length - 1);
  return { n: values.length, mean, variance };
}
export function compare(rows: Trial[]) {
  return (Object.keys(tasks) as Task[]).flatMap(task =>
    phases.map(phase => {
      const group = rows.filter(t => t.task === task && t.phase === phase);
      const passed = group.filter(t => !t.failure);
      const failures: Record<string, number> = {};
      for (const row of group) if (row.failure) failures[row.failure] = (failures[row.failure] ?? 0) + 1;
      const metric = (key: "frameMs" | "tickUs" | "heapBytes" | "transferBytes") =>
        stats(passed.flatMap(t => (t[key] === undefined ? [] : [t[key]])));
      return {
        task,
        phase,
        attempts: group.length,
        completed: passed.length,
        measurementFailures: group.filter(row => row.measurementFailed).length,
        failures,
        authorMs: stats(group.map(t => t.authorMs)),
        interventions: stats(group.map(t => t.interventions)),
        frameMs: metric("frameMs"),
        tickUs: metric("tickUs"),
        heapBytes: metric("heapBytes"),
        transferBytes: metric("transferBytes"),
      };
    }),
  );
}

export async function deadline<T>(operation: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("No render progress")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
