import { bindControls } from "../../src/client/ui/controls.ts";
import { questPanel, type Choice, type Panels, type PlayerState, variables, visible } from "./panels.ts";

const style = document.createElement("style");
style.textContent = `
.playerUI.live:has(details[open]) ~ .poses{display:none!important}
.playerUI{container-type:inline-size;font:1rem/1.45 system-ui;color:#173d35;overflow:auto;overscroll-behavior:contain}
.playerUI.live{position:absolute;top:12px;left:12px;max-height:calc(100% - 100px);width:min(480px,calc(100% - 24px))}
.playerUI summary{box-sizing:border-box;width:fit-content;padding:10px 14px;min-height:44px;cursor:pointer;border-radius:12px;background:#123f38;color:white;font-weight:600;margin-bottom:6px}
.playerUI.live{font-size:max(1rem,16px)}.playerUI.live button{font-size:inherit}
.playerUI .cards{display:grid;gap:8px;grid-template-columns:repeat(2,minmax(0,1fr))}
.playerUI article{background:#fffef9;border-radius:14px;padding:14px;overflow-wrap:anywhere;align-self:start}
.playerUI article[data-kind=Quest],.playerUI article[data-kind=Dialogue],.playerUI article[data-kind=Menu]{grid-column:1/-1}
.playerUI article[data-kind=HUD]{background:#123f38;color:white}
.playerUI article[data-kind=Inventory]{background:#fff1c7}
.playerUI h4{margin:0 0 5px;font:700 .8rem system-ui;letter-spacing:.08em;text-transform:uppercase}
.playerUI .choices{display:flex;gap:8px;flex-wrap:wrap}
.playerUI button{flex:1 1 9rem;cursor:pointer;font:600 1rem system-ui;color:white;background:#086b53;border-radius:9px;border:0;white-space:normal;overflow-wrap:anywhere;min-width:0;min-height:44px;width:auto;height:auto;padding:8px;margin-top:10px;touch-action:manipulation}
.playerUI button:disabled{opacity:.65;cursor:default}
.playerUI button:hover:not(:disabled){background:#064937}
.playerUI button:focus-visible{outline:3px solid #ef9136;outline-offset:2px}
.result{position:absolute;z-index:1;top:42%;left:50%;transform:translate(-50%,-50%);box-sizing:border-box;width:max-content;max-width:calc(100% - 24px);padding:18px 24px;border-radius:18px;text-align:center;font:700 20px/1.3 system-ui;color:#173d35;background:#fffef9;box-shadow:0 6px 28px #102d2c59}
.result button{display:block;box-sizing:border-box;width:100%;min-width:170px;height:auto;min-height:48px;margin-top:12px;padding:8px 20px;border:0;border-radius:11px;font:600 17px system-ui;color:white;background:#086b53;cursor:pointer;touch-action:manipulation}
.result button:hover:not(:disabled){background:#064937}
.result button:focus-visible{outline:3px solid #ef9136;outline-offset:2px}
.playerUI [data-kind=Menu] button{flex-basis:100%}
@container (max-width:399px){.playerUI .cards{grid-template-columns:minmax(0,1fr)}.playerUI button{flex-basis:100%}}
`;
document.head.append(style);

function preventRepeat(event: KeyboardEvent) {
  if (event.repeat && event.key === "Enter") event.preventDefault();
}

/** Focus can arrive while Enter or Space is down. Only a new press may activate the button. */
function ignoreHeldKey(button: HTMLButtonElement) {
  let space = false;
  button.addEventListener("keydown", event => {
    if (event.key === " " && !event.repeat) space = true;
    if (event.repeat && (event.key === " " || event.key === "Enter")) event.preventDefault();
  });
  button.addEventListener("keyup", event => {
    // The browser clicks when Space goes up.
    if (event.key === " " && !space) event.preventDefault();
    space = false;
  });
}

