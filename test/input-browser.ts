import assert from "node:assert/strict";
import type { Page } from "playwright-core";

interface TestPad {
  connect(): void;
  disconnect(): void;
  set(button: number, pressed: boolean): void;
}

declare global {
  interface Window {
    simwrenPad?: TestPad;
    simwrenInput?: { log: string[]; release: () => void };
  }
}

/** Replace the Gamepad API with one standard-layout gamepad that the test controls. */
export async function fakeGamepad(page: Page) {
  await page.evaluate(() => {
    if (window.simwrenPad) return;
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
    const pad = {
      id: "Simwren test gamepad",
      index: 0,
      connected: false,
      mapping: "standard",
      timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons,
    };
    let list: (typeof pad | null)[] = [null, null, null, null];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => list });
    // GamepadEvent rejects a plain object, so attach the gamepad to an ordinary event.
    const announce = (type: string) => dispatchEvent(Object.assign(new Event(type), { gamepad: pad }));
    window.simwrenPad = {
      connect() {
        pad.connected = true;
        list = [pad, null, null, null];
        announce("gamepadconnected");
      },
      disconnect() {
        pad.connected = false;
        list = [null, null, null, null];
        announce("gamepaddisconnected");
      },
      set(index, pressed) {
        const button = buttons[index];
        if (!button) throw new RangeError("Unknown gamepad button " + index);
        button.pressed = button.touched = pressed;
        button.value = pressed ? 1 : 0;
        pad.timestamp++;
      },
    };
    window.simwrenPad.connect();
  });
}

/** Let the gamepad poll observe the latest state. */
const frames = (page: Page) =>
  page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function gamepad(page: Page, button: number, pressed: boolean) {
  await page.evaluate(([index, down]) => window.simwrenPad?.set(index, down), [button, pressed] as const);
  await frames(page);
}

export type Device = "keyboard" | "mouse" | "touch" | "gamepad";

/** Press one bound control once with the chosen device. */
export async function activate(
  page: Page,
  device: Device,
  control: { selector: string; key: string; gamepad: number },
) {
  if (device === "keyboard") await page.keyboard.press(control.key);
  else if (device === "mouse") await page.locator(control.selector).click();
  else if (device === "touch") await page.locator(control.selector).tap();
  else {
    await gamepad(page, control.gamepad, true);
    await gamepad(page, control.gamepad, false);
  }
}

