# Two-game trial fixture

Historical prototype for [the private routing experiment](two-games.md). Use only on an approved, isolated, disposable host with synthetic data. The fixture trusts local files, keeps sessions in memory and lacks production request and resource limits. The probe changes routes, forces a reload and revokes access. Use a dedicated Caddy process. Never point it at a shared service.

Use a fresh private directory named `trial428` under the remote user's home. Place the Caddyfile there and use absolute certificate paths. For each distinct NAME in the runbook, run the following inside the directory after creating a private `gate` subdirectory. Keep the private keys on the VM.

<!-- guide: privileged -->
```sh
umask 077
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -subj "/CN=$NAME.games.test" -addext "subjectAltName=DNS:$NAME.games.test" \
  -keyout "$NAME.key" -out "$NAME.crt"
openssl rand -hex 32 > "gate/$NAME.token"
openssl x509 -in "$NAME.crt" -pubkey -noout | openssl pkey -pubin -outform DER |
  openssl dgst -sha256 -binary | base64 >> pins
```

Save the first listing as `gate/gate.cjs`. After the game containers and DNS are ready, start the fixture and proxy.

<!-- guide: privileged -->
```sh
docker run -d --rm --name gate428 --network host -u "$(id -u):$(id -g)" \
  -v "$PWD/gate:/trial:ro" trial428 node /trial/gate.cjs
XDG_CONFIG_HOME=$PWD/conf XDG_DATA_HOME=$PWD/data caddy start --config Caddyfile
```

## Access service

<!-- guide: fragment -->
```text
const http = require("http"),
  net = require("net"),
  fs = require("fs"),
  crypto = require("crypto");
const read = f => (fs.existsSync("/trial/" + f) ? fs.readFileSync("/trial/" + f, "utf8").trim() : "");
const sessions = new Map(),
  live = new Map();
function route(r) {
  const h = r.headers.host?.split(".")[0];
  if (!["a", "b"].includes(h) || r.headers.host !== h + ".games.test:18443") return {};
  const port = h === "a" ? 18101 : Number(read("route"));
  const id = r.headers.cookie?.match(/(?:^|; )__Host-test=([a-f0-9]{64})/)?.[1];
  delete r.headers.cookie;
  return { h, port, id, ok: port && read(h + ".token") && sessions.get(id) === h };
}
const server = http.createServer((r, s) => {
  const { h, port, id, ok } = route(r);
  if (!port) return s.writeHead(404).end();
  if (r.url === "/enter" && r.method === "GET")
    return s
      .writeHead(200, { "Content-Type": "text/html" })
      .end(
        '<script>const token=location.hash.slice(1);history.replaceState(null,"","/enter");fetch("/enter",{method:"POST",body:token}).then(r=>{if(r.ok)location.replace("/")})</script>',
      );
  if (r.url === "/enter" && r.method === "POST" && r.headers.origin === "https://" + r.headers.host) {
    let body = "";
    r.on("data", d => (body += d));
    r.on("end", () => {
      if (!body || body !== read(h + ".token")) return s.writeHead(403).end();
      const key = crypto.randomBytes(32).toString("hex");
      sessions.set(key, h);
      s.writeHead(204, {
        "Set-Cookie": "__Host-test=" + key + "; Path=/; HttpOnly; Secure; SameSite=Strict",
      }).end();
    });
    return;
  }
  if (!ok) return s.writeHead(403).end();
  const q = http.request({ host: "127.0.0.1", port, path: r.url, headers: r.headers }, p => {
    s.writeHead(p.statusCode, p.headers);
    p.pipe(s);
  });
  q.on("error", () => s.writeHead(502).end());
  r.pipe(q);
});
server.on("upgrade", (r, s, head) => {
  const { h, ok, port } = route(r);
  if (!ok || r.url != "/play") return s.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  const t = net.connect(port, "127.0.0.1");
  live.set(s, h);
  for (const [a, b] of [
    [s, t],
    [t, s],
  ]) {
    a.on("error", () => a.destroy());
    a.on("close", () => {
      live.delete(s);
      b.destroy();
    });
  }
  t.write(
    "GET /play HTTP/1.1\r\n" +
      Object.entries(r.headers)
        .map(([k, v]) => k + ": " + v)
        .join("\r\n") +
      "\r\n\r\n",
  );
  t.write(head);
  t.pipe(s);
  s.pipe(t);
});
setInterval(() => {
  for (const [s, h] of live) if (!read(h + ".token")) s.destroy();
}, 100);
server.listen(18200, "127.0.0.1");
```

