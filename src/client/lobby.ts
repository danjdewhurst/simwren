import type { Snapshot } from "../game.ts";
import type { Practice, PracticeBots } from "../room.ts";
import { type Admission, connectRoom, partialDecoder, type RoomClose, type Seat } from "./rooms.ts";

function inviteCode(text: string) {
  const code = text.replace(/[\s-]+/g, "").toUpperCase();
  return /^[A-HJ-NP-Z2-9]{12}$/.test(code) ? code : undefined;
}

/** A seat token or a profile key. */
const isSecret = (text: string) => /^[A-Za-z0-9_-]{43}$/.test(text);

const spaced = (code: string) => code.match(/.{4}/g)?.join(" ") ?? code;

/** Split a valid invite from a link. The other fragment values belong to the game, so keep their exact text. */
function splitLink(link: string) {
  const start = link.indexOf("#");
  if (start < 0) return;
  const parts = link.slice(start + 1).split("&");
  // The constructor drops one leading question mark, which can be part of a game's own key.
  const value = (part: string) => new URLSearchParams("?" + part).get("invite");
  const code = parts.map(part => inviteCode(value(part) ?? "")).find(Boolean);
  if (!code) return;
  const rest = parts.filter(part => value(part) === null).join("&");
  return { code, rest: link.slice(0, start) + (rest && "#" + rest) };
}

let linked: string | undefined;
/** Move an invite from the address to memory. The code is a secret, so it must not stay in view. */
function takeInvite() {
  const link = splitLink(location.href);
  if (!link) return false;
  history.replaceState(history.state, "", link.rest);
  linked = link.code;
  return true;
}
// Some games load assets before they connect. Clear the address before that.
takeInvite();

