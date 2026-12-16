import type { Snapshot } from "../game.ts";

export interface MatchDisplay {
  scores: readonly number[];
  /** A zero-based slot, a shared win, a draw, or no result yet. */
  winner?: number | "all" | "draw" | null;
  turn?: number | null;
  /** Override the automatic message, for example during solo practice. */
  message?: string;
}

function setText(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

/** Own the contents of root and status. Render only data from the local player's view. */
export function scoreboard(root: HTMLElement, status: HTMLElement, names?: readonly string[]) {
  const doc = root.ownerDocument;
  const players: { row: HTMLElement; label: HTMLElement; score: HTMLElement }[] = [];
  status.setAttribute("role", "status");
  return (
    { slot, connected }: Pick<Snapshot<unknown>, "slot" | "connected">,
    { scores, winner = null, turn = null, message }: MatchDisplay,
  ) => {
    const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < connected.length;
    if (scores.length !== connected.length || (names && names.length !== connected.length)) {
      throw new RangeError("Supply one score and one player name per slot, or omit names.");
    }
    if (!valid(slot) || (turn !== null && !valid(turn)) || (typeof winner === "number" && !valid(winner))) {
      throw new RangeError("Use a zero-based player slot for the local player, turn and winner.");
    }
    if (players.length !== connected.length) {
      players.length = 0;
      for (let i = 0; i < connected.length; i++) {
        const row = doc.createElement("div");
        const label = doc.createElement("span");
        const score = doc.createElement("strong");
        row.className = "player";
        row.dataset.slot = String(i);
        row.append(label, " ", score);
        players.push({ row, label, score });
      }
      root.replaceChildren(...players.map(player => player.row));
    }
    const name = (i: number) => names?.[i] ?? `Player ${i + 1}`;
    players.forEach(({ label, score }, i) => {
      setText(label, name(i) + (i === slot ? " (you)" : ""));
      setText(score, String(scores[i]));
    });
    function summary() {
      if (!connected.every(Boolean)) return "Waiting for players.";
      if (winner === "all") return "Everyone won!";
      if (winner === "draw") return "Draw.";
      if (winner !== null) return winner === slot ? "You won!" : name(winner) + " won.";
      if (turn === null) return "Playing";
      return turn === slot ? "Your turn" : name(turn) + "’s turn";
    }
    setText(status, message ?? summary());
  };
}

export interface Control {
  button: HTMLButtonElement;
  /** An optional KeyboardEvent.key shortcut, such as "1" or "ArrowLeft". */
  key?: string;
  run: () => void;
}

const boundButtons = new WeakSet<HTMLButtonElement>();

/** Share native button activation across mouse, touch, keyboard and assistive input. */
export function bindControls(actions: readonly Control[]) {
  const shortcuts = new Map<string, HTMLButtonElement>();
  const buttons = new Set<HTMLButtonElement>();
  const doc = actions[0]?.button.ownerDocument;
  for (const { button, key } of actions) {
    if (button.ownerDocument !== doc || buttons.has(button)) {
      throw new Error("Use distinct buttons from one document.");
    }
    if (boundButtons.has(button)) throw new Error("Unbind this button before binding it again.");
    buttons.add(button);
    if (key === undefined) continue;
    if (!key || /\s/.test(key) || shortcuts.has(key) || ["Enter", "Space", "Tab"].includes(key)) {
      throw new Error("Use unique shortcuts and leave Enter, Space and Tab to the browser.");
    }
    shortcuts.set(key, button);
  }
  const controller = new AbortController();
  for (const button of buttons) boundButtons.add(button);
  controller.signal.addEventListener("abort", () => {
    for (const button of buttons) boundButtons.delete(button);
  });
  for (const [key, button] of shortcuts) {
    const original = button.getAttribute("aria-keyshortcuts");
    button.setAttribute("aria-keyshortcuts", key);
    controller.signal.addEventListener("abort", () => {
      if (original === null) button.removeAttribute("aria-keyshortcuts");
      else button.setAttribute("aria-keyshortcuts", original);
    });
  }
  const options = { signal: controller.signal };
  // A node can keep its original prototype after another document adopts it.
  const isElement = (node: EventTarget | undefined): node is Element =>
    !!node && "nodeType" in node && node.nodeType === 1;
  const enabled = (button: HTMLButtonElement) =>
    !button.matches(":disabled") && !button.closest("[hidden], [inert]");
  for (const { button, run } of actions) {
    button.addEventListener(
      "click",
      event => {
        event.preventDefault();
        if (enabled(button)) run();
      },
      options,
    );
  }
  doc?.addEventListener(
    "keydown",
    event => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.shiftKey && event.key.length !== 1)
      )
        return;
      const view = doc.defaultView;
      if (!view) return;
      const path = event.composedPath();
      const target = path[0];
      if (
        isElement(target) &&
        (("isContentEditable" in target && target.isContentEditable) ||
          target.closest("input, textarea, select"))
      )
        return;
      const button = shortcuts.get(event.key);
      if (!button?.isConnected || button.ownerDocument !== doc || !enabled(button)) return;
      // Native modal dialogs make outside controls inert without an inert attribute.
      const supportsModal = view.CSS.supports("selector(dialog:modal)");
      const modal = supportsModal ? "dialog:modal" : "dialog[open]";
      const dialog = path.find(node => isElement(node) && node.matches(modal));
      if (!dialog && supportsModal && doc.querySelector(modal)) return;
      if (dialog && dialog !== button.closest(modal)) return;
      const visible = button.checkVisibility
        ? button.checkVisibility({ visibilityProperty: true })
        : button.getClientRects().length > 0 && view.getComputedStyle(button).visibility === "visible";
      if (!visible) return;
      event.preventDefault();
      if (!event.repeat) button.click();
    },
    options,
  );
  return () => controller.abort();
}

