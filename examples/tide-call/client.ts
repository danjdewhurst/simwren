import { connect } from "../../src/client/connection.ts";
import type { Snapshot } from "../../src/game.ts";
import { bots } from "./bot.ts";
import type { Command, View } from "./game.ts";

function element(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Tide Call requires #${id}`);
  return node;
}

const hand = element("hand");
const next = element("next");
const again = element("again");
const retry = element("retry");
const solo = element("solo");
const prompt = element("prompt");
const announcement = element("announcement");
const instructions = document.querySelector("dialog");
element("help").onclick = () => instructions?.showModal();

// Focus moves after a reveal. A held key must not play the next hand or start a new match.
for (const target of [hand, next]) {
  target.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
}

function markCard(node: HTMLElement, card: number) {
  node.className = "card";
  node.dataset.card = String(card);
  node.dataset.art = String((card - 1) % 6);
  node.textContent = String(card);
  const inverted = document.createElement("span");
  inverted.className = "inverted";
  inverted.setAttribute("aria-hidden", "true");
  inverted.dataset.card = String(card);
  node.append(inverted);
}

function reveal(id: string, card: number, won: boolean) {
  const place = element(id);
  const face = document.createElement("strong");
  markCard(face, card);
  place.querySelector(".card")?.remove();
  place.append(face);
  place.classList.toggle("won", won);
}

/** Write the rival's name between two texts. It comes from the other player, so it stays text and cannot grow the page. */
function nameRival(id: string, name: string | null | undefined, before = "", after = "") {
  if (!name) {
    element(id).textContent = `${before}Rival${after}`;
    return;
  }
  const label = document.createElement("bdi");
  label.className = "name";
  label.textContent = name;
  element(id).replaceChildren(before, label, after);
}

let sent = false;
let opens = 0;
let previous: Snapshot<View> | undefined;
const room = connect<View, Command>(draw, reason => {
  previous = undefined;
  sent = false;
  hand.replaceChildren();
  for (const id of ["rival-name", "their-name"]) nameRival(id, undefined);
  prompt.textContent = reason === "full" ? "Room full · Two players are here" : "Disconnected";
  announcement.textContent = prompt.textContent;
  again.hidden = solo.hidden = true;
  retry.textContent = "Rejoin";
  retry.onclick = null;
  retry.hidden = false;
});

const practice = room.practice(bots);
solo.onclick = () => {
  // The bot still connects after the first press.
  if (!practice.active) practice.start();
};

function lock(card: number, pending: boolean) {
  for (const button of hand.querySelectorAll("button")) {
    // Keep keyboard focus on the selected card until the next hand arrives.
    const chosen = button.dataset.card === String(card);
    button.disabled = !chosen;
    button.setAttribute("aria-disabled", "true");
    button.classList.toggle("chosen", chosen);
  }
  prompt.textContent = pending ? `Card ${card} locked · Await your rival` : `Card ${card} sent`;
  announcement.textContent = prompt.textContent;
}

/** Show who asked for another match. The next one starts only when both players have. */
function offer(asked: boolean, rival: boolean) {
  // Keep the button focused while the player waits, so the next hand can take the focus.
  again.setAttribute("aria-disabled", String(asked || sent));
  if (asked) prompt.textContent = "Waiting for your rival";
  else if (sent) prompt.textContent = "Request sent";
  else if (rival) prompt.textContent = "Your rival wants a rematch";
}

