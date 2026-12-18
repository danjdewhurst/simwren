import { createVoice } from "../../src/client/voice.ts";
import { start } from "./client.ts";

function element<T extends HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error("Missing " + selector);
  return el;
}
const channel = element<HTMLSelectElement>("#channel");
const mic = element("#mic");
const talk = element("#talk");
const log = element("#log");
const mute = element<HTMLInputElement>("#mute");
const block = element<HTMLInputElement>("#block");
const input = element<HTMLInputElement>("#chat input[type=text]");
let other: number | undefined;
let revision: number | undefined;
function send(packet: object) {
  connection.sendChat(packet, revision);
}
const voice = createVoice(
  data => send({ action: "voice", channel: channel.value, voice: data }),
  message => (mic.textContent = message),
);
const connection = start({
  roster({ slot, connected, chatRevision }) {
    if (other === undefined) {
      other = 1 - slot;
    }
    const present = !!connected[other];
    if (revision !== chatRevision) {
      revision = chatRevision;
      send({ action: "join" });
      input.value = "";
      mute.checked = block.checked = false;
      voice.clear(other);
      voice.stop();
      log.replaceChildren();
    }
    mute.disabled = block.disabled = !present;
  },
  receive(data) {
    const packet = JSON.parse(new TextDecoder().decode(data));
    if (block.checked || packet.slot !== other) return;
    if (packet.action === "voice") {
      if (!mute.checked) voice.play(packet.slot, packet.voice);
      return;
    }
    const line = document.createElement("p");
    line.textContent = (other ? "Sky" : "Coral") + " · " + packet.channel + " · " + packet.text;
    log.append(line);
    if (log.childElementCount > 20) log.firstElementChild?.remove();
    log.scrollTop = log.scrollHeight;
  },
  close() {
    voice.close();
    element("#chat").remove();
  },
});
element<HTMLFormElement>("#chat form").onsubmit = event => {
  event.preventDefault();
  if (input.value.trim()) send({ action: "text", channel: channel.value, text: input.value });
  input.value = "";
};
for (const control of [mute, block])
  control.onchange = () => {
    if (other === undefined) return;
    voice.clear(other);
    send({ action: control.id, target: other, enabled: control.checked });
  };
element("#listen").onclick = () => voice.listen();
talk.onpointerdown = e => {
  if (e.button !== 0 || !e.isPrimary) return;
  talk.setPointerCapture(e.pointerId);
  void voice.start();
};
talk.onpointermove = e => {
  if (talk.hasPointerCapture(e.pointerId) && !(e.buttons & 1)) voice.stop();
};
talk.onlostpointercapture = talk.onpointercancel = talk.onpointerup = voice.stop;
talk.oncontextmenu = e => e.preventDefault();
function cancelMeta(e: KeyboardEvent) {
  if (e.key === "Meta") voice.stop();
}
window.addEventListener("keydown", cancelMeta, true);
window.addEventListener("keyup", cancelMeta, true);
talk.onkeydown = e => {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    if (!e.repeat) void voice.start();
  }
};
talk.onkeyup = e => {
  if (e.key === " " || e.key === "Enter") voice.stop();
};
talk.onblur = channel.onchange = voice.stop;
window.addEventListener("blur", voice.stop);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) voice.stop();
});
window.addEventListener("pagehide", () => {
  voice.close();
  connection.close();
});