/** Show the final result over the canvas while the match is finished. Call without a state to remove the card. */
export function resultCard(
  canvas: HTMLCanvasElement,
  send: (command?: "again") => void,
): (state?: { won: boolean; custom?: { lost: boolean } }) => void {
  let shown: { remove(): void; button: HTMLButtonElement; focused: boolean } | undefined;
  return state => {
    if (!state?.won && !state?.custom?.lost) {
      if (!shown) return;
      shown.remove();
      shown = undefined;
      // The other player can start the new match first. Do not reset it again.
      send();
      return;
    }
    if (!shown) {
      const text = state.won ? "Level complete!" : "Level failed";
      const card = document.createElement("div");
      card.className = "result";
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", text);
      const button = document.createElement("button");
      button.textContent = "Play again";
      ignoreHeldKey(button);
      card.append(text, button);
      canvas.after(card);
      // The bottom face button of a gamepad. A press that began before the card does not count.
      const unbind = bindControls([{ button, gamepad: 0, run: () => send("again") }]);
      const remove = () => {
        unbind();
        card.remove();
      };
      shown = { remove, button, focused: false };
    }
    if (shown.focused) return;
    // An open pause dialog refuses the focus. Try again with the next snapshot.
    shown.button.focus({ preventScroll: true });
    shown.focused = document.activeElement === shown.button;
  };
}

export function playerUI(root: HTMLElement, send: (choice: Choice) => void) {
  root.classList.add("playerUI");
  root.setAttribute("aria-live", "polite");
  const group = document.createElement("div");
  group.className = "cards";
  const entries = new Map<number, { key: string; article: HTMLElement; text: Text }>();
  const drawer = document.createElement("details");
  drawer.open = true;
  const toggle = document.createElement("summary");
  toggle.textContent = "Panels";
  drawer.append(toggle);
  root.addEventListener("keydown", preventRepeat);
  return (
    scene: string,
    panels: Panels | undefined,
    state: Pick<PlayerState, "quest" | "personal" | "custom" | "collected" | "visit"> & { won?: boolean },
  ) => {
    const values = state.personal && variables(state, state.personal);
    const panelsNow = values
      ? panels?.flatMap((panel, index) =>
          visible(panel, values)
            ? [
                {
                  ...panel,
                  index,
                  text: panel.text.replace(/\{([^{}]+)\}/g, (_, key) => String(values[key] ?? "")),
                },
              ]
            : [],
        )
      : undefined;
    const cards = [
      ...(panelsNow ?? []),
      ...(state.quest ? [{ ...state.quest, index: questPanel, layout: "Quest" }] : []),
    ];
    const visit = state.visit ?? "preview";
    const ended = !!(state.won || state.custom?.lost);
    const active = document.activeElement;
    const focus =
      active instanceof HTMLButtonElement && root.contains(active) ? active.dataset.choice : undefined;
    // A HUD change between pointerdown and pointerup must not detach a stable button.
    const indices = new Set(cards.map(card => card.index));
    for (const [index, entry] of entries) {
      if (indices.has(index)) continue;
      entry.article.remove();
      entries.delete(index);
    }
    let cursor = group.firstChild;
    for (const card of cards) {
      const key = JSON.stringify([scene, visit, ended, card.layout, card.buttons]);
      const entry = entries.get(card.index);
      if (entry?.key === key) {
        if (entry.text.data !== card.text) entry.text.data = card.text;
        cursor = entry.article.nextSibling;
        continue;
      }
      if (entry) {
        cursor = entry.article.nextSibling;
        entry.article.remove();
      }
      const article = document.createElement("article");
      article.dataset.kind = card.layout;
      const heading = document.createElement("h4");
      heading.textContent = card.layout;
      const actions = document.createElement("div");
      actions.className = "choices";
      card.buttons.forEach((option, position) => {
        const { label } = option;
        const button = "index" in option ? option.index : position;
        const node = document.createElement("button");
        node.textContent = label;
        node.dataset.choice = card.index + "-" + button;
        node.disabled = ended || ("locked" in option && option.locked);
        node.onclick = () => send({ scene, visit, panel: card.index, button });
        actions.append(node);
      });
      const text = document.createTextNode(card.text);
      entries.set(card.index, { key, article, text });
      article.append(heading, text, actions);
      group.insertBefore(article, cursor);
    }
    if (root.classList.contains("live") && cards.length) {
      if (!drawer.contains(group)) drawer.append(group);
      if (!root.contains(drawer)) root.replaceChildren(drawer);
    } else if (group.parentElement !== root) root.replaceChildren(group);
    if (focus && !active?.isConnected)
      (
        group.querySelector<HTMLButtonElement>('[data-choice="' + focus + '"]') ??
        group.querySelector("button")
      )?.focus();
  };
}
