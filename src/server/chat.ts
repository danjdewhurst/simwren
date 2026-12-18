import { WebSocket } from "ws";

/** Return current server-owned membership. Missing team or position denies that channel. */
export interface ChatPolicy<State> {
  radius: number;
  member(
    state: State,
    slot: number,
  ):
    | {
        team?: string;
        position?: { x: number; y: number };
        silenced?: boolean;
      }
    | undefined;
}

export function createChat<State>(policy: ChatPolicy<State>, players: (WebSocket | null)[]) {
  if (!Number.isFinite(policy.radius) || policy.radius < 0) throw new RangeError("Invalid chat radius");
  const members = new Map<
    number,
    { blocked: Set<number>; muted: Set<number>; text: number; voice: number; since: number }
  >();
  function leave(slot: number) {
    members.delete(slot);
    for (const peer of members.values()) {
      peer.blocked.delete(slot);
      peer.muted.delete(slot);
    }
  }
  function receive(state: State, slot: number, payload: string, revision: number) {
    let message: unknown;
    try {
      message = JSON.parse(payload);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (!("revision" in message) || message.revision !== revision) return;
    const { action, target, enabled, channel, text, voice } = message as Record<string, unknown>;
    const now = performance.now();
    if (action === "join" && !members.has(slot)) {
      members.set(slot, { blocked: new Set(), muted: new Set(), text: 0, voice: 0, since: now });
      return;
    }
    const sender = members.get(slot);
    if (!sender) return;
    if (action === "mute" || action === "block") {
      if (
        typeof target !== "number" ||
        !Number.isInteger(target) ||
        !players[target] ||
        typeof enabled !== "boolean"
      )
        return;
      const set = action === "mute" ? sender.muted : sender.blocked;
      if (enabled) set.add(target);
      else set.delete(target);
      return;
    }
    if (channel !== "room" && channel !== "team" && channel !== "nearby") return;
    if (now - sender.since >= 1000) {
      sender.since = now;
      sender.text = sender.voice = 0;
    }
    if (action === "text") {
      if (++sender.text > 4 || typeof text !== "string" || !text.trim() || text.length > 200) return;
    } else if (action === "voice") {
      // Exactly 320 signed 16-bit little-endian samples at 16 kHz.
      if (
        ++sender.voice > 60 ||
        typeof voice !== "string" ||
        voice.length !== 856 ||
        Buffer.from(voice, "base64").toString("base64") !== voice ||
        !voice.endsWith("==")
      )
        return;
    } else return;
    function member(id: number) {
      try {
        return policy.member(state, id);
      } catch {
        // A failed policy lookup must not admit a sender or recipient.
        return undefined;
      }
    }
    const from = member(slot);
    if (!from || from.silenced) return;
    const packet = Buffer.from(
      JSON.stringify({ slot, channel, action, ...(action === "text" ? { text } : { voice }) }),
    );
    for (const [other, peer] of members) {
      const socket = players[other];
      if (
        other === slot ||
        !socket ||
        socket.readyState !== WebSocket.OPEN ||
        socket.bufferedAmount > 16384 ||
        peer.blocked.has(slot) ||
        sender.blocked.has(other) ||
        (action === "voice" && peer.muted.has(slot))
      )
        continue;
      const to = member(other);
      if (!to) continue;
      if (channel === "team" && (!from.team || from.team !== to.team)) continue;
      if (channel === "nearby") {
        const a = from.position,
          b = to.position;
        if (!a || !b || !(Math.hypot(a.x - b.x, a.y - b.y) <= policy.radius)) continue;
      }
      socket.send(packet);
    }
  }
  return { leave, receive };
}
