import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

const json = (name: string, project: unknown) => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(project)),
});

/** Open a page in its own browser context, so that it has its own storage. */
async function session({ browser, port, errors }: StudioFixture) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const dialogs: string[] = [];
  page.on("dialog", dialog => {
    const type = dialog.type(),
      message = dialog.message();
    dialogs.push(message ? type + ": " + message : type);
    void dialog.accept();
  });
  await page.goto(`http://127.0.0.1:${port}`);
  await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
  return {
    page,
    dialogs,
    close: () => context.close(),
    status: (text: string) => page.locator("#draft").filter({ hasText: text }).waitFor({ timeout: 10000 }),
    name: () => page.locator("#name").inputValue(),
    click: (id: string) => page.locator("#" + id).click(),
    async rename(name: string) {
      await page.locator("#name").fill(name);
      await page.locator("#name").blur();
    },
    async reload() {
      await page.reload();
      await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    },
    /** The name of the first level in every stored draft. */
    stored: () =>
      page.evaluate(() =>
        Object.values(localStorage)
          .map(raw => JSON.parse(raw).project?.levels[0]?.name)
          .sort(),
      ),
  };
}

/** Undo steps back over a recovery. The stored draft is still the only copy, so nothing may replace it. */
async function recoveryUndo(fixture: StudioFixture) {
  const { page, close, status, name, click, rename, reload, stored } = await session(fixture);
  await rename("Week of work");
  await status("Draft saved");
  await reload();
  await click("recover");
  await click("undo");
  await status("Local draft · Autosave paused");
  assert.equal(await name(), sample.name);
  assert.deepEqual(await stored(), ["Week of work"]);
  await reload();
  await click("recover");
  assert.equal(await name(), "Week of work");

  // A new edit on the original must not replace the draft either. It also clears Redo.
  await click("undo");
  await rename("Elsewhere");
  await status("Edits not stored · Recover or discard the older draft");
  await page.waitForTimeout(200);
  assert.deepEqual(await stored(), ["Week of work"]);
  await reload();
  await click("recover");
  assert.equal(await name(), "Week of work");

  // Redo brings the draft back, and later edits reach it.
  await click("undo");
  await click("redo");
  assert.equal(await name(), "Week of work");
  await rename("Next week");
  await status("Draft saved");
  // Undo saves each older state of the draft, but stops at the recovery.
  await click("undo");
  await status("Draft saved");
  await click("undo");
  await status("Autosave paused");
  assert.equal(await name(), sample.name);
  assert.deepEqual(await stored(), ["Week of work"]);
  await click("redo");
  await click("redo");
  await status("Draft saved");
  assert.deepEqual(await stored(), ["Next week"]);

  // The same holds for a recovery after the hosted project replaced the work.
  await click("reset");
  await page.locator("#notice").filter({ hasText: "Hosted project restored" }).waitFor();
  await click("recover");
  assert.equal(await name(), "Next week");
  await click("undo");
  await status("Autosave paused");
  assert.equal(await name(), sample.name);
  assert.deepEqual(await stored(), ["Next week"]);
  await reload();
  await click("discard");
  await status("Draft discarded");

  // An imported draft stays on offer after a reload.
  await page.locator("#json").setInputFiles(json("other.json", { ...sample, name: "File" }));
  await status("Autosave ready");
  await rename("Work in the file");
  await status("Draft saved");
  await reload();
  await status("Imported project · Local draft");
  await click("recover");
  await click("undo");
  await status("Imported project · Local draft");
  await reload();
  await status("Imported project · Local draft");
  await click("recover");
  assert.equal(await name(), "Work in the file");
  await close();
}