type Box = { x: number; y: number; width: number; height: number };

/** Draw in canvas coordinates. Each operation preserves the caller's styles and current path. */
export function canvas2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This game needs a 2D canvas.");
  const paint = (color: string, draw: (context: CanvasRenderingContext2D) => void) => {
    ctx.save();
    try {
      ctx.fillStyle = color;
      draw(ctx);
    } finally {
      ctx.restore();
    }
  };
  function rect(x: number, y: number, width: number, height: number, color: string) {
    paint(color, c => c.fillRect(x, y, width, height));
  }
  return {
    ctx,
    clear() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    rect,
    circle(x: number, y: number, radius: number, color: string) {
      const path = new Path2D();
      path.arc(x, y, radius, 0, 2 * Math.PI);
      paint(color, c => c.fill(path));
    },
    text(value: string, x: number, y: number, font: string, color: string) {
      paint(color, c => {
        c.font = font;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(value, x, y);
      });
    },
    grid(columns: number, rows: number, draw: (cell: Box & { column: number; row: number }) => void) {
      if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new RangeError("Use positive integer grid dimensions.");
      }
      const width = canvas.width / columns;
      const height = canvas.height / rows;
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          draw({ column, row, x: column * width, y: row * height, width, height });
        }
      }
    },
    bar(box: Box, fraction: number, color: string, track: string) {
      if (!Number.isFinite(fraction)) throw new RangeError("Use a finite progress fraction.");
      const { x, y, width, height } = box;
      rect(x, y, width, height, track);
      rect(x, y, width * Math.min(1, Math.max(0, fraction)), height, color);
    },
    sprite(image: CanvasImageSource, box: Box, source?: Box) {
      const { x, y, width, height } = box;
      if (source) ctx.drawImage(image, source.x, source.y, source.width, source.height, x, y, width, height);
      else ctx.drawImage(image, x, y, width, height);
    },
  };
}
