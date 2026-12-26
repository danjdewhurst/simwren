import assert from "node:assert/strict";
import type { Page } from "playwright-core";

interface TestPad {
  connect(index?: number): void;
  disconnect(index?: number): void;
  set(button: number, pressed: boolean, index?: number): void;
  /** Move the left stick and the right stick. */
  tilt(x: number, y: number, lookX?: number, lookY?: number): void;
}

declare global {
  interface Window {
    simwrenPad?: TestPad;
    simwrenInput?: { log: string[]; errors: string[]; release: () => void; remove: () => void };
  }
}

/** Replace the Gamepad API with two standard-layout gamepads that the test controls. Connect the first. */
export async function fakeGamepad(page: Page) {
  await page.evaluate(() => {
    if (window.simwrenPad) return;
    const pads = [0, 1].map(index => ({
      id: "Simwren test gamepad " + index,
      index,
      connected: false,
      mapping: "standard",
      timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    }));
    let list: ((typeof pads)[number] | null)[] = [null, null, null, null];
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => list });
    const pad = (index = 0) => {
      const found = pads[index];
      if (!found) throw new RangeError("Unknown gamepad " + index);
      return found;
    };
    // GamepadEvent rejects a plain object, so attach the gamepad to an ordinary event.
    const announce = (type: string, gamepad: object) =>
      dispatchEvent(Object.assign(new Event(type), { gamepad }));
    window.simwrenPad = {
      connect(index) {
        const device = pad(index);
        device.connected = true;
        list = list.with(device.index, device);
        announce("gamepadconnected", device);
      },
      disconnect(index) {
        const device = pad(index);
        device.connected = false;
        list = list.with(device.index, null);
        announce("gamepaddisconnected", device);
      },
      tilt(x, y, lookX = 0, lookY = 0) {
        pad().axes = [x, y, lookX, lookY];
      },
      set(index, pressed, device) {
        const target = pad(device);
        const button = target.buttons[index];
        if (!button) throw new RangeError("Unknown gamepad button " + index);
        button.pressed = button.touched = pressed;
        button.value = pressed ? 1 : 0;
        target.timestamp++;
      },
    };
    window.simwrenPad.connect();
  });
}

/** Let the gamepad poll observe the latest state. */
const frames = (page: Page) =>
  page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

