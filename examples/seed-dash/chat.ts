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
let present = false;
const voice = createVoice(
  data => connection.sendChat({ action: "voice", channel: channel.value, voice: data }),
  message => (mic.textContent = message),
);
const connection = start({
  roster({ slot, connected }) {
    if (other === undefined) {
      other = 1 - slot;
      connection.sendChat({ action: "join" });
    }
    if (present !== connected[other]) {
      present = !!connected[other];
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
  if (input.value.trim()) connection.sendChat({ action: "text", channel: channel.value, text: input.value });
  input.value = "";
};
for (const control of [mute, block])
  control.onchange = () => {
    if (other === undefined) return;
    voice.clear(other);
    connection.sendChat({ action: control.id, target: other, enabled: control.checked });
  };
element("#listen").onclick = () => voice.listen();
talk.onpointerdown = e => {
  if (e.button !== 0 || !e.isPrimary) return;
  talk.setPointerCapture(e.pointerId);
  void voice.start();
};
talk.onlostpointercapture = talk.onpointercancel = talk.onpointerup = voice.stop;
talk.oncontextmenu = e => e.preventDefault();
talk.onkeydown = e => {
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
