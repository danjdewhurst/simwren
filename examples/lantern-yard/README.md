# Lantern Yard

Two couriers throw balls at each other on a moonlit pier. The first with five hits wins. Alone, hit ten lanterns against the clock.

![A duel on the pier, with the path of the next throw](../../docs/assets/lantern-yard.png)

## Play

From a fresh Simwren checkout, use Node.js 24 or 26 and run `npm ci`, then `npm run start:yard`. Open the root page on port 3181 in a WebGL 2 browser. Play solo or open a second tab. Each join or departure resets the yard.

For a private match with an invite link, run `npm run build`, then `npm run --silent simwren -- rooms --game lantern-yard`. A reload or a lost connection then keeps the match. If your rival gives a name on the start screen, the yard shows it. A [private room](../../docs/rooms.md#play-locally) needs both players, so it has no solo play.

| Action | Keys | Touch | Gamepad |
| --- | --- | --- | --- |
| Walk, push and aim | WASD or arrows, two keys for a diagonal | Eight arrows | Left stick |
| Throw | F, hold to throw every 400 ms | **Throw** | Left face button |
| Jump | Space, hold to jump again | **Jump** | Bottom face button |

- You throw in the direction that you walked last. Dots show the path. They turn gold when the throw will turn to the target, up to 15° to the side and 10 m away.
- A throw goes to the place where the target is now. Step aside, jump or stand behind a crate to escape it. Two balls that meet in the air stop each other.
- Only the first contact counts. A ball in flight has the colour of its thrower. After it touches a crate, the floor or a wall, it is grey and harmless.
- After a hit you stand in a bubble for one second, and no ball counts.
- The clock runs for 90 seconds. With a level score at the end, the next hit wins.
- Alone, the lanterns on three crates are the targets. A lantern that you hit moves to another crate.
- The result stays for six seconds. Then the couriers change sides and a new round starts.

![A solo round on a phone with the touch buttons](../../docs/assets/lantern-yard-phone.png)

The gold cone marks your courier and the arrow marks the target. On a tall screen the picture follows you, and the arrow at the edge shows the distance to a target outside it. **Overhead** changes only your own camera. Reduced motion turns off the effect of a hit, and the bubble stays.

## Reproduce a match

From the checkout root, choose a new file for each recording.

<!-- guide: checkout -->
```sh
npm run --silent simwren -- playtest --game lantern-yard --record match.json --json
npm run --silent simwren -- replay match.json --json
npm run --silent simwren -- inspect match.json --tick 22 --json
```

The [bots](bot.ts) play until the first hit. The CLI checks each state, including contacts, velocity and rotation. Keep traces private. Each tick stores a base64 physics snapshot, so longer captures can reach the CLI's 16 MiB file limit quickly. The browser test records a live match in memory. Ordinary sessions do not save a trace.

## Design and limits

- [Rules](game.ts) run only on the server. Each 40 ms tick restores a fresh Rapier world, applies both validated commands and saves the resulting world. This preserves solver state without a mutable singleton. Null input stops horizontal motion. Rapier handles gravity, collisions and rebounds.
- After each step the rules read the contacts of every ball in flight from Rapier. The first contact ends the throw. They compare colliders, because `collider.parent()` of the floor can return a wrong body in a restored world. All hits of a tick count together, so the order of the seats gives no advantage.
- The rules cannot see a connection. The browser sends an empty command before the start, and a courier without a command is absent. The round is then solo.
- [The throw](aim.ts) is one function for the rules and for the dots in the browser.
- [Three.js](scene.ts) draws the couriers, crates, lanterns and water. A player view contains the match, transforms, facing directions, a tick number and the last press ID of its own seat. A reloaded page continues after that ID. The browser smooths motion between authoritative updates. It never sends positions or runs a second physics simulation.
- [The host](serve.ts) serves an explicit file list and the Three.js MIT notice. The checkout pins Three.js and deterministic Rapier (Apache-2.0) as development dependencies. They add no runtime dependencies to the npm SDK. The example needs the checkout, not just the published package.
- Replay uses the pinned solver and a fresh initial world. Treat solver upgrades as replay compatibility changes. The game has no saves, no prediction and no deployment integration.

Select **Replay** to watch up to 30 seconds of your view. Drag the timeline to pause or choose **½×** for slow motion. **Live** returns to the current yard. Your rival can still move and hit you while you watch. See [instant replay](../../docs/sdk-ui.md#instant-replay).

## Measured values

| Value | Result |
| --- | --- |
| Duel between two equal bots, 298 duels | Median about 41 s, longest 85 s, none level at the end |
| Time between two hits | About 5 s |
| Throws for each hit | About 5 |
| Wins of Coral and Jade | 142 and 156 |
| Wins from the right and the left side | 161 and 137 |
| Ten lanterns, one bot alone, 80 rounds | Median 26 s, longest 54 s |
| Slowest walk across the yard after 16 wild rounds | 3.7 s |
| Speed of a throw and of a courier | 12 and 5 m/s |

A fair game gives a difference of up to about 34 wins in 298 duels by chance, so the seats and the sides are equal within that limit. A crate can stop against a wall or on another crate, but a courier can jump over it, and each round starts with new crates. The next throw takes back the oldest ball, wherever it is. An unseen roof keeps every ball in the yard.

`node --test test/lantern-yard-duels.test.ts test/lantern-yard-bots.test.ts` prints most of these values and checks the bots, a full replay and fuzz. `test/lantern-yard.test.ts` checks the rules, contacts and replay. `npm run test:yard` needs Playwright Chromium or `CHROME_PATH`. It plays a duel and a solo round with real keys in software WebGL. The bots react faster than most people, so expect longer duels. No match between two people, physical phone, gamepad or GPU was tested.