export async function gamepad(page: Page, button: number, pressed: boolean, pad = 0) {
  await page.evaluate(([index, down, device]) => window.simwrenPad?.set(index, down, device), [
    button,
    pressed,
    pad,
  ] as const);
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

/** Check held input, device removal, focus loss and the native behaviour of bound controls. */
export async function checkInput(page: Page) {
  await fakeGamepad(page);
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const log: string[] = [];
    const errors: string[] = [];
    // A failing callback is reported. Keep the expected failure out of the page error check.
    addEventListener("error", event => {
      if (event.error?.message !== "test hold failure") return;
      event.preventDefault();
      errors.push(event.error.message);
    });
    const button = (id: string, label: string, right: number) => {
      const node = document.createElement("button");
      node.id = id;
      node.textContent = label;
      node.style.cssText = `position:fixed;right:${right}px;bottom:8px;width:64px;height:64px;z-index:9;touch-action:none`;
      return node;
    };
    const hold = button("input-hold", "Hold", 8);
    const only = button("input-only", "Only", 80);
    const dup = button("input-dup", "Dup", 152);
    const fail = button("input-fail", "Fail", 224);
    const quit = button("input-quit", "Quit", 296);
    const lock = button("input-lock", "Lock", 368);
    const text = document.createElement("input");
    text.id = "input-text";
    text.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:9";
    const dialog = (id: string, label: string) => {
      const node = document.createElement("dialog");
      node.id = id;
      const inside = document.createElement("button");
      inside.textContent = label;
      node.append(inside);
      return [node, inside] as const;
    };
    const [lower, inner] = dialog("input-modal", "Inside");
    const [upper, top] = dialog("input-top", "Top");
    document.body.append(hold, only, dup, fail, quit, lock, text, lower, upper);
    // Chrome blurs a disabled button, but focus fixup in other browsers can fire no blur.
    addEventListener(
      "blur",
      event => {
        if (event.target === lock && lock.disabled) event.stopImmediatePropagation();
      },
      { capture: true },
    );
    const unbind = bindControls([
      {
        button: hold,
        key: "h",
        gamepad: 3,
        run: () => log.push("run"),
        hold: on => log.push(on ? "down" : "up"),
      },
      { button: only, key: "o", gamepad: 4, hold: on => log.push(on ? "only down" : "only up") },
      {
        // A hold that disables its own focused control moves its keyup to the body.
        button: lock,
        hold: on => {
          log.push(on ? "lock down" : "lock up");
          if (on) lock.disabled = true;
        },
      },
      { button: inner, key: "i", gamepad: 1, run: () => log.push("inner") },
      { button: top, gamepad: 5, run: () => log.push("top") },
    ]);
    // A later binding of the same gamepad button gets a press only when the first control is unavailable.
    const unbindDup = bindControls([{ button: dup, gamepad: 3, run: () => log.push("dup") }]);
    const unbindFail = bindControls([
      {
        button: fail,
        gamepad: 6,
        run: () => log.push("fail"),
        hold() {
          throw new Error("test hold failure");
        },
      },
    ]);
    const unbindQuit = bindControls([
      {
        button: quit,
        gamepad: 7,
        run: () => {
          log.push("quit");
          unbindQuit();
        },
        hold: on => log.push(on ? "quit down" : "quit up"),
      },
    ]);
    window.simwrenInput = {
      log,
      errors,
      release() {
        for (const end of [unbind, unbindDup, unbindFail, unbindQuit]) end();
        log.push(hold.getAttribute("aria-keyshortcuts") ?? "unlabelled");
      },
      remove() {
        for (const node of [hold, only, dup, fail, quit, lock, text, lower, upper]) node.remove();
      },
    };
  });
  const hold = page.locator("#input-hold");
  const only = page.locator("#input-only");
  const step = async (label: string, expected: string[], act: () => Promise<unknown>) => {
    await act();
    await frames(page);
    const log = await page.evaluate(() => window.simwrenInput?.log.splice(0) ?? []);
    assert.deepEqual(log, expected, label);
  };
  const pad =
    (button: number, pressed: boolean, index = 0) =>
    () =>
      gamepad(page, button, pressed, index);
  const evaluate = (code: () => unknown) => () => page.evaluate(code);
  const center = async (locator: typeof hold) => {
    const box = await locator.boundingBox();
    assert(box);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  // One press from each device runs the action once. A tap's compatibility click adds nothing.
  await step("touch", ["down", "up", "run"], () => hold.tap());
  await step("mouse", ["down", "up", "run"], () => hold.click());
  await step("keyboard press", ["down", "run"], () => page.keyboard.down("h"));
  await step("keyboard repeat", [], () => page.keyboard.down("h"));
  await step("keyboard release", ["up"], () => page.keyboard.up("h"));
  // Each gamepad press reaches only the first binding of that button.
  await step("gamepad press", ["down", "run"], pad(3, true));
  await step("gamepad hold", [], () => frames(page));
  await step("gamepad release", ["up"], pad(3, false));
  await step("second binding", ["dup"], async () => {
    await hold.evaluate((node: HTMLButtonElement) => {
      node.disabled = true;
    });
    await gamepad(page, 3, true);
    await gamepad(page, 3, false);
    await hold.evaluate((node: HTMLButtonElement) => {
      node.disabled = false;
    });
  });
  // Native pointer cancellation still applies: leave the button before release.
  await step("mouse drag away", ["down", "up"], async () => {
    const { x, y } = await center(hold);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(10, 10);
    await page.mouse.up();
  });
  // A touch that the browser cancels ends the hold without an action.
  const touch = await page.context().newCDPSession(page);
  await step("touch start", ["down"], async () =>
    touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [await center(hold)] }),
  );
  await step("touch cancel", ["up"], () =>
    touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }),
  );
  // DevTools touch emulation turns the mouse into a finger. Its long press sends a trusted contextmenu.
  await page.evaluate(() => {
    addEventListener("contextmenu", event => {
      if (!event.isTrusted) return;
      const type = (event as PointerEvent).pointerType;
      window.simwrenInput?.log.push(`${type} menu ${event.defaultPrevented ? "stopped" : "open"}`);
    });
  });
  const emulate = (enabled: boolean) =>
    touch.send("Emulation.setEmitTouchEventsForMouse", { enabled, configuration: "mobile" });
  // Chromium does not answer these mouse commands, so wait for the page to log the result.
  const finger = async (type: "mousePressed" | "mouseReleased", result: string) => {
    const point = { ...(await center(hold)), button: "left", clickCount: 1 } as const;
    touch.send("Input.dispatchMouseEvent", { type, ...point }).catch(() => {});
    await page.waitForFunction(
      text => window.simwrenInput?.log.some(entry => entry.startsWith(text)),
      result,
    );
  };
  await emulate(true);
  await step("long touch", ["down", "touch menu stopped"], () => finger("mousePressed", "touch menu"));
  await step("long touch release", ["up"], () => finger("mouseReleased", "up"));
  await emulate(false);
  await touch.detach();
  // The document cannot see a button inside a closed shadow root, but its menu must stop too.
  await step("long touch in a closed shadow root", ["shadow down", "stopped", "shadow up"], () =>
    page.evaluate(async () => {
      const entry = "simwren/ui";
      const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
      const host = document.body.appendChild(document.createElement("div"));
      const button = host.attachShadow({ mode: "closed" }).appendChild(document.createElement("button"));
      button.textContent = "Shadow";
      const log = window.simwrenInput?.log;
      const unbind = bindControls([{ button, hold: on => log?.push(on ? "shadow down" : "shadow up") }]);
      const init = { pointerId: 9, pointerType: "touch", bubbles: true, cancelable: true, composed: true };
      button.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1 }));
      const menu = new PointerEvent("contextmenu", init);
      button.dispatchEvent(menu);
      log?.push(menu.defaultPrevented ? "stopped" : "open");
      button.dispatchEvent(new PointerEvent("pointerup", init));
      unbind();
      host.remove();
    }),
  );
  // A right-click still ends a mouse hold and still opens its menu.
  await step("mouse right-click", ["down", "up", "mouse menu open"], async () => {
    const { x, y } = await center(hold);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
    await page.mouse.up();
  });
  // A control disabled during a pointer hold still ends the hold and runs nothing.
  await step("pointer before disable", ["down"], async () => {
    const { x, y } = await center(hold);
    await page.mouse.move(x, y);
    await page.mouse.down();
  });
  await step("release while disabled", ["up"], async () => {
    await hold.evaluate((node: HTMLButtonElement) => {
      node.disabled = true;
    });
    await page.mouse.up();
    await hold.evaluate((node: HTMLButtonElement) => {
      node.disabled = false;
    });
  });
  // Two devices hold one control until the last one lets go.
  await step("shared hold", ["down", "run", "run"], async () => {
    await page.keyboard.down("h");
    await gamepad(page, 3, true);
  });
  await step("first release", [], () => page.keyboard.up("h"));
  await step("last release", ["up"], pad(3, false));
  // macOS sends no keyup for a held key after Command, so Command ends key holds.
  await step("key before Command", ["down", "run"], () => page.keyboard.down("h"));
  await step("Command", ["up"], () => page.keyboard.down("Meta"));
  await step("keys up after Command", [], async () => {
    await page.keyboard.up("Meta");
    await page.keyboard.up("h");
  });

  // Removing a gamepad ends its holds. Its stale release and reconnection add nothing.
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
  // Two gamepads press separately. Removal of one leaves the hold of the other.
  await step(
    "second gamepad",
    [],
    evaluate(() => window.simwrenPad?.connect(1)),
  );
  await step("first pad press", ["down", "run"], pad(3, true));
  await step("second pad press", ["run"], pad(3, true, 1));
  await step(
    "first pad removal",
    [],
    evaluate(() => window.simwrenPad?.disconnect(0)),
  );
  await step("first pad release while removed", [], pad(3, false));
  await step("second pad release", ["up"], pad(3, false, 1));
  await step(
    "gamepads restored",
    [],
    evaluate(() => {
      window.simwrenPad?.disconnect(1);
      window.simwrenPad?.connect(0);
    }),
  );

  // A failing callback cannot stop the poll or later presses in the same frame.
  await step("throw in hold", ["down", "run", "fail"], async () => {
    await page.evaluate(() => {
      window.simwrenPad?.set(3, true);
      window.simwrenPad?.set(6, true);
    });
    await frames(page);
  });
  await step("release after throw", ["up"], async () => {
    await page.evaluate(() => {
      window.simwrenPad?.set(3, false);
      window.simwrenPad?.set(6, false);
    });
    await frames(page);
  });
  await step("press after throw", ["down", "run"], pad(3, true));
  await step("release after press", ["up"], pad(3, false));
  assert.deepEqual(await page.evaluate(() => window.simwrenInput?.errors), [
    "test hold failure",
    "test hold failure",
  ]);
  // A callback that unbinds its own controls stops them at once.
  await step("unbind inside run", ["quit down", "quit", "quit up"], pad(7, true));
  await step("press after unbind", [], async () => {
    await gamepad(page, 7, false);
    await gamepad(page, 7, true);
    await gamepad(page, 7, false);
    await page.locator("#input-quit").click();
  });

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
  // A private room leaves its match on pagehide, so check it only without the lobby.
  if (!(await page.locator("#options").count())) {
    await step("gamepad before pagehide", ["down", "run"], pad(3, true));
    await step(
      "pagehide",
      ["up"],
      evaluate(() => dispatchEvent(new Event("pagehide"))),
    );
    await step("gamepad release after pagehide", [], pad(3, false));
  }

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

  // A focused hold-only control holds while Enter or Space is down. Native activation adds nothing.
  await step("Enter hold", ["only down"], async () => {
    await only.focus();
    await page.keyboard.down("Enter");
  });
  await step("Enter release", ["only up"], () => page.keyboard.up("Enter"));
  await step("Space hold", ["only down"], () => page.keyboard.down("Space"));
  await step("Space release", ["only up"], () => page.keyboard.up("Space"));
  // A modifier pressed during the hold does not keep it. With a modifier, Enter and Space do nothing.
  await step("Enter before Control", ["only down"], () => page.keyboard.down("Enter"));
  await step("Control during hold", [], () => page.keyboard.down("Control"));
  await step("Enter release with Control", ["only up"], () => page.keyboard.up("Enter"));
  await step("Control+Enter and Alt+Space", [], async () => {
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.keyboard.up("Control");
    await page.keyboard.press("Alt+Enter");
    await page.keyboard.press("Alt+Space");
  });
  const lock = page.locator("#input-lock");
  await step("hold disables its control", ["lock down"], async () => {
    await lock.focus();
    await page.keyboard.down("Enter");
  });
  await step("release after disable", ["lock up"], () => page.keyboard.up("Enter"));
  await lock.evaluate((node: HTMLButtonElement) => {
    node.disabled = false;
  });
  await only.focus();
  await step("Enter before blur", ["only down"], () => page.keyboard.down("Enter"));
  await step("blur ends Enter", ["only up"], () => page.locator("#input-text").focus());
  await step("Enter after blur", [], () => page.keyboard.up("Enter"));
  // A click without a pointer, as from assistive technology, toggles the hold.
  const assist = () => only.evaluate((node: HTMLButtonElement) => node.click());
  await step("assistive click", ["only down"], assist);
  await step("second assistive click", ["only up"], assist);
  await step("mouse on hold-only", ["only down", "only up"], () => only.click());
  await step("shortcut on hold-only", ["only down", "only up"], () => page.keyboard.press("o"));
  await step("gamepad on hold-only", ["only down", "only up"], async () => {
    await gamepad(page, 4, true);
    await gamepad(page, 4, false);
  });
  // A toggled hold ends at the next press or gamepad poll after its control becomes unavailable.
  await step("assistive hold before disable", ["only down"], assist);
  await step("key press after disable", ["only up"], async () => {
    await only.evaluate((node: HTMLButtonElement) => {
      node.disabled = true;
    });
    await page.keyboard.press("Shift");
  });
  await step("assistive hold before hide", ["only down"], async () => {
    await only.evaluate((node: HTMLButtonElement) => {
      node.disabled = false;
    });
    await assist();
  });
  await step("poll after hide", ["only up"], () =>
    only.evaluate((node: HTMLButtonElement) => {
      node.style.visibility = "hidden";
    }),
  );
  await only.evaluate((node: HTMLButtonElement) => {
    node.style.visibility = "";
  });

  // Only the top modal dialog accepts its own controls, from a key or a gamepad.
  const show = (id: string) =>
    page.evaluate(selector => document.querySelector<HTMLDialogElement>(selector)?.showModal(), id);
  const close = (id: string) =>
    page.evaluate(selector => document.querySelector<HTMLDialogElement>(selector)?.close(), id);
  await step("modal", ["inner", "inner"], async () => {
    await show("#input-modal");
    await gamepad(page, 3, true);
    await gamepad(page, 1, true);
    await page.keyboard.press("h");
    await page.keyboard.press("i");
  });
  await step("stacked modal", ["top"], async () => {
    await gamepad(page, 1, false);
    await show("#input-top");
    await gamepad(page, 1, true);
    await page.keyboard.press("i");
    await gamepad(page, 5, true);
  });
  await step("top modal closed", ["inner"], async () => {
    await gamepad(page, 5, false);
    await close("#input-top");
    await gamepad(page, 1, false);
    await gamepad(page, 1, true);
  });
  await step("modal closed while held", [], async () => {
    await close("#input-modal");
    await gamepad(page, 1, false);
    await gamepad(page, 3, false);
  });
  // With focus outside every modal, one open modal still accepts its own controls. Two block all.
  const unfocus = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await step("modal without focus", ["inner", "inner"], async () => {
    await show("#input-modal");
    await unfocus();
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    await gamepad(page, 3, true);
    await gamepad(page, 3, false);
    await gamepad(page, 1, true);
    await gamepad(page, 1, false);
    await page.keyboard.press("h");
    await page.keyboard.press("i");
  });
  await step("stacked modals without focus", [], async () => {
    await show("#input-top");
    await unfocus();
    await gamepad(page, 1, true);
    await gamepad(page, 1, false);
    await gamepad(page, 5, true);
    await gamepad(page, 5, false);
    await page.keyboard.press("i");
  });
  await step("modals closed", [], async () => {
    await close("#input-top");
    await close("#input-modal");
  });

  // Cleanup ends a hold once. The controls stay in the page but no longer respond.
  await step("held before cleanup", ["down", "run"], async () => {
    await gamepad(page, 3, true);
    const { x, y } = await center(hold);
    await page.mouse.move(x, y);
    await page.mouse.down();
  });
  await step(
    "cleanup",
    ["up", "unlabelled"],
    evaluate(() => window.simwrenInput?.release()),
  );
  await step("input after cleanup", [], async () => {
    await page.mouse.up();
    await gamepad(page, 3, false);
    await gamepad(page, 3, true);
    await gamepad(page, 3, false);
    await page.keyboard.press("h");
    await hold.click();
    await only.focus();
    await page.keyboard.press("Enter");
    await assist();
    await gamepad(page, 4, true);
    await gamepad(page, 4, false);
  });
  await page.evaluate(() => window.simwrenInput?.remove());
}