/** Check held input, device removal, focus loss and the native behaviour of one bound control. */
export async function checkInput(page: Page) {
  await fakeGamepad(page);
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const log: string[] = [];
    const hold = document.createElement("button");
    hold.id = "input-hold";
    hold.textContent = "Hold";
    hold.style.cssText =
      "position:fixed;right:8px;bottom:8px;width:64px;height:64px;z-index:9;touch-action:none";
    const text = document.createElement("input");
    text.id = "input-text";
    text.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:9";
    const dialog = document.createElement("dialog");
    dialog.id = "input-modal";
    const inner = document.createElement("button");
    inner.textContent = "Inside";
    dialog.append(inner);
    document.body.append(hold, text, dialog);
    const unbind = bindControls([
      {
        button: hold,
        key: "h",
        gamepad: 3,
        run: () => log.push("run"),
        hold: on => log.push(on ? "down" : "up"),
      },
      { button: inner, gamepad: 1, run: () => log.push("inner") },
    ]);
    window.simwrenInput = {
      log,
      release() {
        unbind();
        log.push(hold.getAttribute("aria-keyshortcuts") ?? "unlabelled");
        hold.remove();
        text.remove();
        dialog.remove();
      },
    };
  });
  const hold = page.locator("#input-hold");
  const step = async (label: string, expected: string[], act: () => Promise<unknown>) => {
    await act();
    await frames(page);
    const log = await page.evaluate(() => window.simwrenInput?.log.splice(0) ?? []);
    assert.deepEqual(log, expected, label);
  };
  const pad = (button: number, pressed: boolean) => () => gamepad(page, button, pressed);
  const evaluate = (code: () => unknown) => () => page.evaluate(code);

  // One press from each device runs the action once. A tap's compatibility click adds nothing.
  await step("touch", ["down", "up", "run"], () => hold.tap());
  await step("mouse", ["down", "up", "run"], () => hold.click());
  await step("keyboard press", ["down", "run"], () => page.keyboard.down("h"));
  await step("keyboard repeat", [], () => page.keyboard.down("h"));
  await step("keyboard release", ["up"], () => page.keyboard.up("h"));
  await step("gamepad press", ["down", "run"], pad(3, true));
  await step("gamepad hold", [], () => frames(page));
  await step("gamepad release", ["up"], pad(3, false));
  // Native pointer cancellation still applies: leave the button before release.
  await step("mouse drag away", ["down", "up"], async () => {
    const box = await hold.boundingBox();
    assert(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(10, 10);
    await page.mouse.up();
  });
  // Two devices hold one control until the last one lets go.
  await step("shared hold", ["down", "run", "run"], async () => {
    await page.keyboard.down("h");
    await gamepad(page, 3, true);
  });
  await step("first release", [], () => page.keyboard.up("h"));
  await step("last release", ["up"], pad(3, false));

  // Removing the gamepad ends its hold. Its stale release and reconnection add nothing.
  await step("held before removal", ["down", "run"], pad(3, true));
  await step(
    "removal",
    ["up"],
    evaluate(() => window.simwrenPad?.disconnect()),
  );
  await step("release while removed", [], pad(3, false));
  await step(
    "reconnection",
    [],
    evaluate(() => window.simwrenPad?.connect()),
  );
  await step("press after reconnection", ["down", "run"], pad(3, true));
  await step("release after reconnection", ["up"], pad(3, false));

  // Focus loss ends every hold. A button still down must rise before it counts again.
  const blur = evaluate(() => dispatchEvent(new Event("blur")));
  await step("key before blur", ["down", "run"], () => page.keyboard.down("h"));
  await step("key blur", ["up"], blur);
  await step("key release after blur", [], () => page.keyboard.up("h"));
  await step("gamepad before blur", ["down", "run"], pad(3, true));
  await step("gamepad blur", ["up"], blur);
  await step("gamepad still down", [], () => frames(page));
  await step("gamepad release after blur", [], pad(3, false));
  await step("gamepad press after blur", ["down", "run"], pad(3, true));
  await step("gamepad release after press", ["up"], pad(3, false));

  // Removing a focused frame leaves the document without focus. A player must return first.
  await step("unfocused press", [], async () => {
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      frame.contentDocument?.body.append(frame.contentDocument.createElement("input"));
      frame.contentDocument?.querySelector("input")?.focus();
      frame.remove();
    });
    assert.equal(await page.evaluate(() => document.hasFocus()), false);
    await gamepad(page, 3, true);
  });
  await step(
    "refocus while held",
    [],
    evaluate(() => window.focus()),
  );
  await step("release after refocus", [], pad(3, false));
  await step("press after refocus", ["down", "run"], pad(3, true));
  await step("release after press", ["up"], pad(3, false));

  // A hidden page ends holds and ignores gamepad presses until it shows again.
  const visibility = (hidden: boolean) =>
    evaluate(
      hidden
        ? () => {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        : () => {
            Reflect.deleteProperty(document, "visibilityState");
            document.dispatchEvent(new Event("visibilitychange"));
          },
    );
  await step("held before hide", ["down", "run"], pad(3, true));
  await step("hide", ["up"], visibility(true));
  await step("press while hidden", [], async () => {
    await gamepad(page, 3, false);
    await gamepad(page, 3, true);
  });
  await step("show", [], visibility(false));
  await step("release after show", [], pad(3, false));

  // Text fields and native activation keep their keyboard behaviour.
  await step("text field", [], async () => {
    await page.locator("#input-text").focus();
    await page.keyboard.press("h");
  });
  assert.equal(await page.locator("#input-text").inputValue(), "h");
  await step("Enter", ["run"], async () => {
    await hold.focus();
    await page.keyboard.press("Enter");
  });
  await step("Space", ["run"], () => page.keyboard.press("Space"));

  // A modal dialog accepts only its own controls, from a key or a gamepad.
  await step("modal", ["inner"], async () => {
    await page.evaluate(() => document.querySelector<HTMLDialogElement>("#input-modal")?.showModal());
    await gamepad(page, 3, true);
    await gamepad(page, 1, true);
    await page.keyboard.press("h");
  });
  await step("modal closed while held", [], async () => {
    await page.evaluate(() => document.querySelector<HTMLDialogElement>("#input-modal")?.close());
    await gamepad(page, 1, false);
    await gamepad(page, 3, false);
  });

  // Cleanup ends a hold once and leaves no listeners behind.
  await step("held before cleanup", ["down", "run"], async () => {
    await gamepad(page, 3, true);
    const box = await hold.boundingBox();
    assert(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  });
  await step(
    "cleanup",
    ["up", "unlabelled"],
    evaluate(() => window.simwrenInput?.release()),
  );
  await step("release after cleanup", [], async () => {
    await page.mouse.up();
    await gamepad(page, 3, false);
    await gamepad(page, 3, true);
    await gamepad(page, 3, false);
    await page.keyboard.press("h");
  });
}
