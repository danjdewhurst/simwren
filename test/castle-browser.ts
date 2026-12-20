import assert from "node:assert/strict";
import { once } from "node:events";
import { createCastleHost } from "../examples/castle-crash/serve.ts";
import { launchChrome } from "./chrome.ts";

const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });
const { server, sockets } = createCastleHost();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const player = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  player.on("pageerror", e => {
    errors.push(e.message);
  });
  await player.goto(url);
  await player.getByText("Your turn", { exact: false }).waitFor();
  await player.getByRole("button", { name: "Top view" }).click();
  await player.getByRole("button", { name: "Side view" }).click();
  await player.getByRole("button", { name: "Bomb", exact: true }).click();
  await player.locator("#fire").click();
  await player.getByText("Victory!").waitFor();
  await player.locator("#replay").click();
  await player.getByText("Back to live").click();
  await player.getByText("Rematch").click();
  await player.getByText("Your turn", { exact: false }).waitFor();
  await player.getByRole("button", { name: "Boulder", exact: true }).click();
  await player.locator("#fire").click();
  await player.getByText("Bot’s turn").waitFor();
  await player.locator("#replay").click();
  // A solo replay lasts longer than the bot delay and returns to live play on its own.
  await player.waitForTimeout(2000);
  assert.equal(await player.locator("#replay").textContent(), "Back to live");
  await player.getByText("Defeat").waitFor();
  await player.getByText("Rematch").click();
  await player.getByText("Your turn", { exact: false }).waitFor();
  const [owner, bot] = [...sockets.clients];
  assert(owner && bot);
  const closed = once(bot, "close", { signal: AbortSignal.timeout(5000) });
  owner.terminate();
  await closed;
  assert.equal(sockets.clients.size, 0);
  await player.close();
  const left = await browser.newPage({ viewport: { width: 390, height: 844 } });
  left.on("pageerror", e => {
    errors.push(e.message);
  });
  await left.goto(url);
  await left.getByText("Your turn", { exact: false }).waitFor();
  const right = await browser.newPage();
  right.on("pageerror", e => {
    errors.push(e.message);
  });
  await right.goto(url);
  await right.getByText("Rival’s turn").waitFor();
  assert(await right.locator("#fire").isDisabled());
  await left.locator("#fire").click();
  await right.getByText("Your turn", { exact: false }).waitFor();
  assert(await right.locator("#fire").isEnabled());
  assert(await left.locator("#fire").isDisabled());
  await right.getByRole("button", { name: "Bomb", exact: true }).click();
  await right.locator("#fire").click();
  await right.getByText("Victory!").waitFor();
  await left.getByText("Defeat").waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