/** Check bindMovement with real keys, touch, focus and dialogs. The stick is simulated. */
export async function checkMovement(page: Page) {
  await fakeGamepad(page);
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindMovement }: typeof import("../src/client/ui.ts") = await import(entry);
    const root = document.createElement("div");
    root.id = "move";
    root.style.cssText = "position:fixed;left:8px;top:8px;z-index:9;touch-action:none";
    const button = (id: string) => {
      const node = document.createElement("button");
      node.id = "move-" + id;
      node.textContent = id;
      node.style.cssText = "width:64px;height:64px";
      root.append(node);
      return node;
    };
    const [up, down, left, right] = [button("up"), button("down"), button("left"), button("right")];
    const text = document.createElement("input");
    const dialog = document.createElement("dialog");
    dialog.append(document.createElement("button"));
    root.append(text, dialog);
    document.body.append(root);
    const movement = bindMovement({ up, down, left, right });
    Object.assign(window, { simwrenMove: movement });
  });
  const read = () =>
    page.evaluate(() => {
      const { simwrenMove } = window as unknown as { simwrenMove: { read(): { x: number; y: number } } };
      const { x, y } = simwrenMove.read();
      return [x, y];
    });
  const tilt = (x: number, y: number) =>
    page.evaluate(([x, y]) => window.simwrenPad?.tilt(x, y), [x, y] as const);
  await page.keyboard.press("w");
  assert.deepEqual(await read(), [0, -1], "Tap");
  assert.deepEqual(await read(), [0, 0], "Consumed tap");
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  assert.deepEqual(await read(), [1, 0], "Shift and an arrow");
  await page.locator("#move-left").tap();
  assert.deepEqual(await read(), [-1, 0], "Touch tap");
  await page.keyboard.down("d");
  assert.deepEqual(await read(), [1, 0], "Held key");
  await page.locator("#move dialog").evaluate((node: HTMLDialogElement) => node.showModal());
  await page.keyboard.up("d");
  assert.deepEqual(await read(), [0, 0], "Release in a dialog");
  await page.keyboard.press("d");
  await tilt(0, 1);
  assert.deepEqual(await read(), [0, 0], "Key and stick in a dialog");
  await page.locator("#move dialog").evaluate((node: HTMLDialogElement) => node.close());
  assert.deepEqual(await read(), [0, 0], "Stick still pushed after a dialog");
  await tilt(0, 0);
  await read();
  await tilt(0.3, 0.4);
  assert.deepEqual(await read(), [0.3, 0.4], "Stick");
  await tilt(0, 0);
  await page.locator("#move input").focus();
  await page.keyboard.press("d");
  assert.deepEqual(await read(), [0, 0], "Text field");
  assert.equal(await page.locator("#move input").inputValue(), "d");
  await page.locator("#move input").blur();
  // A desktop layout can hide the touch buttons. The keys must still work.
  await page.locator("#move").evaluate((node: HTMLElement) => {
    node.style.display = "none";
  });
  await page.keyboard.press("s");
  assert.deepEqual(await read(), [0, 1], "Buttons hidden by CSS");
  // The controls stay in the page after unbind but no longer respond.
  await page.locator("#move").evaluate((node: HTMLElement) => {
    node.style.display = "";
  });
  await page.evaluate(() => (window as unknown as { simwrenMove: { unbind(): void } }).simwrenMove.unbind());
  await page.keyboard.press("s");
  assert.deepEqual(await read(), [0, 0], "Key after unbind");
  await page.locator("#move-left").tap();
  assert.deepEqual(await read(), [0, 0], "Tap after unbind");
  await tilt(0, 1);
  assert.deepEqual(await read(), [0, 0], "Stick after unbind");
  await tilt(0, 0);
  await page.locator("#move").evaluate(node => node.remove());
}

