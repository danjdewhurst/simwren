import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

export async function drafts({ browser, port, errors }: StudioFixture) {
  const context = await browser.newContext();
  // A failed viewport must not leave active draft controls on a partial editor.
  const failed = await context.newPage();
  await failed.route("**/editor.js", route =>
    route.fulfill({
      contentType: "application/javascript",
      body: 'export function importGLTF() {} export function editorViewport() { throw new Error("Viewport unavailable"); }',
    }),
  );
  await failed.goto(`http://127.0.0.1:${port}`);
  await failed.locator("#notice").filter({ hasText: "Viewport unavailable" }).waitFor();
  for (const id of ["recover", "discard", "reset"])
    assert(await failed.locator("#" + id).evaluate(node => node.onclick === null), id);
  await failed.close();

  const editor = await context.newPage();
  editor.on("pageerror", error => errors.push(error.message));
  await editor.goto(`http://127.0.0.1:${port}`);
  await editor.locator("#notice").filter({ hasText: "Ready" }).waitFor();
  const other = await editor.context().newPage();
  await other.goto(editor.url());
  await other.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();
  const status = (text: string) =>
    editor.locator("#draft").filter({ hasText: text }).waitFor({ timeout: 10000 });
  const rename = async (page: Page, name: string) => {
    await page.locator("#name").fill(name);
    await page.locator("#name").blur();
  };
  const snapshot = () => editor.evaluate(() => JSON.stringify(localStorage));
  // A delayed save from the previous session must not win after reset.
  const key = await editor.evaluate(async () => {
    const project = await (await fetch("/project.json")).json();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(project)));
    return (
      "simwren.studio." + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
    );
  });
  await other.evaluate(
    key =>
      new Promise<void>(ready => {
        void navigator.locks.request(
          key,
          () =>
            new Promise<void>(release => {
              window.addEventListener("release", () => release(), { once: true });
              ready();
            }),
        );
      }),
    key,
  );
  await rename(editor, "Stale edit");
  await status("Saving draft");
  await editor.locator("#reset").click();
  await editor.locator("#notice").filter({ hasText: "Hosted project restored" }).waitFor();
  await rename(editor, "New edit");
  await other.evaluate(() => {
    window.dispatchEvent(new Event("release"));
  });
  await status("Draft saved");
  await editor.reload();
  await status("Autosave paused");
  await editor.locator("#recover").click();
  assert.equal(await editor.locator("#name").inputValue(), "New edit");
  await editor.evaluate(() => localStorage.clear());
  await editor.reload();
  await status("Autosave ready");
  await other.reload();
  await other.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();

  // Undo returns to work that the draft already holds. Later edits must reach storage again.
  const stored = () =>
    editor.evaluate(() => {
      const draft = JSON.parse(localStorage.getItem(localStorage.key(0) ?? "") ?? "{}");
      return draft.project?.levels[0]?.name;
    });
  for (const leave of ["open", "reset"]) {
    await rename(editor, "Before " + leave);
    await status("Draft saved");
    if (leave === "open")
      await editor.locator("#json").setInputFiles({
        name: "other.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ ...sample, name: "Other file" })),
      });
    else await editor.locator("#reset").click();
    await editor.waitForFunction(
      name => (document.querySelector("#name") as HTMLInputElement).value === name,
      leave === "open" ? "Other file" : sample.name,
    );
    await editor.locator("#undo").click();
    await status("Autosave paused");
    // Redo leaves that work again, so an edit there must not replace the stored draft.
    await editor.locator("#redo").click();
    await rename(editor, "Elsewhere");
    if (leave === "reset") {
      await editor.waitForTimeout(200);
      assert.equal(await stored(), "Before reset");
    }
    await editor.locator("#undo").click();
    await editor.locator("#undo").click();
    await status("Autosave paused");
    await rename(editor, "After " + leave);
    await status("Draft saved");
    await editor.reload();
    await status("Autosave paused");
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "After " + leave);
  }
  await editor.evaluate(() => localStorage.clear());
  await editor.reload();
  await status("Autosave ready");
  await other.reload();
  await other.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();

  await editor.locator("#copyLevel").click();
  await rename(editor, "First draft");
  await status("Draft saved");
  await other.locator("#draft").filter({ hasText: "another tab" }).waitFor();
  const original = await snapshot();
  await rename(other, "Conflict");
  assert.equal((await exportLevel(other)).level.name, "Conflict");
  assert.equal(await snapshot(), original);
  await other.close();
  await editor.reload();
  await status("Autosave paused");
  assert.equal(await editor.locator("#name").inputValue(), sample.name);
  await editor.locator("#recover").click();
  assert.equal(await editor.locator("#name").inputValue(), "First draft");
  assert.equal(await editor.locator("#levels button").count(), 2);

  // Reject writes both before the lock runs and at atomic replacement.
  for (const fault of ["interrupt", "quota"]) {
    await editor.evaluate(fault => {
      if (fault === "interrupt")
        Object.defineProperty(navigator.locks, "request", {
          configurable: true,
          value: () => Promise.reject(new Error("Interrupted")),
        });
      else
        Storage.prototype.setItem = () => {
          throw new DOMException("Full", "QuotaExceededError");
        };
    }, fault);
    await rename(editor, fault);
    await status("Autosave failed");
    assert.equal(await snapshot(), original);
    const download = await downloadFrom(editor, "#saveProject");
    assert.equal(JSON.parse(await readFile(await download.path(), "utf8")).levels[1].name, fault);
    await editor.reload();
    await status("Autosave paused");
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "First draft");
  }
  await rename(editor, "Manual export");
  const download = await downloadFrom(editor, "#saveProject");
  const buffer = await readFile(await download.path());
  await status("Download copy saved");
  await editor.locator("#json").setInputFiles({ name: "project.json", mimeType: "application/json", buffer });
  await status("Autosave ready");
  await downloadFrom(editor, "#saveProject");
  await status("Download copy saved");
  await editor.locator("#levels button").last().click();
  await status("Download copy saved");
  await editor.reload();
  await status("Imported project · Download copy");
  await editor.locator("#recover").click();
  assert.equal(await editor.locator("#name").inputValue(), "Manual export");
  await rename(editor, "Imported edit");
  await status("Draft saved");
  assert.equal(await editor.evaluate(() => localStorage.length), 2);
  await editor.reload();
  await status("Imported project");
  await editor.locator("#recover").click();
  assert.equal(await editor.locator("#name").inputValue(), "Imported edit");
  await editor.reload();
  await status("Imported project");
  await editor.locator("#discard").click();
  await status("Download copy · Autosave paused");
  assert.equal(await editor.evaluate(() => localStorage.length), 1);
  await editor.evaluate(() => localStorage.setItem(String(localStorage.key(0)), "{"));
  await editor.reload();
  await status("Unreadable draft");
  assert(await editor.locator("#recover").isHidden());
  assert.equal((await exportLevel(editor)).level.name, sample.name);
  await editor.locator("#discard").click();
  await status("Draft discarded");
  assert.equal(await editor.evaluate(() => localStorage.length), 0);
  // Simulate a replacement before its storage event reaches this tab.
  await rename(editor, "Local change");
  await status("Draft saved");
  await editor.reload();
  await status("Autosave paused");
  await editor.evaluate(() => localStorage.setItem(String(localStorage.key(0)), "new revision"));
  await editor.locator("#discard").click();
  await status("another tab");
  assert.equal(
    await editor.evaluate(() => localStorage.getItem(String(localStorage.key(0)))),
    "new revision",
  );
  await editor.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Denied", "SecurityError");
      },
    }),
  );
  await editor.reload();
  await status("Autosave failed");
  await rename(editor, "No storage");
  assert.equal((await exportLevel(editor)).level.name, "No storage");
  await context.close();
}