// This module replaces simwren/client only on a private host. Styles and controls
// stay inside the shadow tree so a game's layout and keyboard shortcuts still work.
function mount() {
  const root = document.createElement("div");
  root.style.position = "fixed";
  root.style.zIndex = "2147483647";
  const ui = root.attachShadow({ mode: "open" });
  ui.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      dialog, button, input {
        color-scheme: dark; text-shadow: none; color: #fff7e6;
        font: 500 16px/1.4 system-ui, sans-serif;
      }
      dialog {
        width: min(410px, 94vw); max-height: 94dvh; max-width: none; margin: auto;
        padding: 0; background: #191a37; border: 1px solid #62638b; border-radius: 21px;
        box-shadow: 0 15px 80px #03071abb; text-align: center; overflow: auto; overscroll-behavior: contain;
      }
      dialog::backdrop { background: #05091dcc; backdrop-filter: blur(6px); }
      img { width: 100%; display: block; aspect-ratio: 480 / 128; }
      section { padding: clamp(18px, 4svh, 28px) clamp(18px, 6vw, 32px); }
      h2 { outline: none; margin: 0; font: 700 30px/1.1 Georgia, serif; overflow-wrap: anywhere; }
      p { font-size: 15px; line-height: 1.5; color: #d6d6f7; margin: 10px 0 20px; overflow-wrap: anywhere; }
      button, input { border: 1px solid #888aba; border-radius: 10px; min-height: 46px; padding: 9px; width: 100%; }
      button { background: #303158; font-weight: 700; cursor: pointer; touch-action: manipulation; }
      button:hover { filter: brightness(1.15); }
      button:active { transform: translateY(1px); }
      button:disabled { opacity: .5; cursor: default; }
      .primary { background: #ffcf76; color: #1f1b34; border-color: transparent; }
      .danger { color: #ffb8ad; background: transparent; border-color: #ae6a78; }
      button + button, input + button, :is(button, input) + form, form + button { margin-top: 12px; }
      /* Equal widths, except for a longer label on a small phone. */
      .row { display: flex; flex-wrap: wrap; gap: 12px; }
      .row button { flex: 1 1 0; min-width: max-content; margin: 0; }
      .row, .row + button { margin-top: 12px; }
      .player { display: flex; align-items: center; gap: 12px; text-align: start; }
      .player span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      .player button { width: auto; padding-inline: 16px; }
      .player, .players + button { margin-top: 12px; }
      input { background: #10122c; font: bold clamp(16px, 4.9vw, 20px)/1.2 monospace;
        letter-spacing: .08em; text-align: center; text-transform: uppercase; }
      input[readonly], .key { text-transform: none; }
      .key { font-size: 16px; letter-spacing: 0; }
      .key::placeholder { font: 500 16px/1.2 system-ui, sans-serif; }
      #name { font: 600 16px/1.2 system-ui, sans-serif; letter-spacing: 0; text-transform: none; margin-bottom: 12px; }
      input::placeholder { color: #9ea0c8; }
      details { margin-top: 16px; color: #d6d6f7; font-size: 14px; }
      summary { cursor: pointer; padding: 10px; }
      code { display: block; overflow-wrap: anywhere; padding: 6px 0 14px; user-select: all; }
      #expiry { display: block; margin: -8px 0 16px; color: #ffdc9c; font-size: 14px; font-variant-numeric: tabular-nums; }
      label { display: flex; align-items: center; gap: 12px; margin: 22px 0 14px;
        color: #d6d6f7; font-size: 14px; }
      label::before, label::after { content: ""; flex: 1; background: #53557b; height: 1px; }
      :is(button, input):focus-visible { outline: 3px solid #94e1ff; outline-offset: 3px; }
      #options {
        position: fixed; width: auto;
        inset: var(--simwren-room-inset, auto auto max(6px,env(safe-area-inset-bottom)) max(6px,env(safe-area-inset-left)));
        min-height: 44px; min-width: 44px; font-size: 14px; background: #171938e8;
        display: flex; align-items: center; gap: 8px; justify-content: center;
      }
      @media (max-width: 620px), (max-height: 510px) { #options span { display: none; } }
      /* Seven long names need the space of the picture on a small phone. */
      @media (max-height: 600px) { .long img { display: none; } }
      @media (max-height: 540px) {
        img { display: none; }
        section { padding: 14px 20px; }
        h2 { font-size: 24px; }
        p, label { margin: 6px 0 10px; font-size: 14px; }
        input + button, button + button, .row, .row + button { margin-top: 8px; }
        #expiry { margin: 0 0 8px; }
      }
    </style>
    <button id="options" aria-haspopup="dialog" aria-label="Room options" hidden>
      <svg width="22" height="22" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="9" cy="8" r="3.5"/><path d="M2 20v-2c0-5 14-5 14 0v2M16 5a3 3 0 0 1 0 6m2 3q4 1 4 5"/>
      </svg><span>Room</span>
    </button>
    <dialog aria-labelledby="title" aria-describedby="roster detail">
      <img alt="Simwren">
      <section>
        <h2 id="title" tabindex="-1"></h2>
        <p><span id="roster" role="status"></span> <span id="detail" role="status"></span></p>
        <small id="expiry" role="timer" hidden></small>
        <input id="name" aria-label="Your name (optional)" placeholder="Your name (optional)" dir="auto"
          maxlength="20" autocomplete="nickname" autocapitalize="words" spellcheck="false" hidden>
        <div id="actions"></div>
        <form hidden>
          <label for="invite">Or enter an invite code or link</label>
          <input id="invite" autocomplete="off" autocapitalize="characters" spellcheck="false"
            placeholder="XXXX XXXX XXXX" required>
          <button id="join">Join room</button>
        </form>
      </section>
    </dialog>`;
  document.body.append(root);
  function element<T extends HTMLElement>(selector: string) {
    const node = ui.querySelector<T>(selector);
    if (!node) throw new Error("Missing lobby control.");
    return node;
  }
  element<HTMLImageElement>("img").src = new URL("./simwren.svg", import.meta.url).href;
  const dialog = element<HTMLDialogElement>("dialog");
  const title = element("#title");
  const roster = element("#roster");
  const detail = element("#detail");
  const actions = element("#actions");
  const options = element<HTMLButtonElement>("#options");
  const form = element<HTMLFormElement>("form");
  const invite = element<HTMLInputElement>("#invite");
  const name = element<HTMLInputElement>("#name");
  invite.oninput = () => {
    const link = splitLink(invite.value);
    if (link) invite.value = spaced(link.code);
  };
  // Keep presses away from the game. Let releases through, so a key held before the dialog opened cannot stick.
  for (const type of ["keydown", "keypress"]) ui.addEventListener(type, event => event.stopPropagation());
  const expiry = element("#expiry");
  let ticker: ReturnType<typeof setTimeout> | undefined;
  function stopClock() {
    clearTimeout(ticker);
    expiry.hidden = true;
  }
  function countdown(deadline: number) {
    stopClock();
    expiry.hidden = false;
    function update() {
      const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
      expiry.textContent = "Room expires in " + time;
      if (seconds) ticker = setTimeout(update, 1000);
    }
    update();
  }
  let people: (() => string) | undefined;
  let follow: (() => void) | undefined;
  function tell(text: string) {
    // Screen readers can repeat a text that is set again, so write only a change.
    if (roster.textContent !== text) roster.textContent = text;
    dialog.classList.toggle("long", text.length > 80);
  }
  /** Update the players and the time in an open view. Buttons, focus and the copy result stay. */
  function refresh(deadline?: number) {
    follow?.();
    if (!people) return;
    tell(people());
    if (deadline === undefined) stopClock();
    else countdown(deadline);
  }
  let tab: { title: string; label: string } | undefined;
  /** The page's own title, without a label from this lobby. */
  const pageTitle = () => (document.title === tab?.label ? tab.title : document.title);
  const gameName = () => pageTitle().replace(/ · Simwren$/, "") || "Private room";
  /** Label the browser tab, or restore its title. A title that the game sets after a label stays. */
  function labelTab(text?: string) {
    if (!text) {
      if (tab) document.title = pageTitle();
      tab = undefined;
    } else if (!tab || document.title === tab.label) {
      const title = pageTitle();
      document.title = `${text} · ${gameName()}`;
      // The browser can change the spaces, so read the label back.
      tab = { title, label: document.title };
    }
  }
  let visible = false;
  let escaped: Element | null | undefined;
  function noteEscape(event: KeyboardEvent) {
    if (event.key === "Escape" && dialog.open) escaped = ui.activeElement;
  }
  // The page can refuse this Escape, so no close follows it.
  dialog.addEventListener("cancel", event => {
    if (event.cancelable) escaped = undefined;
  });
  window.addEventListener("keydown", noteEscape, true);
  function reopen(focus?: Element | null) {
    options.hidden = true;
    dialog.showModal();
    (focus instanceof HTMLElement && focus.isConnected ? focus : title).focus({ preventScroll: true });
  }
  // Browsers let a repeated Escape or Back close a dialog even if the page refuses. Escape brings
  // the lobby back at once. Back must still leave the page, so then only the room button returns.
  dialog.onclose = () => {
    const focus = escaped;
    escaped = undefined;
    if (!visible || dialog.open) return;
    if (focus === undefined) options.hidden = false;
    else reopen(focus);
  };
  options.addEventListener("click", event => {
    if (!visible || dialog.open) return;
    event.stopImmediatePropagation();
    reopen();
  });
  function dismiss() {
    visible = false;
    people = follow = undefined;
    stopClock();
    dialog.close();
    actions.replaceChildren();
    options.hidden = false;
  }
  /**
   * `players` gives the text about the other players. Only a view with this text follows later changes.
   * `changed` runs on each update from the room while this view is open.
   */
  function show(heading: string, text: string, players?: () => string, changed?: () => void) {
    stopClock();
    people = players;
    follow = changed;
    title.textContent = heading;
    tell(players?.() ?? "");
    detail.textContent = text;
    actions.replaceChildren();
    name.hidden = form.hidden = true;
    options.hidden = true;
    visible = true;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }
  /** Change the texts of an open view. The buttons and the focus stay. */
  function reword(heading: string, text: string) {
    title.textContent = heading;
    if (detail.textContent !== text) detail.textContent = text;
  }
  function button(label: string, click: () => void, style = "") {
    const node = document.createElement("button");
    node.textContent = label;
    node.className = style;
    node.onclick = click;
    actions.append(node);
    return node;
  }
  /** Put two buttons side by side, so the dialog still fits a small phone. */
  function row(...buttons: HTMLElement[]) {
    const node = document.createElement("div");
    node.className = "row";
    node.append(...buttons);
    actions.append(node);
  }
  /** List players with a button for each. A change keeps the focus on the button of the same player. */
  function list(remove: (slot: number) => void) {
    const box = document.createElement("div");
    box.className = "players";
    actions.append(box);
    let drawn: string | undefined;
    return (players: { slot: number; name: string; label: string }[]) => {
      const key = JSON.stringify(players);
      if (key === drawn) return;
      drawn = key;
      const focused = ui.activeElement instanceof HTMLElement ? ui.activeElement : undefined;
      const held = focused && box.contains(focused) ? focused.dataset.slot : undefined;
      box.replaceChildren(
        ...players.map(({ slot, name, label }) => {
          const line = document.createElement("div");
          const text = document.createElement("span");
          line.className = "player";
          text.dir = "auto";
          text.textContent = label;
          const control = button("Remove", () => remove(slot));
          control.setAttribute("aria-label", `Remove ${name}`);
          control.dataset.slot = String(slot);
          line.append(text, control);
          return line;
        }),
      );
      if (held !== undefined)
        (box.querySelector<HTMLElement>(`[data-slot="${held}"]`) ?? title).focus({ preventScroll: true });
    };
  }
  function reference(roomId: string, tick: number) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Match reference";
    const code = document.createElement("code");
    const text = JSON.stringify({ roomId, tick });
    code.textContent = text;
    const copy = button("Copy reference", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        copy.textContent = "Select and copy the reference";
      }
    });
    details.append(summary, code, copy);
    actions.append(details);
  }
  function share(code: string) {
    // Leave out this player's own fragment. It can hold private values.
    const link = location.origin + location.pathname + location.search + "#invite=" + code;
    const field = document.createElement("input");
    field.readOnly = true;
    field.onclick = () => field.select();
    function fill(name: "code" | "link") {
      field.setAttribute("aria-label", "Invite " + name);
      field.value = name === "code" ? spaced(code) : link;
    }
    fill("code");
    async function copy(name: "code" | "link") {
      let copied = true;
      try {
        await navigator.clipboard.writeText(name === "code" ? code : link);
      } catch {
        copied = false;
      }
      // The match can start before the browser answers.
      if (!field.isConnected) return;
      fill(copied ? "code" : name);
      if (!copied) {
        field.focus();
        field.select();
      }
      // The status line also tells screen readers.
      detail.textContent = copied ? `Invite ${name} copied.` : `Select and copy the ${name}.`;
    }
    async function send() {
      try {
        await navigator.share({ title: pageTitle(), url: link });
      } catch (error) {
        // An AbortError means that the player closed the share sheet.
        if (field.isConnected && (error as Error).name !== "AbortError") await copy("link");
      }
    }
    actions.append(field);
    row(
      "share" in navigator
        ? button("Share link", send, "primary")
        : button("Copy link", () => copy("link"), "primary"),
      button("Copy code", () => copy("code")),
    );
  }
  /** Let the player copy the progress key or paste another one. Show the secret only if the copy fails. */
  function progressKey(key: string, restore: (key: string) => void) {
    async function save() {
      let copied = true;
      try {
        await navigator.clipboard.writeText(key);
      } catch {
        copied = false;
      }
      // The match can pause before the browser answers.
      if (!copy.isConnected) return;
      detail.textContent = `${copied ? "Progress key copied." : "Select and copy the key."} Keep it private.`;
      if (copied) return;
      const text = document.createElement("input");
      text.className = "key";
      text.readOnly = true;
      text.value = key;
      text.setAttribute("aria-label", "Progress key");
      copy.replaceWith(text);
      text.focus();
      text.select();
    }
    const copy = button("Copy key", save, "primary");
    const entry = document.createElement("form");
    const field = document.createElement("input");
    field.className = "key";
    field.placeholder = "Paste a progress key";
    field.setAttribute("aria-label", "Progress key to restore");
    field.autocomplete = "off";
    field.autocapitalize = "none";
    field.spellcheck = false;
    const submit = document.createElement("button");
    submit.textContent = "Restore key";
    entry.append(field, submit);
    entry.onsubmit = event => {
      event.preventDefault();
      const text = field.value.trim();
      if (isSecret(text)) return restore(text);
      detail.textContent = "This is not a progress key. Paste all 43 characters.";
      field.select();
    };
    actions.append(entry);
  }
  return {
    show,
    reword,
    progressKey,
    button,
    row,
    list,
    share,
    reference,
    dismiss,
    options,
    dialog,
    form,
    invite,
    name,
    join: element("#join"),
    detail,
    refresh,
    gameName,
    labelTab,
    dispose() {
      labelTab();
      visible = false;
      window.removeEventListener("keydown", noteEscape, true);
      stopClock();
      dialog.close();
      root.remove();
    },
  };
}

/**
 * A bot of this page. It is a normal guest with its own seat. Without a client and a retry it sleeps until
 * the player has their own seat back.
 */
interface Bot<View, Input> {
  /** Missing until the host offers a seat. */
  token?: string;
  slot?: number;
  /** The last tick that the bot answered, on any connection. */
  last?: number;
  tries: number;
  client?: ReturnType<typeof connectRoom<View, Input>>;
  retry?: ReturnType<typeof setTimeout>;
  decoder: ReturnType<typeof partialDecoder>;
}

function report(error: unknown) {
  if (typeof reportError === "function") reportError(error);
  else console.error(error);
}

const messages: Record<RoomClose, string> = {
  unavailable: "This code is invalid, full or no longer active. Ask for a new invite.",
  expired: "The room or your reserved seat has expired.",
  ended: "A player ended the match.",
  removed: "The host removed you from this room.",
  occupied:
    "Your seat or profile is still in use, perhaps in another tab. If you lost the connection, try again in a few seconds.",
  busy: "The host is full. Try again in a moment.",
  storage: "The host could not load your saved progress. Try again in a moment.",
  draining: "New rooms are on hold. Use an existing invite or try again later.",
  verification: "The playtest has ended. Check the verification report.",
  invalid: "This match could not run. Check the browser console, then the game and SDK versions.",
  disconnected: "Could not reach the host. Try again.",
};

/** Keep the game's connect(draw, closed) contract across temporary outages. */
export function connect<View, Input>(
  draw: (snapshot: Snapshot<View>) => void,
  closed: (reason: "full" | "disconnected") => void,
) {
  const ui = mount();
  const key = "simwren.seat:" + location.pathname;
  // A durable profile key selects saved progress. It never resumes a seat.
  const profileKey = "simwren.profile:" + location.pathname;
  const botKey = "simwren.bots:" + location.pathname;
  const nameKey = "simwren.name:" + location.pathname;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let token: string | undefined;
  let seat: Seat | undefined;
  let current: ReturnType<typeof connectRoom<View, Input>> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let refusals = 0;
  let tick = 0;
  let epoch = 0;
  let phase: "waiting" | "paused" | "playing" | undefined;
  let deadline: number | undefined;
  let connected: readonly boolean[] = [];
  /** Players come and go during play, so each one can leave alone and only the creator can end the match. */
  let openRoster = false;
  let names: Snapshot<View>["names"];
  // This survives a reconnect, so a match that starts during an outage still counts as news.
  let notice: "waiting" | "started" | undefined;
  let first = true;
  /** The connection that asked to give up its seat. With fixed seats, the match can start first. */
  let leaving: typeof current;
  /** The player ended the match, but the host has not confirmed it. A lost request goes out again. */
  let ending = false;
  /** The create or join request of a seat without a snapshot. The host forgets such a seat if the connection drops. */
  let unconfirmed: Admission | undefined;
  /** A button in the view of a lost connection. It shows whether that view is still open. */
  let lostView: HTMLButtonElement | undefined;
  /** Another page held the seat at the last attempt, and this page never did. */
  let copied = false;
  let stopped = false;
  /** One seat owns this decoder. A resume in this page keeps it, so no event runs twice. */
  let decoder: ReturnType<typeof partialDecoder> | undefined;
  let onCritical: ((tick: number, events: readonly unknown[]) => void) | undefined;
  let warned = false;
  // A resumed connection can arrive before the previous renderer has settled.
  let rendered = Promise.resolve();
  /** The game has not cleaned up the last seat yet, because a slow draw still runs. */
  let cleaning = false;
  let practice: PracticeBots<View, Input> | undefined;
  const bots = new Set<Bot<View, Input>>();
  /** True if the host surely has no saves. Otherwise it would also save the progress of a bot. */
  let saveless = false;
  let botButton: HTMLButtonElement | undefined;

  function remember(value?: string) {
    token = value;
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {
      // Live recovery still works without storage. Reload will lose this seat.
    }
  }
  function profile() {
    try {
      const value = localStorage.getItem(profileKey);
      if (value && isSecret(value)) return value;
    } catch {
      // Without storage, the host issues a new profile for each room.
    }
  }
  try {
    ui.name.value = localStorage.getItem(nameKey) ?? "";
  } catch {
    // Without storage, the player types the name on each visit.
  }
  ui.name.oninput = () => {
    try {
      if (ui.name.value) localStorage.setItem(nameKey, ui.name.value);
      else localStorage.removeItem(nameKey);
    } catch {
      // The field still holds the name for this visit.
    }
  };
  /** Keep the tokens for a reload. Without this entry, a page does not know that the host has no saves. */
  function rememberBots() {
    try {
      if (saveless) sessionStorage.setItem(botKey, JSON.stringify([...bots].flatMap(bot => bot.token ?? [])));
      else sessionStorage.removeItem(botKey);
    } catch {
      // Without storage, a reload loses the bots.
    }
  }
  function restoreBots() {
    try {
      const tokens: unknown = JSON.parse(sessionStorage.getItem(botKey) ?? "null");
      if (!Array.isArray(tokens)) return;
      saveless = true;
      for (const token of tokens.slice(0, 63)) if (isSecret(token)) newBot(token);
    } catch {
      // The player can start new bots in the next room.
    }
  }
  function newBot(token?: string) {
    const bot: Bot<View, Input> = { token, tries: 0, decoder: partialDecoder(() => {}) };
    bots.add(bot);
    return bot;
  }
  function dropBot(bot: Bot<View, Input>) {
    // Remove the bot first, because a close calls back at once.
    if (!bots.delete(bot)) return;
    clearTimeout(bot.retry);
    // Free the seat at once where the room allows that. Otherwise the host reserves it for a while.
    bot.client?.release();
    bot.client?.close();
    rememberBots();
    updateBotButton();
  }
  function stopBots() {
    for (const bot of bots) dropBot(bot);
  }
  /** The player has a seat, so the bots of the same room can return too. */
  function wakeBots() {
    if (practice) for (const bot of bots) if (!bot.client && !bot.retry) runBot(bot);
  }
  function runBot(bot: Bot<View, Input>, invite = "") {
    const { token } = bot;
    const request: Admission = token ? { type: "resume", token } : { type: "join", invite, name: "Bot" };
    const client = connectRoom<View, Input>(request, {
      partial: bot.decoder,
      seat({ token, slot }) {
        Object.assign(bot, { token, slot });
        rememberBots();
      },
      draw({ phase, tick, slot, state }) {
        bot.tries = 0;
        if (phase !== "playing") return;
        // The connection takes commands only after this draw.
        queueMicrotask(() => {
          if (bot.client !== client || !bots.has(bot) || tick === bot.last) return;
          bot.last = tick;
          try {
            // Like the playtest and dev, give the tick of the step that takes this command.
            const input = practice?.[slot]?.(state, tick + 1) ?? null;
            if (input !== null) client.send(input);
          } catch (error) {
            dropBot(bot);
            report(error);
          }
        });
      },
      closed(reason) {
        if (!bots.has(bot)) return;
        bot.client = undefined;
        const lost = reason === "disconnected" || reason === "occupied" || reason === "busy";
        if (!bot.token || !lost || bot.tries >= 16) {
          dropBot(bot);
          if (!bot.token && botButton?.isConnected) ui.detail.textContent = "The bot could not join.";
          return;
        }
        // Without a seat for the player, the bot sleeps.
        if (!phase) return;
        const wait = Math.min(5000, 300 * 2 ** bot.tries++);
        bot.retry = setTimeout(() => {
          bot.retry = undefined;
          if (phase) runBot(bot);
        }, wait);
      },
    });
    bot.client = client;
  }
  /** Only the player with the invite can add a bot. The frame shows a reserved seat only by its name. */
  function canAdd() {
    if (!practice || !phase || !seat?.invite || !saveless) return false;
    const own = new Set([...bots].map(bot => bot.slot));
    const free = connected.filter((here, slot) => !here && !names?.[slot] && !own.has(slot));
    return free.length > [...bots].filter(bot => !bot.token).length;
  }
  function addBot() {
    const invite = seat?.invite;
    if (!invite || !canAdd()) return false;
    runBot(newBot(), invite);
    updateBotButton();
    return true;
  }
  function offerBot(label: string) {
    botButton = ui.button(label, addBot);
    updateBotButton();
    return botButton;
  }
  function updateBotButton() {
    if (botButton) botButton.disabled = !canAdd();
  }
  function clearNotice() {
    notice = undefined;
    ui.labelTab();
  }
  /** Forget the current connection first, so its close changes no view. */
  function dropClient() {
    const client = current;
    current = undefined;
    client?.close();
  }
  function home(text?: string, reason: "full" | "disconnected" = "disconnected") {
    clearTimeout(retry);
    dropClient();
    remember();
    stopBots();
    saveless = false;
    rememberBots();
    clearNotice();
    // Returning manually after a drop must also clear the game's private controls.
    if (seat) {
      cleaning = true;
      rendered = rendered.then(() => {
        cleaning = false;
        try {
          closed(reason);
        } catch (error) {
          // The next room must still draw.
          report(error);
        }
      });
    }
    seat = unconfirmed = undefined;
    ending = false;
    failures = refusals = 0;
    // The field owns the code from here, so a later edit wins over the link.
    const ready = linked !== undefined;
    if (linked) ui.invite.value = spaced(linked);
    linked = undefined;
    ui.show(
      ui.gameName(),
      text ??
        (ready
          ? "Your invite code is ready. Choose Join room to play."
          : "Create a private room and send the link to friends."),
    );
    ui.button("Create room", () => start({ type: "create" }), ready ? "" : "primary");
    ui.join.className = ready ? "primary" : "";
    ui.name.hidden = ui.form.hidden = false;
  }
  ui.form.onsubmit = event => {
    event.preventDefault();
    const invite = inviteCode(ui.invite.value);
    if (invite) return start({ type: "join", invite });
    ui.detail.textContent = "Enter all 12 characters of the invite code or paste the whole link.";
    ui.invite.select();
  };

  /**
   * With fixed seats, a guest gives up only their own seat before the start. A host with saves then closes
   * the room, and such a host issued a profile.
   */
  const givesUpSeat = () => !!seat?.slot && (openRoster || (phase === "waiting" && !profile()));
  function end() {
    const client = current;
    if (!client?.leave()) return;
    // Keep the token until the host answers. After a drop, the next connection asks again.
    ending = true;
    setTimeout(client.close, 5000);
    phase = undefined;
    ui.show("Match over", "Closing the room…");
  }
  function giveUpSeat() {
    const client = current;
    if (!client?.release()) return;
    if (openRoster) stopBots();
    leaving = client;
    // With fixed seats, keep the token. If the match starts first, this player is still in it.
    if (openRoster) {
      remember();
      // The other players keep the frames coming, so only this limit ends a wait for a lost answer.
      setTimeout(client.close, 5000);
    }
    phase = undefined;
    ui.show("Leaving", "Giving up your seat…");
  }
  /** Isolate a name, so a right-to-left one cannot reorder the text around it. */
  function nameOf(slot: number) {
    const name = names?.[slot];
    return name && `\u2068${name}\u2069`;
  }
  function player() {
    const slot = seat?.slot ?? 0;
    const name = nameOf(slot);
    return `You are ${name ? name + ", " : ""}player ${slot + 1}.`;
  }
  /** With two seats, the other texts already say who is here. */
  function count() {
    const here = connected.filter(Boolean).length;
    return connected.length > 2
      ? `${here} of ${connected.length} players ${here === 1 ? "is" : "are"} here.`
      : "";
  }
  function dropped() {
    const absent = connected.flatMap((here, slot) => (here ? [] : [slot]));
    const named = absent.some(nameOf);
    if (connected.length <= 2 && !named) return "The other player lost connection.";
    // Name everyone in a room with up to eight seats. A longer list does not fit a phone.
    if (absent.length > 7) return `${absent.length} of ${connected.length} players lost connection.`;
    const labels = absent.map((slot, i) =>
      named ? (nameOf(slot) ?? `${i ? "p" : "P"}layer ${slot + 1}`) : `${slot + 1}`,
    );
    const last = labels.pop();
    const list = labels.length ? `${labels.join(", ")} and ${last}` : last;
    return `${named ? "" : labels.length ? "Players " : "Player "}${list} lost connection.`;
  }
  function status() {
    if (phase === "playing") return ui.dismiss();
    if (!phase) return;
    let extra: HTMLElement | undefined;
    if (phase === "paused") {
      ui.show("Match paused", "Play resumes when they return.", dropped);
    } else {
      ui.show(
        "Waiting for players",
        seat?.invite
          ? "Send friends the link, or the code if they have the game open."
          : "Play starts when everyone joins.",
        () => {
          const here = count();
          if (here) return `${here} ${player()}`;
          return nameOf(seat?.slot ?? 0) ? player() : "";
        },
        updateBotButton,
      );
      if (seat?.invite) ui.share(seat.invite);
      if (canAdd()) extra = offerBot("Play with a bot");
    }
    ui.refresh(deadline);
    const leave = ui.button(givesUpSeat() ? "Leave room" : "Close room", confirmEnd);
    if (extra) ui.row(extra, leave);
  }
  function confirmEnd() {
    if (!phase) return;
    if (givesUpSeat()) return confirmLeave();
    ui.show("End this match?", "This closes the room for everyone. Any unsaved progress will be lost.");
    ui.button(phase === "playing" ? "Keep playing" : "Cancel", status, "primary");
    ui.button("End for everyone", end, "danger");
  }
  function confirmLeave() {
    if (!phase) return;
    // The bots of this page leave too.
    const others = openRoster && connected.filter(Boolean).length > 1 + bots.size;
    ui.show("Leave this room?", `You give up your seat.${others ? " The others keep playing." : ""}`);
    ui.button(phase === "playing" ? "Keep playing" : "Cancel", status, "primary");
    ui.button("Leave room", giveUpSeat, "danger");
  }
  const playerName = (slot: number) => nameOf(slot) ?? `Player ${slot + 1}`;
  /** Let the creator of an open roster choose a player to remove. */
  function choosePlayer(text = "") {
    if (!phase) return;
    let shown = seat?.invite;
    // The frame shows an absent seat only by its name, so an absent player without one is not in the list.
    const others = () =>
      connected.flatMap((here, slot) => {
        if (!slot || !(here || nameOf(slot))) return [];
        const name = playerName(slot);
        return [{ slot, name, label: here ? name : `${name} (away)` }];
      });
    ui.show("Players", text, count, () => {
      draw(others());
      updateBotButton();
      if (seat?.invite === shown) return;
      shown = seat?.invite;
      if (shown) ui.detail.textContent = "The old invite no longer works. Room options shows the new one.";
    });
    const draw = ui.list(confirmRemove);
    draw(others());
    if (practice) offerBot("Add a bot");
    ui.button("Back", openMenu, "primary");
  }
  function confirmRemove(slot: number) {
    if (!phase) return;
    // The player's own bot just leaves, so the invite can stay.
    for (const bot of bots) if (bot.slot === slot) return dropBot(bot);
    const here = connected[slot];
    const name = nameOf(slot);
    let seen = epoch;
    const loss = () => `They lose the seat${seat?.invite ? ", and you get a new invite" : ""}.`;
    ui.show(`Remove ${playerName(slot).replace(/^P/, "p")}?`, loss(), undefined, () => {
      if (ui.detail.textContent !== loss()) ui.detail.textContent = loss();
      if (epoch === seen) return;
      // One change cannot empty a seat and fill it again. After more, this can be another player.
      if (epoch === seen + 1 && connected[slot] === here && nameOf(slot) === name) seen = epoch;
      else choosePlayer("The players changed. Choose again.");
    });
    ui.button("Cancel", () => choosePlayer(), "primary");
    ui.button(
      "Remove player",
      () => {
        current?.remove(slot, seen);
        choosePlayer();
      },
      "danger",
    );
  }
  ui.dialog.oncancel = event => {
    event.preventDefault();
    if (phase) status();
  };
  function openMenu() {
    const code = seat?.invite;
    ui.show("Private room", player(), count, () => {
      // While this view is open, a new invite can arrive or the invite can expire.
      if (seat?.invite !== code) openMenu();
    });
    if (code) ui.share(code);
    const back = ui.button("Back to game", status, "primary");
    if (openRoster && seat?.slot === 0)
      ui.row(
        back,
        ui.button("Players", () => choosePlayer()),
      );
    // Only a host with saves issues a key, and such a host has fixed seats.
    const key = profile();
    const other = openRoster
      ? ui.button("Leave room", confirmLeave)
      : key && ui.button("Progress key", () => showKey(key));
    const finish = !givesUpSeat() && ui.button("End match", confirmEnd);
    if (other && finish) ui.row(other, finish);
    if (seat) ui.reference(seat.roomId, tick);
  }
  function showKey(
    key: string,
    text = "This secret opens your saved progress. Keep a copy, because Safari deletes it after seven days without a visit. A restored key replaces this one.",
  ) {
    ui.show("Progress key", text);
    ui.progressKey(key, value => {
      try {
        localStorage.setItem(profileKey, value);
        showKey(value, "Key restored. Your next room uses its progress.");
      } catch {
        ui.detail.textContent = "This browser refused to store the key.";
      }
    });
    ui.button("Back", openMenu);
  }
  ui.options.onclick = openMenu;

  /** Show a lost connection. Later attempts keep the open view, so its buttons and the focus stay. */
  function showLost(heading: string, text: string) {
    if (lostView?.isConnected && ui.dialog.open) return ui.reword(heading, text);
    ui.show(heading, text);
    ui.button("Retry now", resume, "primary");
    lostView = ui.button("Return to lobby", () => home());
  }
  const restoring = () => (ending ? "Trying to end the match…" : "Trying to restore your seat…");
  function resume() {
    if (!token) return;
    // A press can come during an attempt that gets no answer.
    dropClient();
    showLost("Reconnecting", restoring());
    start({ type: "resume", token });
  }
  /** `seated` is false when a create or join closed before the host offered a seat. */
  function recover(reason: RoomClose, seated: boolean, resumed: boolean) {
    clearTimeout(retry);
    phase = undefined;
    current = undefined;
    if (stopped) return;
    copied = !seat && reason === "occupied";
    if (resumed && reason === "expired" && unconfirmed) return start(unconfirmed);
    // A refused create or join must not resume an older seat in this tab.
    if (!seated) remember();
    if (token && (reason === "disconnected" || reason === "occupied" || reason === "busy")) {
      const offline = !navigator.onLine;
      // The first refusal starts a two-second check of the old connection on the host. Count refusals
      // apart and restart the other count once, so earlier failures cannot use up the retries after it.
      const occupied = reason === "occupied";
      if (occupied && !refusals) failures = 0;
      const tries = occupied ? refusals : failures;
      const automatic = !offline && tries < (occupied && !seat ? 4 : 16);
      if (offline)
        showLost(
          "Offline",
          `We’ll try to ${ending ? "end the match" : "restore your seat"} when the connection returns.`,
        );
      else if (automatic) showLost("Reconnecting", occupied ? messages.occupied : restoring());
      else showLost("Connection lost", messages[reason]);
      if (automatic) {
        if (occupied) refusals++;
        else failures++;
        const again: Admission = { type: "resume", token };
        retry = setTimeout(() => start(again), Math.min(5000, 300 * 2 ** tries));
      }
      return;
    }
    // After a lost reply, the resume finds that the seat is gone. An open roster leaves no token to resume.
    const left = leaving && (!token || reason === "ended" || reason === "expired");
    // Both answers mean that a room with fixed seats is gone.
    const over = ending && reason === "expired" && !openRoster;
    const text = left ? "You left the room." : messages[over ? "ended" : reason];
    home(text, reason === "unavailable" ? "full" : "disconnected");
  }
  function critical(tick: number, events: readonly unknown[]) {
    if (onCritical) onCritical(tick, events);
    else if (!warned) {
      warned = true;
      // Never log the events, which can hold private state.
      console.warn(`No handler for the critical events of tick ${tick}. Call onCritical() after connect().`);
    }
  }
  function start(request: Admission) {
    clearTimeout(retry);
    if (current || stopped) return;
    if (request.type !== "resume") leaving = undefined;
    // A new seat has its own ticks and events. The baseline of another seat must never reach it.
    if (request.type !== "resume" || !decoder) decoder = partialDecoder(critical);
    if (request.type !== "resume") {
      unconfirmed = request;
      const saved = profile();
      if (saved) request = { ...request, profile: saved };
      // Another script can store a longer text, and the host refuses more than 80 units.
      const name = ui.name.value.trim().slice(0, 80);
      if (name) request = { ...request, name };
    }
    if (request.type !== "resume") ui.show("Connecting", "Contacting the room host…");
    if (cleaning) {
      // Critical events do not wait for a draw, so the cleanup of the old seat would erase those of a new one.
      const next = () => start(request);
      void rendered.then(next, next);
      return;
    }
    const resumed = request.type === "resume";
    const fresh = request.type !== "resume" && !request.profile;
    let seated = resumed;
    const client = connectRoom<View, Input>(request, {
      partial: decoder,
      seat(value) {
        seated = true;
        const { profile: issued, ...rest } = value;
        seat = rest;
        remember(value.token);
        // A resume does not show whether the host has saves, nor does a host that got a known profile.
        if (!resumed) saveless = fresh && !issued;
        rememberBots();
        if (issued) {
          try {
            localStorage.setItem(profileKey, issued);
          } catch {
            // Progress still saves for this room. A later room starts a new profile.
          }
        }
      },
      invite(value) {
        // Without an invite here, its time ended while the answer was on its way.
        if (current === client && seat?.invite) seat.invite = value;
      },
      async draw(frame) {
        failures = refusals = 0;
        unconfirmed = undefined;
        if (ending) return end();
        ({ tick, epoch } = frame);
        if (seat?.invite && frame.phase === "playing") {
          const owner = seat;
          clearTimeout(expiry);
          const expire = () => {
            if (owner !== seat || stopped) return;
            delete owner.invite;
            if (phase === "playing") ui.refresh();
          };
          if (frame.rosterV1) expiry = setTimeout(expire, frame.rosterV1);
          else expire();
        }
        openRoster = frame.rosterV1 !== undefined;
        // The host still has to handle the request, so an update of the room changes nothing here.
        const pending = leaving === client && (openRoster || frame.phase === "waiting");
        ({ connected, names } = frame);
        if (!pending) leaving = undefined;
        if (!pending) {
          if (!phase) {
            // The seat is sure now. Until here, the player can still need the invite.
            ui.invite.value = "";
            linked = undefined;
          }
          const same = frame.phase === phase;
          phase = frame.phase;
          deadline = frame.expiresInMs === undefined ? undefined : performance.now() + frame.expiresInMs;
          // The same phase can have new players. Keep the view, so a join does not undo a copy or move the focus.
          if (same) ui.refresh(deadline);
          else status();
          wakeBots();
          if (phase === "waiting") {
            notice = "waiting";
            ui.labelTab("Waiting");
          } else if (notice && (phase === "playing" ? !same : frame.tick > 0)) {
            // A slow draw can skip the playing frames. In a verification room, a pause at tick 0 can come before the start.
            if (document.hidden) {
              notice = "started";
              ui.labelTab("Your match started");
            } else clearNotice();
          }
        }
        const paint = rendered.then(() => {
          if (current === client && !stopped) return draw(frame);
        });
        rendered = paint.catch(() => {});
        await paint;
        if (first && current === client) {
          first = false;
          globalThis.dispatchEvent(new Event("simwren:draw"));
        }
      },
      transportClosed(reason) {
        // A player who leaves does not wait for a slow draw either.
        const settled = token || leaving === client;
        if (current === client && reason === "disconnected" && settled && seated)
          recover(reason, seated, resumed);
      },
      closed(reason) {
        if (current === client) recover(reason, seated, resumed);
      },
    });
    current = client;
  }
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  function close() {
    if (stopped) return;
    stopped = true;
    listeners.abort();
    clearTimeout(expiry);
    ui.dispose();
    clearTimeout(retry);
    current?.close();
    // Keep the saved tokens of the bots, because a reload needs them. No closed bot may retry.
    const running = [...bots];
    bots.clear();
    for (const { client, retry } of running) {
      clearTimeout(retry);
      client?.close();
    }
  }
  // An offline OS can leave the old socket looking open. Stop local input
  // immediately and ignore a late close from that socket after recovery.
  addEventListener(
    "offline",
    () => {
      if (stopped || !token) return;
      current?.close();
      for (const { client } of bots) client?.close();
    },
    options,
  );
  addEventListener(
    "online",
    () => {
      // The player with the seat may be in another tab and also come back online now. Leave the seat to them.
      if (!stopped && !current && !copied) resume();
    },
    options,
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden && notice === "started") clearNotice();
    },
    options,
  );
  // A link pasted into the address bar of an open page does not reload it.
  addEventListener(
    "hashchange",
    () => {
      if (!takeInvite()) return;
      // A live seat wins over a link.
      if (phase) linked = undefined;
      else if (!ui.form.hidden) home();
    },
    options,
  );
  addEventListener(
    "pagehide",
    event => {
      if (event.persisted) {
        const code = ui.form.hidden ? undefined : inviteCode(ui.invite.value);
        const restore = () => {
          // The address no longer holds the code. The next load takes it out again.
          if (code) {
            const address = location.href.replace(/#$/, "");
            history.replaceState(history.state, "", `${address}${location.hash ? "&" : "#"}invite=${code}`);
          }
          location.reload();
        };
        addEventListener("pageshow", restore, { once: true });
      }
      close();
    },
    options,
  );
  // The address can change between the first load and this call.
  takeInvite();
  try {
    token = sessionStorage.getItem(key) ?? undefined;
  } catch {
    // Some browsers block storage in private windows.
  }
  if (token) {
    restoreBots();
    resume();
  } else home();
  return {
    send: (input: Input) => current?.send(input) ?? false,
    close,
    onCritical(handler: (tick: number, events: readonly unknown[]) => void) {
      onCritical = handler;
    },
    practice(list: PracticeBots<View, Input>): Practice {
      practice = list;
      return {
        start: addBot,
        stop: stopBots,
        get active() {
          return bots.size;
        },
      };
    },
    sendChat(_packet: object, _roster: number | undefined) {},
    leave: confirmEnd,
  };
}