type Look = {
  simwrenLook: { log: string[]; update(): void; held(): boolean; unbind(): void; remove(): void };
};

/** Add a canvas with bindLook beside a held button. Each callback adds its name and sign to the log. */
async function addLook(page: Page) {
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls, bindLook }: typeof import("../src/client/ui.ts") = await import(entry);
    const root = document.body.appendChild(document.createElement("div"));
    root.id = "look";
    root.style.cssText = "position:absolute;left:0;top:0;width:300px;height:3000px;z-index:9;background:#fff";
    root.innerHTML = `<canvas style="display:block;width:300px;height:300px;touch-action:none;user-select:none"></canvas>
      <button style="width:80px;height:80px;touch-action:none">Go</button><p>Text to select</p><input><dialog><button>Close</button></dialog>`;
    const canvas = root.querySelector("canvas");
    const button = root.querySelector("button");
    if (!canvas || !button) throw new Error("No look controls");
    let held = false;
    const unbind = bindControls([
      {
        button,
        hold(on) {
          held = on;
        },
      },
    ]);
    const log: string[] = [];
    const add = (name: string, n: number) => n && log.push(name + (n < 0 ? "-" : "+"));
    const look = bindLook(canvas, {
      look(dx, dy) {
        add("x", dx);
        add("y", dy);
      },
      zoom: steps => add("z", steps),
    });
    const simwrenLook = {
      log,
      update: () => look.update(0.05),
      held: () => held,
      unbind() {
        look.unbind();
        unbind();
      },
      remove() {
        simwrenLook.unbind();
        root.remove();
        scrollTo(0, 0);
      },
    };
    Object.assign(window, { simwrenLook });
  });
}