## Browser probe

Copy only the public `pins` file to a private scratch directory under the local checkout. Save the second listing there as `run.mjs`. Use a fresh SSH alias named `trial-host` for the approved VM and the SSH forward from the runbook. Set CHROMIUM to the executable path. Run `node run.mjs` there. Compare the printed observations to the runbook. The probe does not assert the results. The listings retain the experimental logic with formatting, local path, SSH alias, working directory check and error reporting changes. Delete the scratch directory and stop `gate428` during cleanup.

<!-- guide: fragment -->
```text
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const ssh = c => execFileSync("ssh", ["trial-host", "cd trial428 || exit 1; " + c], { encoding: "utf8" }).trim();
const pins = fs.readFileSync("pins", "utf8").trim().split("\n").join(",");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  chromiumSandbox: true,
  args: [
    "--host-resolver-rules=MAP *.games.test " + ssh("dig +short @127.0.0.1 -p 18253 a.games.test") + "",
    "--ignore-certificate-errors-spki-list=" + pins,
  ],
});
console.log(browser.version());
const A = "https://a.games.test:18443",
  B = A.replace("a.", "b.");
const delay = ms => new Promise(r => setTimeout(r, ms));
async function page(origin) {
  const p = await browser.newPage();
  p.setDefaultTimeout(4500);
  await p.addInitScript(() => {
    window.stats = { opens: 0, closes: 0, pongs: 0, max: 0 };
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        this.addEventListener("open", () => stats.opens++);
        this.addEventListener("close", () => stats.closes++);
        this.addEventListener("message", e => {
          let f = JSON.parse(e.data);
          if (f.type === "pong") {
            let now = performance.now();
            stats.max = Math.max(stats.max, now - (stats.last || now));
            stats.last = now;
            stats.pongs++;
          }
        });
        setInterval(() => {
          if (this.readyState === 1) this.send('{"type":"ping"}');
        }, 250);
      }
    };
  });
  const key = ssh("cat gate/" + origin[8] + ".token");
  await p.goto(origin + "/enter#" + key);
  await p.waitForURL(origin + "/");
  return p;
}
async function denied(p) {
  for (let path of ["/", "/bot.js"]) console.log(path, (await p.goto(A + path)).status());
  console.log(
    "ws",
    await p.evaluate(
      () =>
        new Promise(resolve => {
          let w = new WebSocket("wss://a.games.test:18443/play");
          w.onerror = () => resolve("denied");
          w.onopen = () => resolve("allowed");
        }),
    ),
  );
}
try {
  ssh("rm -f gate/route; if test -f gate/off; then mv gate/off gate/a.token; fi");
  await denied(await browser.newPage());
  const a = await page(A),
    guest = await page(A);
  await a.getByText("Create room", { exact: true }).click();
  const code = await a.getByLabel("Invite code", { exact: true }).inputValue();
  await guest.locator("#invite").fill(code);
  await guest.locator("#join").click();
  await guest.locator("#options").waitFor();
  await delay(500);
  await guest.reload();
  await guest.locator("#options").waitFor();
  const report = async name => {
    await delay(1200);
    console.log(name, await Promise.all([a, guest].map(p => p.evaluate(() => stats))));
  };
  await report("base");
  for (let port of [18102, 18103, 0]) {
    ssh("echo " + port + " >gate/next && mv gate/next gate/route");
    if (port) {
      let b = await page(B);
      await b.getByText("Create room", { exact: true }).waitFor();
      console.log(await b.title());
      await b.close();
    } else console.log("removed", (await (await browser.newPage()).goto(B + "/")).status());
    await report(port);
  }
  ssh("caddy reload --force --config Caddyfile --address 127.0.0.1:18201");
  await report("reload");
  await report("recovered");
  ssh("mv gate/a.token gate/off");
  await report("revoked");
  console.log(
    "revoked link",
    await guest.evaluate(
      async token => (await fetch("/enter", { method: "POST", body: token })).status,
      ssh("cat gate/off"),
    ),
  );
  await denied(guest);
} catch {
  console.error("Trial incomplete");
  process.exitCode = 1;
} finally {
  await browser.close();
}
```

The recorded Chromium run returned the expected HTTP statuses. A browser that substitutes its own error page for an empty response can interrupt the probe or change the origin of the next socket attempt. Treat the socket check after navigation as evidence only that the connection failed. Check revocation separately using the live sockets and retries from the original game pages before navigation.
