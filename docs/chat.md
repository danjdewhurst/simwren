# Optional room chat

Run `npm run start:chat` in a checkout and open two tabs on port 3188. The [Seed Dash demo](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/chat.ts) uses the single-room host. Ordinary Seed Dash, private invite rooms and deployed examples have chat off.

Choose Room, Team or Nearby for each outgoing message. Both birds belong to the same team. They start ten tiles apart. Move them within three tiles to use Nearby. Enter text and press Send. Only recipients see messages. Each tab shows up to 20 received lines and clears them on a roster change.

Press **Enable sound** to hear other players without microphone access. Hold **Hold to talk** with a pointer, Space or Enter to request the microphone and transmit. Release to stop the track. A permission prompt can interrupt a press. Press again after approval. Loss of focus, a hidden tab, a new channel, a roster change or a closed socket also stops capture. If access fails, text still works. Mute suppresses the other player's voice. Block stops both directions of voice and text. These choices expire when either player disconnects.

## Host and browser contract

Pass a fourth argument of type `ChatPolicy<State>` to `createHost` or `attachRoom` from `simwren/server`. The third argument can be `undefined` when capture is off. See the [example host](https://github.com/danjdewhurst/simwren/blob/main/examples/seed-dash/chat-host.ts).

- Set a finite nonnegative `radius` in game units. The server uses inclusive Euclidean distance between current positions.
- Return current membership from `member(state, slot)`. Return `undefined` to exclude a slot, or set `silenced: true` to prevent sends. Use a trusted host moderation list. Never take the sender, team, coordinates or moderation privileges from a client. A missing position denies Nearby. Team requires identical nonempty team names.
- Pass a binary packet handler as the fourth argument to `connect` from `simwren/client`. On each new snapshot `chatRevision`, stop capture, clear the old conversation and call `connection.sendChat({ action: "join" }, chatRevision)`. Pass that revision as the second argument for all packets from that roster. The client adds it to the wire packet as `revision`. Both endpoints must join the current revision before the host can relay speech or text. The host accepts delayed mute and block changes only if both seats still have the same occupants. Preserve controls for unchanged peers when another player joins. An absent revision means chat is off. Only opt-in sockets in this host participate. Decode each ArrayBuffer with TextDecoder and JSON.parse. Render text with textContent.
- Send `{ action: "text", channel, text }` or `{ action: "voice", channel, voice }`. Channels are `room`, `team` and `nearby`. The server forwards just those fields plus the actual sender's `slot` to eligible peers. Send `{ action: "mute", target, enabled }` or the same with `"block"` for a connected target slot and a boolean.
- Import `createVoice(send, status)` from `simwren/voice`. Wrap each base64 string from `send` in a voice packet. Use `listen()` on a user gesture, `start()` on press, `stop()` on release or cancellation, `play(slot, voice)` on receipt, `clear(slot)` on mute or departure and `close()` on shutdown. Voice requires a secure context, Web Audio and blob AudioWorklet support. The microphone runs in its own AudioContext at the rate that the browser chooses, and the worklet converts it to 16 kHz. Each frame holds 20 ms of mono signed 16-bit little-endian PCM. Budget about 46 kB/s per active sender per recipient.

Chat uses binary JSON frames on the admitted game WebSocket. The client drops a chat packet of more than 1024 bytes. Each connection gets four text attempts (1–200 UTF-16 units with nonblank content) and 60 voice attempts per one-second window. Invalid, excess and congested messages can drop without an acknowledgement. Disconnected slots lose their limits and controls. This anonymous example provides no persistent identity or ban across reconnects.

Chat never enters commands, acknowledgements, snapshots, captures or replay. The relay can read content and a recipient can record it. Use HTTPS and secure WebSockets beyond local development. No external service or additional dependency is required.

## Checks

These checks need a [checkout](https://github.com/danjdewhurst/simwren/blob/main/CONTRIBUTING.md#set-up-a-checkout). Run `node --test test/chat.test.ts` for three real sockets, channel boundaries, spoofed identity, moderation, rate limits, replacement and capture isolation. Run `npm run test:chat` with Playwright Chromium installed or set `CHROME_PATH` to a Chromium executable. The two browser contexts use Chromium’s fake microphone and simulated denial. The check refuses a microphone in an AudioContext with another rate, as Firefox does, and measures the pitch of a received tone. No physical microphone or real Firefox participates.