/** Redo passes the state that the draft holds. Later edits must reach storage again. */
async function redoResumes(fixture: StudioFixture) {
  const { page, close, status, name, click, rename, stored } = await session(fixture);
  await page.locator("#json").setInputFiles(json("file.json", { ...sample, name: "File" }));
  await status("Autosave ready");
  await rename("Edit 1");
  await status("Draft saved");
  await click("undo");
  await status("Draft saved");
  await click("undo");
  assert.equal(await name(), sample.name);
  await click("redo");
  assert.equal(await name(), "File");
  await click("redo");
  assert.equal(await name(), "Edit 1");
  await status("Draft saved");
  assert.deepEqual(await stored(), ["Edit 1"]);
  await rename("Edit 2");
  await status("Draft saved");
  assert.deepEqual(await stored(), ["Edit 2"]);
  await close();
}

/** New work while an older draft waits exists only in the tab. */
async function unsavedEdits(fixture: StudioFixture) {
  const { page, dialogs, close, status, name, click, rename, reload, stored } = await session(fixture);
  await rename("Yesterday");
  await status("Draft saved");
  await reload();
  await status("Local draft · Autosave paused");
  assert.deepEqual(dialogs, []);
  await rename("Today");
  await status("Edits not stored · Recover or discard the older draft");
  await reload();
  assert.deepEqual(dialogs, ["beforeunload"]);
  // The browser does not say if the author cancelled the download, so the work can still be lost.
  await rename("Today");
  await downloadFrom(page, "#saveProject");
  await status("Edits not stored · Recover or discard the older draft");
  assert.deepEqual(await stored(), ["Yesterday"]);
  await reload();
  assert.deepEqual(dialogs, ["beforeunload", "beforeunload"]);
  // The draft holds the work again.
  await rename("Today");
  await click("discard");
  await status("Draft saved");
  assert.deepEqual(await stored(), ["Today"]);
  await reload();
  await click("recover");
  assert.equal(await name(), "Today");
  assert.deepEqual(dialogs, ["beforeunload", "beforeunload"]);
  await close();
}

