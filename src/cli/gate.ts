import { createHash, randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { readRoute, type Route } from "./releases.ts";

const enter = `<!doctype html><meta name="referrer" content="no-referrer"><title>Private game</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;background:#f4f6ef;color:#193c33;font:1rem/1.5 system-ui}
main{max-width:26rem;margin:15vh auto;padding:2rem}
small{font-weight:700;color:#306a59;letter-spacing:.1em}
h1{font-size:1.8rem;line-height:1.2;margin:.6rem 0}
</style>
<main hidden><small>SIMWREN</small><h1>Can’t open this game</h1><span>Ask the host for a current private link.</span></main>
<script>
async function enter(){
  const grant=location.hash.slice(1);
  history.replaceState(null,"","/enter");
  const status=await fetch("/enter",{method:"POST",body:grant}).then(r=>r.status,()=>0);
  if(status===204) return location.replace("/");
  document.querySelector("span").textContent=status===429?"This game is full. Try the link later.":
    status===403||status===404?"Ask the host for a current private link.":"Try opening the link again.";
  document.querySelector("main").hidden=false;
}
addEventListener("hashchange",enter);
enter();
</script></body>`;

type Session = { generation: string; expires: number };
type Game = {
  downloads: Map<ServerResponse, Session>;
  sessions: Map<string, Session>;
  sockets: Map<Duplex, Session>;
};

// Only the local TLS proxy connects here. Forward an allowlist, never the gate cookie or grant.
export function gateway(lookup = readRoute) {
  const games = new Map<string, Game>();
  function sweep(host: string, game: Game, route: Route | undefined) {
    const expired = (s: Session) => s.generation !== route?.generation || s.expires <= Date.now();
    for (const [id, s] of game.sessions) if (expired(s)) game.sessions.delete(id);
    for (const [socket, s] of game.sockets) if (expired(s)) socket.destroy();
    for (const [res, s] of game.downloads) if (expired(s)) res.destroy();
    if (!game.sessions.size && !game.sockets.size && !game.downloads.size) games.delete(host);
  }
  function access(req: IncomingMessage) {
    const { host, origin, cookie } = req.headers;
    if (!host || (origin !== undefined && origin !== "https://" + host)) return;
    const route = lookup(host);
    if (!route) return;
    const game: Game = games.get(host) ?? { sessions: new Map(), sockets: new Map(), downloads: new Map() };
    sweep(host, game, route);
    const id = cookie?.match(/(?:^|; *)__Host-simwren=([0-9a-f]{64})(?:;|$)/)?.[1];
    const session = id && game.sessions.get(id);
    const headers = {
      host,
      "x-simwren-release": route.project + "." + route.hash,
      ...(origin ? { origin } : {}),
    };
    return { route, game, session, headers, id };
  }
  const server = createServer({ headersTimeout: 10000, requestTimeout: 10000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    function end(status: number) {
      res.writeHead(status).end();
    }
    const auth = access(req);
    if (!auth) return end(404);
    const { route, game, session, headers } = auth;
    if (req.url === "/leave" && req.method === "POST" && headers.origin && auth.id && session) {
      session.expires = 0;
      sweep(route.host, game, route);
      return end(204);
    }
    if (req.url === "/enter") {
      if (req.method === "GET") {
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
          })
          .end(enter);
        return;
      }
      if (req.method !== "POST" || !headers.origin || req.headers["content-length"] !== "64") return end(403);
      const digest = createHash("sha256");
      try {
        for await (const chunk of req) digest.update(chunk);
      } catch {
        return end(400);
      }
      if (digest.digest("hex") !== route.grant || lookup(route.host)?.generation !== route.generation)
        return end(403);
      const current = games.get(route.host) ?? game;
      if (session && auth.id && current.sessions.get(auth.id) === session) {
        res.writeHead(204).end();
        return;
      }
      if (current.sessions.size >= 32) return end(429);
      const id = randomBytes(32).toString("hex");
      current.sessions.set(id, {
        generation: route.generation,
        expires: Date.now() + (req.headers["x-simwren-check"] === "1" ? 120000 : 43200000),
      });
      games.set(route.host, current);
      res.setHeader(
        "Set-Cookie",
        "__Host-simwren=" + id + "; Secure; HttpOnly; SameSite=Lax; Max-Age=43200; Path=/",
      );
      return end(204);
    }
    if (
      !session ||
      (req.method !== "GET" && req.method !== "HEAD") ||
      !req.url?.startsWith("/") ||
      req.url === "/play"
    )
      return end(403);
    if (game.downloads.size >= 64) return end(429);
    game.downloads.set(res, session);
    res.setTimeout(120_000, () => res.destroy());
    const upstream = request(
      {
        host: "127.0.0.1",
        port: route.port,
        path: req.url,
        method: req.method,
        headers: { ...headers, "accept-encoding": req.headers["accept-encoding"] ?? "identity" },
        timeout: 30_000,
      },
      response => {
        if (response.headers["x-simwren-release"] !== headers["x-simwren-release"]) {
          response.destroy();
          return end(502);
        }
        res.setHeader("X-Simwren-Release", headers["x-simwren-release"]);
        for (const key of ["content-type", "content-length", "content-encoding", "x-content-type-options"]) {
          const value = response.headers[key];
          if (value) res.setHeader(key, value);
        }
        res.writeHead(response.statusCode ?? 502);
        response.on("error", () => res.destroy()).pipe(res);
      },
    );
    upstream.on("timeout", () => {
      if (!res.writableNeedDrain) upstream.destroy(new Error("Idle game server"));
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : end(502))).end();
    res.once("close", () => {
      game.downloads.delete(res);
      upstream.destroy();
    });
  });
  server.on("upgrade", (req, socket, head) => {
    const auth = access(req);
    const deny = (status: number) =>
      socket.end("HTTP/1.1 " + status + " Denied\r\nConnection: close\r\n\r\n");
    socket.on("error", () => socket.destroy());
    const key = req.headers["sec-websocket-key"];
    if (
      !auth?.session ||
      !auth.headers.origin ||
      req.method !== "GET" ||
      req.url !== "/play" ||
      req.headers.upgrade?.toLowerCase() !== "websocket" ||
      !key ||
      req.headers["sec-websocket-version"] !== "13"
    )
      return deny(403);
    const { game, session, route, headers } = auth;
    if (game.sockets.size >= 32) return deny(429);
    game.sockets.set(socket, session);
    const upstream = request({
      host: "127.0.0.1",
      port: route.port,
      path: "/play",
      headers: {
        ...headers,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": key,
        "sec-websocket-version": "13",
      },
    });
    const timer = setTimeout(() => upstream.destroy(), 5000);
    socket.once("close", () => {
      clearTimeout(timer);
      game.sockets.delete(socket);
      upstream.destroy();
    });
    upstream.on("error", () => socket.destroy());
    upstream.on("response", res => {
      res.destroy();
      deny(502);
    });
    upstream.on("upgrade", (res, peer, rest) => {
      clearTimeout(timer);
      peer.on("error", () => peer.destroy());
      if (socket.destroyed || res.statusCode !== 101 || !res.headers["sec-websocket-accept"]) {
        peer.destroy();
        socket.destroy();
        return;
      }
      socket.once("close", () => peer.destroy());
      peer.once("close", () => socket.destroy());
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
          res.headers["sec-websocket-accept"] +
          "\r\n\r\n",
      );
      if (rest.length) socket.write(rest);
      if (head.length) peer.write(head);
      peer.pipe(socket).pipe(peer);
    });
    upstream.end();
  });
  server.maxConnections = 256;
  const timer = setInterval(() => {
    for (const [host, game] of games) sweep(host, game, lookup(host));
  }, 250).unref();
  server.once("close", () => clearInterval(timer));
  return server;
}
