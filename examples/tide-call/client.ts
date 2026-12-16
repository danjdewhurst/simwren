import { connect } from "../../src/client/connection.ts";
import type { Snapshot } from "../../src/game.ts";
import type { Choice, View } from "./game.ts";

function element(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Tide Call requires #${id}`);
  return node;
}

const hand = element("hand");
const retry = element("retry");
const prompt = element("prompt");
const announcement = element("announcement");
const instructions = document.querySelector("dialog");
element("help").onclick = () => instructions?.showModal();

// Focus moves after a reveal. A held key must not play the next hand or start a new match.
for (const target of [hand, retry]) {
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

let sent = false;
let previous: Snapshot<View> | undefined;
const room = connect<View, Choice>(draw, reason => {
  previous = undefined;
  sent = false;
  hand.replaceChildren();
  prompt.textContent = reason === "full" ? "Room full · Two players are here" : "Disconnected";
  announcement.textContent = prompt.textContent;
  retry.textContent = "Rejoin";
  retry.onclick = null;
  retry.hidden = false;
});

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

function draw(snapshot: Snapshot<View>) {
  const { slot, connected, state } = snapshot;
  const { dealId, round, scores, tide, last, pending, winner } = state;
  // Only a new deal, a reveal or our own commitment can change our view.
  const prior = previous?.state;
  const sameDeal =
    prior?.dealId === dealId &&
    previous?.connected.every(Boolean) === connected.every(Boolean) &&
    (!("epoch" in snapshot) || (previous && "epoch" in previous && previous.epoch === snapshot.epoch));
  if (sameDeal && prior.round === round && prior.pending === pending && prior.winner === winner) return;
  previous = snapshot;
  if (!sameDeal || prior.round !== round || winner !== null) sent = false;
  if (pending !== null && sameDeal && prior.round === round) {
    lock(pending, true);
    return;
  }

  const rival = 1 - slot;
  const together = connected.every(Boolean);
  const flood = tide === "flood";
  element("you").textContent = String(scores[slot]);
  element("rival").textContent = String(scores[rival]);
  element("round").textContent = String(round);
  Array.from(element("dots").children).forEach((dot, index) => {
    dot.classList.toggle("done", index < (last?.round ?? 0));
    dot.classList.toggle("current", index + 1 === round && winner === null);
  });
  const title =
    winner === null ? (flood ? "Flood tide" : "Ebb tide") : winner === slot ? "You win!" : "Rival wins";
  element("tide").textContent = title;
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
    element("result").textContent = `Round ${last.round}\n${last.winner === slot ? "You" : "Rival"} +1`;
    outcome = `Round ${last.round}. You played ${mine}. Rival played ${theirs}. ${last.winner === slot ? "You" : "Rival"} won. `;
  } else {
    for (const id of ["mine", "theirs"]) {
      element(id).querySelector(".card")?.remove();
      element(id).classList.remove("won");
    }
    element("result").textContent = "vs";
  }

  const restoreFocus = hand.contains(document.activeElement);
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
      if (!choice || sent || !room.send(choice)) return;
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
    ? "Open a second tab for a fresh deal"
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
    if (restoreFocus) retry.focus();
  } else retry.hidden = true;
  announcement.textContent = `${outcome}You ${scores[slot]}. Rival ${scores[rival]}. Round ${round}. ${title}. ${rule}. ${prompt.textContent}.`;
}