/** Run one frame of the look helper and take the callbacks since the last call. */
async function looked(page: Page) {
  // The browser holds back pointer moves until the next frame.
  await frames(page);
  return page.evaluate(() => {
    const { log, update } = (window as unknown as Look).simwrenLook;
    update();
    return [...new Set(log.splice(0))].join(" ");
  });
}

/** Check bindLook with emulated fingers, a mouse, real keys and dialogs. The stick is simulated. */
export async function checkLook(page: Page) {
  await fakeGamepad(page);
  await addLook(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...points: [number, number, number][]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })) });
  const view = () => page.evaluate(() => [scrollX, scrollY, visualViewport?.scale]);
  const still = await view();
  // One thumb holds the button while the other looks.
  await touch("touchStart", [1, 40, 340]);
  await touch("touchStart", [1, 40, 340], [2, 200, 200]);
  await touch("touchMove", [1, 40, 340], [2, 240, 100]);
  assert.equal(await looked(page), "x- y-", "Look with the second thumb");
  assert(await page.evaluate(() => (window as unknown as Look).simwrenLook.held()), "First thumb");
  // A touchEnd names the fingers that lift.
  await touch("touchEnd", [2, 240, 100]);
  assert(await page.evaluate(() => (window as unknown as Look).simwrenLook.held()), "Hold after the look");
  await touch("touchEnd");
  // A pinch zooms. A finger that stays down turns again.
  await touch("touchStart", [1, 100, 150]);
  await touch("touchStart", [1, 100, 150], [2, 200, 150]);
  await touch("touchMove", [1, 60, 150], [2, 240, 150]);
  assert.equal(await looked(page), "z-", "Spread");
  await touch("touchMove", [1, 130, 150], [2, 170, 150]);
  assert.equal(await looked(page), "z+", "Pinch");
  await touch("touchEnd", [2, 170, 150]);
  assert.equal(await looked(page), "", "Lift");
  await touch("touchMove", [1, 100, 150]);
  assert.equal(await looked(page), "x+", "Remaining finger");
  // A dialog opens under a finger. The finger must not turn the camera after it closes.
  const dialog = page.locator("#look dialog");
  await page.keyboard.down("q");
  await dialog.evaluate((node: HTMLDialogElement) => node.showModal());
  await touch("touchMove", [1, 70, 150]);
  await looked(page);
  await dialog.evaluate((node: HTMLDialogElement) => node.close());
  await touch("touchMove", [1, 40, 150]);
  assert.equal(await looked(page), "", "Finger and key held through a dialog");
  await touch("touchEnd");
  await page.keyboard.up("q");
  assert.deepEqual(await view(), still, "Touches on the canvas must not scroll or zoom the page");

  await page.keyboard.press("q");
  assert.equal(await looked(page), "x+", "Key tap");
  await page.keyboard.down("Shift");
  await page.keyboard.down("e");
  assert.equal(await looked(page), "x-", "Held key with Shift");
  await page.keyboard.up("e");
  await page.keyboard.up("Shift");
  await page.locator("#look input").focus();
  await page.keyboard.press("e");
  assert.equal(await looked(page), "", "Text field");
  await page.locator("#look input").blur();
  await page.evaluate(() => window.simwrenPad?.tilt(1, 1, 0.6, -0.6));
  assert.equal(await looked(page), "x- y-", "Right stick");
  await page.evaluate(() => window.simwrenPad?.tilt(1, 1));
  assert.equal(await looked(page), "", "Left stick");
  await page.evaluate(() => window.simwrenPad?.tilt(0, 0));

  await page.mouse.move(150, 150);
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(() => (window as unknown as Look).simwrenLook.log.length);
  assert.equal(await looked(page), "z+", "Wheel");
  await page.mouse.down();
  await page.mouse.move(100, 150);
  assert.equal(await looked(page), "x+", "Mouse drag");
  // A drag that leaves the canvas continues and selects no text.
  await page.mouse.move(80, 430);
  assert.equal(await looked(page), "x+ y+", "Drag outside the canvas");
  assert.equal(await page.evaluate(() => String(getSelection())), "");
  await page.mouse.down({ button: "middle" });
  await page.mouse.up();
  await page.mouse.move(150, 150);
  assert.equal(await looked(page), "", "Primary button up, middle button down");
  await page.mouse.up({ button: "middle" });
  assert.deepEqual(await view(), still, "The wheel on the canvas must not scroll the page");
  await page.mouse.down();
  await page.keyboard.down("q");
  await looked(page);
  // The canvas stays in the page after unbind but no longer responds.
  await page.evaluate(() => (window as unknown as Look).simwrenLook.unbind());
  await page.mouse.move(100, 100);
  assert.equal(await looked(page), "", "Drag and held key after unbind");
  await page.mouse.up();
  await page.keyboard.up("q");
  await page.keyboard.press("e");
  await page.mouse.wheel(0, 300);
  await page.evaluate(() => window.simwrenPad?.tilt(0, 0, 1, 1));
  assert.equal(await looked(page), "", "Key, wheel and stick after unbind");
  await page.evaluate(() => {
    window.simwrenPad?.tilt(0, 0);
    (window as unknown as Look).simwrenLook.remove();
  });
  await cdp.detach();
}

