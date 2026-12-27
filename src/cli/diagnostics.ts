// Both ends rebuild events from a closed vocabulary. Never forward game output.
const stages = {
  ready: "startup",
  draining: "admission",
  open: "admission",
  joined: "room",
  resumed: "room",
  disconnected: "room",
  closed: "room",
  stopped: "shutdown",
};
export function diagnostic(type: unknown) {
  if (typeof type !== "string" || !Object.hasOwn(stages, type)) return;
  return { stage: stages[type as keyof typeof stages], type };
}

export function gameEvents(stdout: string, limit: number) {
  const events = [];
  for (const line of stdout.split("\n").slice(-limit)) {
    if (line.length > 4096) continue;
    try {
      const event = JSON.parse(line);
      const type = event?.type;
      const safe =
        type === "admission" && typeof event.draining === "boolean"
          ? diagnostic(event.draining ? "draining" : "open")
          : type === "open" || type === "draining"
            ? undefined
            : diagnostic(type);
      if (safe) events.push(safe);
    } catch {
      // Ignore arbitrary text from the game.
    }
  }
  return events;
}

export const logLimit = /^(?:[1-9][0-9]?|100)$/;