/** Every stored draft stays reachable, also after its source file changes. */
async function otherDrafts(fixture: StudioFixture) {
  const first = await fixture.serve();
  const { page, dialogs, close, status, name, click, rename, reload, stored } = await session({
    ...fixture,
    port: first.port,
  });
  assert(await page.locator("#otherDrafts").isHidden());
  await rename("v1");
  const file = await downloadFrom(page, "#saveProject");
  const saved = JSON.parse(await readFile(await file.path(), "utf8"));
  await rename("v2 unsaved");
  await status("Draft saved");
  // The author replaces the project file with the saved copy and restarts the host.
  await first.close();
  await fixture.serve(saved, first.port);
  await reload();
  assert.equal(await name(), "v1");
  await status("Autosave ready");
  await page.locator("#otherDrafts").filter({ hasText: "Other drafts · 1" }).click();
  const rows = page.locator("#draftList li");
  assert.match(await rows.innerText(), /^v2 unsaved · Not downloaded/);
  await rows.getByRole("button", { name: "Recover" }).click();
  assert.equal(await name(), "v2 unsaved");
  await click("undo");
  assert.equal(await name(), "v1");
  await click("otherDrafts");
  await rows.getByRole("button", { name: "Recover" }).click();
  await rename("v3");
  await status("Draft saved");
  assert.deepEqual(await stored(), ["v3"]);
  await reload();
  await status("Imported project · Local draft");
  await click("recover");
  assert.equal(await name(), "v3");
  await click("undo");
  await click("discard");
  await status("Autosave ready");
  assert.deepEqual(await stored(), []);

  // Old copies fill the storage. The author can remove them without their files.
  await rename("Kept");
  await status("Draft saved");
  const fill = () =>
    page.evaluate(() => {
      const [key = ""] = Object.keys(localStorage);
      const copy = { ...JSON.parse(localStorage[key]), exported: true };
      const other = "simwren.studio." + "0".repeat(64);
      const raw = JSON.stringify({ ...copy, key: other });
      // Spaces after the JSON take room but do not change the draft.
      for (let size = raw.length, step = 4194304; step > 500; ) {
        try {
          localStorage.setItem(other, raw.padEnd(size + step));
          size += step;
        } catch {
          step /= 2;
        }
      }
    });
  await fill();
  await click("copyLevel");
  await status("Browser storage is full · Use Save project or discard other drafts");
  assert.deepEqual(await stored(), ["Kept", "Kept"]);
  await click("otherDrafts");
  assert.match(await rows.innerText(), /^Kept · Download started/);
  dialogs.length = 0;
  // The author can have cancelled the download, so Studio asks also here.
  await rows.getByRole("button", { name: "Discard" }).click();
  await status("Draft saved");
  assert.deepEqual(dialogs, ["confirm: Discard “Kept”? Check first that you have the downloaded file."]);
  assert(await page.locator("#draftList").isHidden());
  assert(await page.locator("#otherDrafts").isHidden());
  assert.deepEqual(await stored(), ["Kept"]);
  await reload();
  await click("recover");
  assert.equal(await page.locator("#levels button").count(), 2);
  // Save project puts the work in a file. The free space must still take the newer draft.
  await fill();
  await click("copyLevel");
  await status("Browser storage is full");
  await downloadFrom(page, "#saveProject");
  await status("Browser storage is full");
  await click("otherDrafts");
  await rows.getByRole("button", { name: "Discard" }).click();
  await status("Download copy saved");
  await reload();
  await status("Download copy · Autosave paused");
  await click("recover");
  assert.equal(await page.locator("#levels button").count(), 3);

  // Studio asks before it removes the only copy.
  dialogs.length = 0;
  await click("reset");
  await click("discard");
  await status("Draft discarded");
  await page.locator("#json").setInputFiles(json("file.json", { ...sample, name: "File" }));
  await status("Autosave ready");
  await rename("Only copy");
  await status("Draft saved");
  await click("reset");
  await status("Autosave ready");
  await click("otherDrafts");
  await rows.getByRole("button", { name: "Discard" }).click();
  await page.locator("#otherDrafts").waitFor({ state: "hidden" });
  assert.deepEqual(dialogs, ["confirm: Discard “Only copy”? You did not download this draft."]);
  assert.deepEqual(await stored(), []);

  // A different version of Studio can write a draft that this one cannot read. It can also be the only copy.
  await page.evaluate(() => localStorage.setItem("simwren.studio." + "0".repeat(64), '{"version":2}'));
  await reload();
  await click("otherDrafts");
  assert.match(await rows.innerText(), /^Unreadable draft · 1 KB/);
  dialogs.length = 0;
  await rows.getByRole("button", { name: "Discard" }).click();
  await page.locator("#otherDrafts").waitFor({ state: "hidden" });
  assert.deepEqual(dialogs, [
    "confirm: Discard “Unreadable draft”? Studio cannot read it, but it can hold your work.",
  ]);
  assert.deepEqual(await stored(), []);

  // Another tab changes and then removes the listed draft. Recover must not open the draft of this project.
  const elsewhere = (name: string) =>
    page.evaluate(name => {
      const other = "simwren.studio." + "0".repeat(64);
      if (!name) return localStorage.removeItem(other);
      const [raw = ""] = Object.values(localStorage);
      const draft = { ...JSON.parse(raw), key: other };
      draft.project.levels[0].name = name;
      localStorage.setItem(other, JSON.stringify(draft));
    }, name);
  await rename("Yesterday");
  await status("Draft saved");
  await elsewhere("Other");
  await reload();
  await rename("Today");
  await click("otherDrafts");
  const stale = page.locator("#notice").filter({ hasText: "Another tab changed or removed that draft" });
  for (const name of ["Newer", ""]) {
    await elsewhere(name);
    await rows.getByRole("button", { name: "Recover" }).click();
    await stale.waitFor();
    if (name) assert.match(await rows.innerText(), /^Newer · /);
    assert.equal(await page.locator("#name").inputValue(), "Today");
  }
  assert(await page.locator("#draftList").isHidden());
  await status("Edits not stored");
  assert.deepEqual(await stored(), ["Yesterday"]);
  await close();
}

export async function drafts(fixture: StudioFixture) {
  const { browser, port, errors } = fixture;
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

  await recoveryUndo(fixture);
  await redoResumes(fixture);
  await unsavedEdits(fixture);
  await otherDrafts(fixture);
}