/** A control with codes works while CSS hides it, but not in a closed dialog or an unusable shadow host. */
export async function checkHiddenCodes(page: Page) {
  await fakeGamepad(page);
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const root = document.body.appendChild(document.createElement("div"));
    root.innerHTML = "<dialog></dialog><div hidden></div><div inert></div><div style='display:none'></div>";
    const log: string[] = [];
    const unbinds = [...root.children].map(parent => {
      const name = parent.getAttributeNames()[0] ?? "dialog";
      const home = parent.localName === "dialog" ? parent : parent.attachShadow({ mode: "open" });
      const button = home.appendChild(document.createElement("button"));
      return bindControls([{ button, codes: ["KeyJ"], gamepad: 6, run: () => log.push(name) }]);
    });
    const remove = () => {
      for (const unbind of unbinds) unbind();
      root.remove();
    };
    Object.assign(window, { simwrenHidden: { log, remove } });
  });
  await gamepad(page, 6, true);
  await gamepad(page, 6, false);
  await page.keyboard.press("j");
  const log = await page.evaluate(() => {
    const { simwrenHidden } = window as unknown as { simwrenHidden: { log: string[]; remove(): void } };
    simwrenHidden.remove();
    return simwrenHidden.log;
  });
  assert.deepEqual(log, ["style", "style"], "Only the control that CSS hides may take the press");
}

