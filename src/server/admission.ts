import { randomBytes } from "node:crypto";
import { decode } from "./match.ts";
import { isProfileKey } from "./saves.ts";

export type Request =
  | { type: "create"; profile?: string; name?: string }
  | { type: "join"; invite: string; profile?: string; name?: string }
  | { type: "resume"; token: string };

export const nameLength = 20;
export const shorten = (text: string, length: number) => Array.from(text).slice(0, length).join("").trimEnd();

/** Other players see this name, so keep no invisible or direction characters and no tall stack of accents. */
export function cleanName(text: string) {
  const name = text
    .replace(/[^\S\uFEFF]|\u2800/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, "")
    .normalize("NFC")
    .replace(/([\p{Mn}\p{Me}]{3})[\p{Mn}\p{Me}]+/gu, "$1")
    .replace(/ +/g, " ")
    // An accent at the start would join the text before the name.
    .replace(/^[ \p{M}]+/u, "");
  return shorten(name, nameLength);
}

export function admission(message: Record<string, unknown> | undefined): Request | undefined {
  if (!message) return;
  const fields = Object.keys(message).length;
  const profile = isProfileKey(message.profile) ? message.profile : undefined;
  if (message.profile !== undefined && !profile) return;
  const { name } = message;
  if (name !== undefined && (typeof name !== "string" || name.length > 80)) return;
  const extra = (profile === undefined ? 0 : 1) + (name === undefined ? 0 : 1);
  if (message.type === "create" && fields === 1 + extra) return { type: "create", profile, name };
  if (message.type === "join" && fields === 2 + extra && typeof message.invite === "string") {
    return { type: "join", invite: message.invite, profile, name };
  }
  if (message.type === "resume" && fields === 2 && typeof message.token === "string") {
    return { type: "resume", token: message.token };
  }
}

export function invitation(used: { has(code: string): boolean }) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code: string;
  do code = Array.from(randomBytes(12), byte => alphabet[byte & 31]).join("");
  while (used.has(code));
  return code;
}

export function read(data: string): Record<string, unknown> | undefined {
  try {
    const value = decode(data);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Invalid frames never become commands or diagnostics.
  }
}