function draw(snapshot: Snapshot<View>) {
  const { slot, connected, state } = snapshot;
  const { dealId, round, scores, tide, last, pending, winner, rematch } = state;
  const rival = 1 - slot;
  const name = snapshot.names?.[rival];
  const called = name ?? "Rival";
  const asked = rematch[slot] === true;
  const rivalAsked = rematch[rival] === true;
  // Only a new deal, a reveal, our own commitment or a rematch request can change our view.
  const prior = previous?.state;
  const sameDeal =
    prior?.dealId === dealId &&
    previous?.connected.every(Boolean) === connected.every(Boolean) &&
    (!("epoch" in snapshot) || (previous && "epoch" in previous && previous.epoch === snapshot.epoch));
  if (sameDeal && prior.round === round && prior.pending === pending && prior.winner === winner) {
    if (prior.rematch.join() === rematch.join()) return;
    previous = snapshot;
    offer(asked, rivalAsked);
    announcement.textContent = prompt.textContent;
    return;
  }
  // The hand and the rematch button take the place and the focus of each other. A second quick press must do nothing.
  if (prior && (prior.winner === null) !== (winner === null)) opens = performance.now() + 500;
  previous = snapshot;
  if (!sameDeal || prior.round !== round || winner !== null) sent = false;
  if (pending !== null && sameDeal && prior.round === round) {
    lock(pending, true);
    return;
  }

  const together = connected.every(Boolean);
  const flood = tide === "flood";
  const joined = together && document.activeElement === solo;
  // The cards take the focus of this button too, so a second quick press must not play one.
  if (joined) opens = performance.now() + 500;
  // The lobby of a private room has its own button.
  solo.hidden = together || "epoch" in snapshot;
  element("you").textContent = String(scores[slot]);
  element("rival").textContent = String(scores[rival]);
  element("round").textContent = String(round);
  for (const id of ["rival-name", "their-name"]) nameRival(id, name);
  Array.from(element("dots").children).forEach((dot, index) => {
    dot.classList.toggle("done", index < (last?.round ?? 0));
    dot.classList.toggle("current", index + 1 === round && winner === null);
  });
  const title =
    winner === null ? (flood ? "Flood tide" : "Ebb tide") : winner === slot ? "You win!" : `${called} wins`;
  if (winner === rival) nameRival("tide", name, "", " wins");
  else element("tide").textContent = title;
  element("direction").classList.toggle("ebb", !flood);
  element("direction").classList.toggle("finished", winner !== null);
  const rule = winner === null ? (flood ? "High card wins" : "Low card wins") : "Match complete";
  element("rule").textContent = rule;
  let outcome = "";
  if (last) {
    const mine = slot === 0 ? last.cards[0] : last.cards[1];
    const theirs = slot === 0 ? last.cards[1] : last.cards[0];
    reveal("mine", mine, last.winner === slot);
    reveal("theirs", theirs, last.winner === rival);
    if (last.winner === rival) nameRival("result", name, `Round ${last.round}\n`, " +1");
    else element("result").textContent = `Round ${last.round}\nYou +1`;
    outcome = `Round ${last.round}. You played ${mine}. ${called} played ${theirs}. ${last.winner === slot ? "You" : called} won. `;
  } else {
    for (const id of ["mine", "theirs"]) {
      element(id).querySelector(".card")?.remove();
      element(id).classList.remove("won");
    }
    element("result").textContent = "vs";
  }

  const active = document.activeElement;
  const restoreFocus = joined || hand.contains(active) || (winner === null && next.contains(active));
  hand.replaceChildren();
  // A resumed player can have a full hand but no legal actions until the reveal.
  for (const [index, card] of state.hand.entries()) {
    const choice = state.actions.find(action => action.card === card);
    const button = document.createElement("button");
    markCard(button, card);
    button.setAttribute("aria-label", `Play card ${card}`);
    const offset = index - (state.hand.length - 1) / 2;
    button.style.setProperty("--tilt", `${offset * 3.5}deg`);
    button.style.setProperty("--drop", `${offset ** 2 * 2}%`);
    button.disabled = !together || !choice;
    button.onclick = () => {
      if (!choice || sent || performance.now() < opens || !room.send(choice)) return;
      sent = true;
      lock(choice.card, false);
    };
    hand.append(button);
  }
  if (pending !== null) {
    sent = true;
    lock(pending, true);
    return;
  }
  if (restoreFocus && winner === null) hand.querySelector("button")?.focus();
  prompt.textContent = !together
    ? "Open a second tab or play with a bot"
    : winner === null
      ? "Choose a card"
      : `Final score · ${scores[slot]} – ${scores[rival]}`;
  if (winner !== null) {
    const leave = "leave" in room && typeof room.leave === "function" ? room.leave : undefined;
    retry.textContent = leave ? "End match" : "New match";
    retry.onclick = leave
      ? event => {
          event.preventDefault();
          leave();
        }
      : null;
    retry.hidden = false;
    again.hidden = false;
    again.onclick = () => {
      if (sent || performance.now() < opens || again.getAttribute("aria-disabled") === "true") return;
      if (!room.send({ dealId, rematch: true })) return;
      sent = true;
      offer(false, rivalAsked);
      announcement.textContent = prompt.textContent;
    };
    offer(asked, rivalAsked);
    if (restoreFocus) again.focus();
  } else again.hidden = retry.hidden = true;
  announcement.textContent = `${outcome}You ${scores[slot]}. ${called} ${scores[rival]}. Round ${round}. ${title}. ${rule}. ${prompt.textContent}.`;
}