/** Space must reach the game from the canvas, but still activate a focused native control. */
export async function checkCodes(page: Page) {
  await page.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const root = document.body.appendChild(document.createElement("div"));
    root.id = "codes";
    root.innerHTML = `<button id="codes-jump" style="display:none">Jump</button>
      <canvas tabindex="0" width="20" height="20"></canvas><button id="codes-menu">Menu</button>
      <details><summary>More</summary>Text</details><div role="button" tabindex="0">Custom</div>
      <input type="checkbox"><div style="height:3000px"></div>`;
    const log: string[] = [];
    const button = root.querySelector<HTMLButtonElement>("#codes-jump");
    if (!button) throw new Error("No jump button");
    root.querySelector("#codes-menu")?.addEventListener("click", () => log.push("menu"));
    const unbind = bindControls([
      { button, codes: ["Space", "ShiftLeft"], hold: on => log.push(on ? "down" : "up") },
    ]);
    Object.assign(window, { simwrenCodes: { log, unbind } });
  });
  type Codes = { simwrenCodes: { log: string[]; unbind(): void } };
  const take = () => page.evaluate(() => (window as unknown as Codes).simwrenCodes.log.splice(0));
  const root = page.locator("#codes");
  await root.locator("canvas").focus();
  const top = await page.evaluate(() => scrollY);
  await page.keyboard.press("Space");
  assert.deepEqual(await take(), ["down", "up"], "Space on the canvas");
  await page.keyboard.press("Shift");
  assert.deepEqual(await take(), ["down", "up"], "Shift on the canvas");
  await frames(page);
  assert.equal(await page.evaluate(() => scrollY), top, "Space must not scroll the page");
  await root.locator("#codes-menu").focus();
  await page.keyboard.press("Space");
  assert.deepEqual(await take(), ["menu"], "Space on a focused button");
  await page.keyboard.press("Shift");
  assert.deepEqual(await take(), ["down", "up"], "Shift on a focused button");
  await root.locator("summary").focus();
  await page.keyboard.press("Space");
  assert.equal(await root.locator("details").getAttribute("open"), "", "Space on a summary");
  await root.locator("[type=checkbox]").focus();
  await page.keyboard.press("Space");
  assert(await root.locator("[type=checkbox]").isChecked(), "Space on a checkbox");
  await root.locator("[role=button]").focus();
  await page.keyboard.press("Space");
  // A custom element can put its role on the host and the focus inside an open shadow root.
  await root.evaluate(node => {
    const host = node.appendChild(document.createElement("div"));
    host.setAttribute("role", "menuitemcheckbox");
    const inner = host.attachShadow({ mode: "open" }).appendChild(document.createElement("span"));
    inner.tabIndex = 0;
    inner.focus();
  });
  await page.keyboard.press("Space");
  assert.deepEqual(await take(), [], "Space on native and custom controls");
  await page.evaluate(() => {
    (window as unknown as Codes).simwrenCodes.unbind();
    document.querySelector("#codes")?.remove();
    scrollTo(0, 0);
  });
}

