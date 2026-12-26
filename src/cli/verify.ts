import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeQR } from "qr";
import { containerId, verificationHost } from "../../deploy/docker.ts";
import type { Command } from "./cli.ts";
import { printQr } from "./network.ts";

function invitation(url: string, code: string) {
  // A QR scanner or link preview should only ever see the game's root URL.
  const link = url
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const local = url.startsWith("http:");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Simwren · Private playtest</title>
<style>
*{box-sizing:border-box}body{margin:0;display:grid;place-items:center;min-height:100svh;padding:20px;background:#e7f0ec;color:#132f30;font:16px/1.45 system-ui,sans-serif}
main{background:white;max-width:28rem;width:100%;padding:clamp(18px,5vw,36px);border-radius:24px;text-align:center;box-shadow:0 12px 44px #142d2820}
h1{font-size:1.55rem;margin:.4em 0}small{color:#116252;font-weight:700;letter-spacing:.12em}svg{display:block;margin:auto;width:min(100%,16rem);height:auto}
a{color:#116252;overflow-wrap:anywhere}strong{display:block;background:#e6f6ee;font:bold clamp(1rem,5.2vw,1.5rem) monospace;padding:16px 4px;border-radius:12px;letter-spacing:.04em}
p:last-child{margin-bottom:0}
</style><main><small>SIMWREN · PRIVATE PLAYTEST</small>
<h1>${local ? "Open two tabs on this host" : "Open the game on both devices"}</h1>
${local ? "<p>This local rehearsal cannot connect a phone.</p>" : ""}
${encodeQR(url, "svg", { border: 4 })}
<a href="${link}" target="_blank" rel="noreferrer">${link}</a>
<p>Choose <b>Join room</b> on each screen.<br>Enter this private code on both.</p>
<strong>${code}</strong>
<p>Each player must make a move and score. Reload each tab in turn after both players join. Keep the room open until the check ends.</p>
</main></html>`;
}

export const verifyCommand: Command = {
  name: "verify",
  argument: "CONTAINER",
  help: "verify CONTAINER [--timeout SECONDS] [--invite-file PATH] [--json]\n    Check a deployed two-player game. Both players join, move, score and reload. Default 600 seconds. Use a new private HTML file for the QR code and separate invite.",
  options: ["timeout", "invite-file"],
  async run({ argument, options }) {
    const timeout = options.get("timeout") ?? "600";
    if (!containerId.test(argument) || !/^[1-9]\d{0,3}$/.test(timeout) || Number(timeout) > 1800)
      return {
        ok: false,
        code: "usage",
        reason: "Invalid verification settings.",
        nextStep: "Use the full container ID from deploy and a timeout of 1 to 1800 seconds.",
      };
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let temporary: string | undefined;
    async function show(url: string, invite: string) {
      const code = invite.match(/.{4}/g)?.join(" ") ?? invite;
      let file = options.get("invite-file");
      if (!file && process.stderr.isTTY) {
        printQr(url);
        console.error(
          url + (url.startsWith("http:") ? " (local rehearsal only, use two tabs on this host)" : ""),
        );
        console.error("Private room code: " + code);
        return;
      }
      if (!file) {
        temporary = await mkdtemp(join(tmpdir(), "simwren-verify-"));
        file = join(temporary, "invite.html");
      }
      await writeFile(file, invitation(url, code), { flag: "wx", mode: 0o600 });
      console.error(
        "Private invitation" + (temporary ? " (until this check ends)" : "") + ": " + JSON.stringify(file),
      );
    }
    try {
      // The WebSocket library makes every other command start slower.
      const { verifyPlayers } = await import("../../deploy/verify.ts");
      return await verifyPlayers(
        signal => verificationHost(argument, signal),
        Number(timeout) * 1000,
        controller.signal,
        show,
        message => console.error(message),
      );
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      if (temporary) await rm(temporary, { recursive: true, force: true });
    }
  },
};