/** The lobby takes focus while a key is down. The release must still end the hold. */
export async function checkLobbyHold(a: Page, b: Page) {
  await a.evaluate(async () => {
    const entry = "simwren/ui";
    const { bindControls }: typeof import("../src/client/ui.ts") = await import(entry);
    const button = document.createElement("button");
    button.id = "lobby-hold";
    document.body.append(button);
    const log: boolean[] = [];
    const unbind = bindControls([
      { button, key: "h", codes: ["KeyH"], gamepad: 5, hold: held => log.push(held) },
    ]);
    // A game can also listen for keys itself, as Lantern Yard does.
    const keys: string[] = [];
    const listen = (event: KeyboardEvent) => keys.push(event.type);
    for (const type of ["keydown", "keyup"] as const) window.addEventListener(type, listen);
    Object.assign(window, {
      simwrenHold: {
        log,
        keys,
        remove() {
          unbind();
          for (const type of ["keydown", "keyup"] as const) window.removeEventListener(type, listen);
          button.remove();
        },
      },
    });
  });
  const held = () =>
    a.evaluate(() => ({
      log: (window as unknown as { simwrenHold: { log: boolean[] } }).simwrenHold.log.splice(0),
      held: document.querySelector("#lobby-hold")?.hasAttribute("data-held"),
    }));
  const options = a.getByRole("button", { name: "Room options" });
  // The player opens the dialog with the mouse, then lets go of the key.
  await a.keyboard.down("h");
  assert.deepEqual(await held(), { log: [true], held: true });
  await options.click();
  await a.getByRole("button", { name: "Back to game" }).waitFor();
  await a.keyboard.up("h");
  assert.deepEqual(await held(), { log: [false], held: false }, "Room options");
  const keys = () =>
    a.evaluate(() => (window as unknown as { simwrenHold: { keys: string[] } }).simwrenHold.keys.splice(0));
  assert.deepEqual(await keys(), ["keydown", "keyup"], "Game listener in Room options");
  // The dialog still keeps new presses away from the game.
  await a.keyboard.press("h");
  assert.deepEqual(await held(), { log: [], held: false }, "Press in Room options");
  assert(!(await keys()).includes("keydown"));
  await a.getByRole("button", { name: "Back to game" }).click();
  // A gamepad hold must end while the dialog is open. The button must rise before it counts again.
  await fakeGamepad(a);
  await gamepad(a, 5, true);
  assert.deepEqual(await held(), { log: [true], held: true });
  await options.click();
  await a.getByRole("button", { name: "Back to game" }).waitFor();
  await frames(a);
  assert.deepEqual(await held(), { log: [false], held: false }, "Gamepad hold in Room options");
  await a.getByRole("button", { name: "Back to game" }).click();
  await frames(a);
  assert.deepEqual(await held(), { log: [], held: false }, "Gamepad button still down");
  await gamepad(a, 5, false);
  await gamepad(a, 5, true);
  await gamepad(a, 5, false);
  assert.deepEqual(await held(), { log: [true, false], held: false }, "Next gamepad press");
  // The other player leaves, so the dialog opens on its own.
  await a.keyboard.down("h");
  assert.deepEqual(await held(), { log: [true], held: true });
  await addLook(a);
  await a.mouse.move(150, 150);
  await a.mouse.down();
  await a.mouse.move(140, 150);
  await a.keyboard.down("e");
  assert.equal(await looked(a), "x+ x-", "Drag and key before the pause");
  await b.goto("about:blank");
  await a.getByText("Match paused").waitFor();
  await a.keyboard.up("h");
  assert.deepEqual(await held(), { log: [false], held: false }, "Match paused");
  await a.mouse.move(100, 150);
  assert.equal(await looked(a), "", "Look behind the pause dialog");
  await b.goBack();
  for (const page of [a, b]) await page.getByRole("button", { name: "Room options" }).waitFor();
  await a.mouse.move(60, 150);
  assert.equal(await looked(a), "", "Drag and key held through the pause");
  await a.mouse.up();
  await a.keyboard.up("e");
  await a.evaluate(() => (window as unknown as Look).simwrenLook.remove());
  await a.keyboard.press("h");
  assert.deepEqual(await held(), { log: [true, false], held: false }, "Press after the pause");
  await a.evaluate(() => (window as unknown as { simwrenHold: { remove: () => void } }).simwrenHold.remove());
}

/** With the open modal in a shadow root, such as Room options, gamepad presses must send no move. */
export async function checkShadowModal(page: Page, buttons: readonly number[]) {
  await fakeGamepad(page);
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    const sent: string[] = [];
    Object.assign(window, { simwrenSent: sent });
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && data.includes('"take"')) sent.push(data);
      return send.call(this, data);
    };
  });
  for (const button of buttons) {
    await gamepad(page, button, true);
    await gamepad(page, button, false);
  }
  const sent = await page.evaluate(() => (window as unknown as { simwrenSent: string[] }).simwrenSent);
  assert.deepEqual(sent, [], "A modal in a shadow root must block gamepad moves");
}
