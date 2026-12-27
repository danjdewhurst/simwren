# Simwren Studio

Build a 3D island and collect its gems alone or with a friend. Save the terrain, reusable models, placements, gems and player starts in one JSON file.

![Sunrise Grove in the Studio level editor](../../docs/assets/export-after.png)

See the [frame profiler](../../docs/studio-profiler.md) to inspect slow frames in Studio or an exported development game.

Select **Model usage** in the Inspector to count distinct models and placements in the active level. Select it again to unload the [plugin](../../docs/plugins.md).

## Try a complete two-player game

[Lantern Crossing](https://github.com/danjdewhurst/lantern-crossing) connects two puzzles with a shared checkpoint. [Download the project](https://raw.githubusercontent.com/danjdewhurst/lantern-crossing/main/lantern.json) and choose **Open** in Studio. Inspect the gate on Lantern Pass and the trigger conditions on The Last Beacon. Each plate can complete the puzzle if the other two already have weight.

Choose **Export game** to try your edits with two players. **Export level** saves only the active map. The [test report](https://github.com/danjdewhurst/lantern-crossing/blob/main/TEST.md) explains how to verify the private Docker host, recover a seat and replay the solution.

## Share an editing session

Use one local Studio host and one private invitation per author. For remote colleagues, use a trusted SSH tunnel that preserves the host port. Keep the development server private. The original project and static files are accessible to anyone with access to the port. Only the collaboration endpoint checks membership.

Create a private JSON file outside the repository. For example, this command creates two editors and a viewer with separate random tokens. Change the names before use.

<!-- guide: privileged -->
```sh
node --input-type=module <<'JS'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const members = ["Ada", "Bo", "Cy"].map((name, i) => ({
  name, role: i === 2 ? "viewer" : "editor", token: randomBytes(32).toString("hex")
}));
writeFileSync(process.env.HOME + "/studio-members.json", JSON.stringify(members, null, 2),
  { flag: "wx", mode: 0o600 });
JS
SIMWREN_STUDIO_MEMBERS="$HOME/studio-members.json" npm run start:studio
```

Append `-- project.json` to start from a saved project. The host supports 1–16 members. Give each person only their own token via a private channel. Append `#share=TOKEN` to the Studio address before opening it. Anyone with this fragment can act as that author. Keep the address out of screenshots, logs and shared browser history. To revoke access, save the project, update the file and restart the host. Without the fragment Studio opens the original local workspace.

The green strip shows each person's role, level and selected grid cell. It identifies the last author to change the project and any selected placement changed during this session. Selections are advisory. Viewers can inspect and export. Only editors can commit changes. Clients poll every 600 ms when idle. Presence expires after eight seconds without contact. Finish text edits, close dialogs and exit playtest to see deferred changes. Until then, the strip says whose changes are waiting. Each project download says if it lacks them. A remote update keeps your tool and selection, unless it removed what you selected. Hosted multiplayer uses the original launch project.

Each edit submits a complete project against its observed revision. A stale revision, even on another level, requires an explicit choice. **Save project** first to keep your local copy. **Use shared version** drops pending edits. **Replace shared version** asks for confirmation before replacing the entire project. Exit a playtest to choose **Use shared version**. A further concurrent change requires another decision. To combine edits manually, take the shared version and reapply changes from your saved copy.

The tab retains up to 30 queued edits. Temporary failures delay retries from one to 30 seconds. A request fails if the link makes no progress for five seconds, so a large project can sync over a slow link. Uploads need at least 256 kbit/s. If the host rejects access or the request, retries stop. Save your local project before you reload. Remote updates wait until editors finish inspector or exit edits, rename a level, close a dialog or stop a playtest. The level name stays read-only while the host processes Undo or Redo. Viewer input never blocks project updates. Keep the tab open until the strip confirms the edit. Shared sessions bypass local draft recovery. The host keeps the latest 30 undo entries per author in memory. Undo and redo preserve changes to other placements and unrelated level fields. Another author’s edit to the same placement or field blocks history even if they restore the original value. Structural edits, ambiguous placement order or invalid results can also block history. No change is applied in that case. **Undo** and **Redo** warn first if an object change is open. Save before shutdown. A restarted host has only its launch project and no session history. An open tab with other work keeps it and asks which version to use. An editor can then choose **Replace shared version** to bring the work back. A viewer can save it.

After a build, run `node --test test/studio-shared.test.ts` and `CHROME_PATH=/path/to/chrome node test/studio-shared-browser.ts`. The browser test uses three isolated contexts, a disconnected rotation, a concurrent deletion, recovery, per-author undo, a host restart and validated downloads.

## Manage a project

Choose **Generate** to [build a seeded layout](../../docs/layout.md) from the project models. **Add level** opens the result in a new tab. Use **Playtest** to explore it or **Undo** to remove it.

Each numbered tab holds a level. Select **＋ Level** for a blank island or **Copy level** to duplicate the active tab. Rename a level in the header. Use the arrows to change the order. **Set start** marks the initial level with a star. **Remove** deletes the active level. If it was the start, the next level takes its place, or the previous one at the end of the list. Keep at least one level.

For example, copy Sunrise Grove, rename the copy Moonlit Pass and choose **Set start**. Change the terrain in Moonlit Pass and switch back to Sunrise Grove. The terrain stays separate. Choose a pine and change its height with **Apply across project**. Both levels use the new height. Studio checks every level before it accepts a shared change. A model must have no copies in any level before removal.

**Save project** downloads `project.json` with one library for up to 16 levels. **Open** accepts either a project or an older standalone level. A standalone level becomes a one-tab project. Save a new project file to retain changes. Keep the source file as a backup. Studio checks both input and saved project size against 4 MiB. A level at the old limit may need a smaller model to leave space for project metadata.

## Scene appearance

Open **Scene appearance** in the Inspector. Try **East**, **Apricot dusk** and **Fireflies**. Each choice updates the active tab and supports Undo. **Restore daylight** removes the optional `appearance` field. Playtest, hosted matches and exported games use each destination's own settings. Older editors can open these files but drop the field on save.

Version 1 levels without this field retain the original west light, full shadows, clear sky and no particles. When present, the object requires all five fields. For example, use `{"sun":"east","shadows":"standard","fog":"dusk","particles":"fireflies","reduced":false}`. Choose a sun direction from `west`, `east`, `north` or `south`. Shadows support `standard` (1024²), `low` (512²) and `off`. Fog accepts `clear`, `mist` or `dusk`. Particles accept `none`, `snow` (240 flakes) or `fireflies` (80 sparks).

**Reduce effects** sets `reduced` to true for the level. It skips shadows and particles but retains the choices for later use. The browser's reduced-motion preference also suppresses particles when a scene loads. Only the renderer uses these settings.

## Shared environment

Open **Scene appearance** and select **Simulate environment**. The editor previews the first dawn. In **Playtest**, watch the day, season, phase and weather beside the score. With the defaults, each day lasts 400 ticks (20 seconds) and summer starts after 40 seconds. Compare [Before](../../docs/assets/environment-before.png) and [After](../../docs/assets/environment-after.png) in Chrome at 1340 × 870. Both show Sunrise Grove. The second uses the default calendar.

Each level can store this optional field in its JSON.

<!-- guide: fragment -->
```json
"environment": { "ticksPerDay": 400, "daysPerSeason": 2, "weatherTicks": 100, "seed": 42, "westWind": 3, "eastWind": -3 }
```

Use whole numbers for all six fields. Days take 4–1,000,000 ticks. Seasons take 1–1,000 days. Forecasts last 1–1,000,000 ticks. A seed from 0 to 4,294,967,295 selects clear sky, mist or snow and separate gusts in each half of the island. Consecutive forecasts can match. Set wind limits from −10 to 10 m/s for X below 10 and X at or above 10. Positive values blow east. Gusts use one third, two thirds or all of the signed limit.

Dawn, day, dusk and night each occupy a quarter of a day. Seasons cycle from spring through winter and tint the sun. Dawn and dusk override sun direction. The forecast and phase control fog. Snow replaces the selected particle effect during snowfall. Other forecasts use the selected effect. Wind moves particles. **Reduce effects** leaves the calendar and [gameplay events](../../docs/sdk-rules.md#environment) intact. Weather does not move players or NPCs. **Restore daylight** removes both optional fields.

The host keeps a calendar match across seat changes and pauses it while empty. A new player receives the current phase. Level entry, Retry and Restart start at tick zero. A win or loss freezes the phase. A project or game export stores the calendar configuration. To resume a match, save the game state separately and pass it back to the same rules. The Studio host keeps live state in memory only.

## Connect levels

**Playtest** starts on the active tab. The host starts on the starred tab. To try two levels, copy Sunrise Grove and return to the first tab. Use **Select** on a clear cell above a player start. In **Team exit**, choose **On contact**, the copy, and **Spawn 2**. Select **Add exit**. Test the route with the Up arrow. Either player can take the purple gate. Both arrive together, with player 1 at the selected spawn and player 2 at the other. Select the gate to change or remove it. Remove incoming exits before you delete their destination.

**After level win** requires the normal gems and objectives or a custom win. A win opens all such gates for the rest of the visit. Movement and physics continue, but custom rule actions stop. **On contact** skips this requirement. A loss blocks all gates. The host checks contact within 0.45 m after movement and outcomes. If both players enter different gates on one tick, player 1 decides. Only one transition occurs. A win on a level without exits ends the game.

A final win or loss shows a card with **Play again**. Either player can select it, also with the bottom face button of a gamepad. After a win the project starts again from its first level. After a loss both players return to the last checkpoint. A plain level without exits, a calendar or a quest has no **Retry** or **Restart** button, and nobody can reset it during play.

Each arrival sets the shared checkpoint. **Retry** returns both players to its spawn pair. **Restart** returns to the original start and clears participation flags. Restart takes priority over retry, then movement. No custom variables carry over. Each transition, retry or restart restores declared initial values, clears channel overrides, outcomes and collected gems, and resets objects and motion. Only participation flags survive transitions and retries. Returning through a cycle starts a fresh visit.

When the start has exits, a calendar or a quest, the local host keeps the current match in memory across seat changes. Empty rooms pause. A replacement takes the open seat and its public state. Private panel choices reset for that seat. There is no identity check or disk save. Either player can retry or restart. Use a matching host and editor. Older editors can discard exits.

## Reuse a prefab

Select a switch, enter `gate` under **Group** and choose **Apply to object**. Repeat for a door and pillar. Select any member, enter a prefab name such as `East gate` and choose **Save group**. This links the original group. An ungrouped selection creates a one-object prefab.

On another tab, choose **East gate** under **Prefabs**, click **Place prefab** and select a free cell. The first member in level object order lands there. Drag, rotate or **Duplicate** from any member to use it as the pivot. A duplicate retains the current orientation and overrides. **Detach** keeps the whole arrangement as an ordinary group. **Erase** removes the whole linked instance.

**Free channels** assigns one unused local channel per distinct source circuit on placement or duplication. It reserves channels used by objects and custom rules. Studio records each assignment as an override. If a template edit adds a circuit member, independent copies reuse the matching local channel or allocate a free one. A conflicting mapping rejects the edit. If all eight channels are busy, free one or select **Keep channels** to reuse the original numbers. Rules remain local to their level. A move or turn fails if it takes a rule source to another cell, even if another member lands on the old cell. A duplicate leaves the rules as they are.

Change a member’s scale or behaviour and choose **Apply override** for a local change or **Update template** for a change across levels. Only fields you change in the inspector take effect. An override stays explicit even if the template later has the same value. **Reset object** restores all template fields for that member, including its channel. Detach before you change group membership. Studio rejects the whole edit if any level has an invalid footprint. Undo and redo cover all affected tabs.

**Save project** retains up to 128 flat, uniquely named templates (1–48 characters). Project v1 stores them under `prefabs`. Each level’s optional `instances` links a group to a template by name and lists override keys in member order. Nested references are invalid. A template retains its models even after the last instance disappears. Use a matching Studio client and host. Older editors may discard links. **Export level** and **Export game** include the resolved objects without template metadata.

## Export a playable game

Choose the starred tab and use **Playtest** to check it. **Export game** downloads `game.tar` from the current project, including committed edits since the last save. It always uses the star, even if another tab is active. The browser adds the level locally. It sends no project or draft to the host.

For the same result from a saved project or standalone level, run this command in a checkout after `npm ci`. Choose a new output path.

<!-- guide: checkout -->
```sh
npm run export:studio -- project.json game.tar
```

Copy the archive to a machine with Node.js 24 or later and a WebGL 2 browser. No checkout, npm install or internet connection is necessary. Extract into a new directory and start the server there.

<!-- guide: export -->
```sh
mkdir game
tar -xf game.tar -C game
cd game
node start.mjs
```

Open the root page on local port 3185. Use WASD, arrows, touch or the left stick of a gamepad. Open a second tab for the other player. The server runs the same rules as **Join hosted match**, validates moves and owns both players and the result. Solo Playtest can adapt cooperative mechanics. Set `PORT` to change the local port. Press Ctrl+C to stop.

To [publish a private link](../../docs/deploy.md#publish-a-studio-game), keep the original archive and run `simwren publish --target friends --studio game.tar --json` from the registered directory with the matching SDK. Keep the receipt private.

For private invites and seat recovery, [deploy the archive with local Docker](../../docs/deploy.md#deploy-a-studio-export).

The archive contains the compiled SDK modules, Studio game rules, player, referenced models, Three.js and ws. It includes every level reachable through exits from the star. It excludes unlinked levels, unused models, editor controls, drafts and developer routes. Players can read the level, rules, embedded model data and public state. Check model metadata before release. Keep the supplied licence files and add any credits or licences for your own models. See the included README for paths.

If Studio reports an unknown asset, restore its library entry or remove its placements. If a runtime file is missing, extract a complete copy again. Rebuild the archive after SDK updates.

![Standalone Sunrise Grove player](../../docs/assets/export-player.png)

## Recover a draft

After a valid edit, level selection, Undo or Redo, check the footer for **Draft saved locally**. Studio saves the whole project and active level in this browser profile on this origin. It does not save uncommitted form fields, undo history or player progress. The key uses a SHA-256 hash of the validated original project. Identical projects share a draft. Changed files get separate drafts, even with the same filename.

Reload the tab or open the original file again after a crash. The original stays on screen until you choose **Recover draft**. On reload after a file import, the hosted project appears first and the footer identifies the imported draft. If the server project changed or the browser lost its tab history, reopen the original file or select **Other drafts** in the footer. **Discard draft** removes that local copy only. Autosave pauses until you decide. If you edit before that, the footer says **Edits not stored** and the browser asks before it closes the tab. It also asks after **Save project**, because Studio cannot tell if the download finished. Check that you have the file before you leave. Undo after **Open** or **Restore hosted project** keeps autosave paused. If the draft holds the work you return to, your next edit resumes it. Undo can reverse recovery. The draft then stays stored and on offer. An unreadable draft allows discard only.

**Other drafts** lists each stored draft that the open project does not lead to. For example, it appears after you replace `project.json` with its saved copy and restart the host. Each row shows the level name, whether you started a download of the draft, the time and the size. **Recover** opens the draft, and Undo returns to the project before it. **Discard** removes it. Studio asks first.

**Save project** starts a download and, when autosave is available, keeps a local copy marked **Download copy**. Verify the file before you discard that copy. **Export level** leaves the project draft intact. Studio never writes back to a file. Keep backups outside the browser.

If another tab changes the draft, save your work to a separate file before you reload. Studio checks each replacement or discard under a Web Lock. If storage fills up or a write stops, the previous complete copy remains. Studio never deletes a draft on its own. Each saved version that you open and save again leaves a copy. If the footer says that browser storage is full, discard old copies under **Other drafts**. Autosave then tries again. Use **Save project** if the footer reports a failure. Autosave needs local storage, Web Crypto and Web Locks in a secure context. Browser data cleanup can erase drafts. Drafts contain the full project in plain text. Use a trusted browser profile and origin. Wait for the save confirmation before you close or reopen a project. Reopening the same source cancels its queued writes in that tab.

## Edit an island

Use Node.js 24 or 26. Run `npm ci` in a fresh checkout, then `npm run start:studio`. Open the root page on port 3184 in a WebGL 2 browser. Edit Sunrise Grove or select **＋ Level** for a flat island with the current asset library.

1. Choose **Raise**, **Lower**, **Level** or **Smooth** and drag across the island. **Level** paints the height of the first point. **Smooth** uses the mean height of the four neighbours. A stroke changes each point at most once, and Raise and Lower use steps of 0.25 m. Set the brush to 1, 3 or 5 points with the buttons, **[** or **]**. One **Undo** removes the whole stroke. Escape cancels it before you release. Use **Grid** to show or hide the one-metre grid.
2. Choose a model in the asset library. Click or tap an empty point for each copy. Use **Select** to inspect an object. Change its dimensions or colour and choose **Apply across project**. The dimensions also set each collision box.
3. Choose **Gem** to add a collectible. Use **Spawn 1** and **Spawn 2** to place the player starts. Select **Move**, then an item and its destination. **Erase** removes an object or gem. Keep at least one gem unless the level has custom rules.
4. Select **Playtest** to try the current draft alone. Use WASD, arrow keys, the on-screen controls or the left stick of a gamepad. Follow the level rules, then press Escape or select **Exit play**. To test a co-op level, select **2 players**. Player 1 uses WASD, the left stick of a gamepad or the left buttons. Player 2 uses the arrow keys or the right buttons. **Panels** selects the player whose panels and quest choices you see. **Retry** and **Restart** reset both players.

The editor checks each change before it applies it. If a box overlaps another, move the two objects farther apart or reduce their dimensions. Keep starts and gems clear of obstacles and steep slopes. If a stroke makes the ground too steep, Studio restores the terrain and outlines the item in red. A valid level can still have an unreachable gem. Check the route from both starts.

## Edit objects and groups

Choose **Select** and drag a model or marker to a new cell. On a touch screen you can also use **Move** and tap the source and destination. In the Inspector, **90°** turns a model about its vertical axis. **Duplicate** waits for a destination. Each transform validates every affected footprint before it commits.

Set **Scale** and choose **Apply to object** to resize a single instance and its collider. To link several models, give each one the same **Group** name and apply the change to each. Use up to 24 letters, digits, underscores or hyphens. A move or quarter turn affects the group around the selected member. Duplicate makes an independent group. Scale, behaviour and erase affect only one member. Clear the group name to detach it. Groups affect edits only. **Apply across project** changes the underlying model dimensions.

## Connect a puzzle

Select **Playtest** in Sunrise Grove. Walk onto the blue S1 pad west of the first gem. The D1 crate disappears and L1 rises. Leave the pad and return to reverse the switch. Push the loose crate near the starts after it lands.

A change under **Transform** or **Behaviour** is saved when you choose **Apply to object**, select another cell or tool, download the project, or start a playtest. If the change is invalid, Studio says why and stays on the object. Repeat the action to discard the change. **Shared model** and **Team exit** changes need their own buttons. A download keeps them open and says that the file does not include them.

To build a new puzzle, place a crate and choose **Pressure trigger** under **Behaviour**. Set channel 2 and choose **Apply to object**. Give a second crate the **Door** behaviour on channel 2. Place a **Dynamic body** next to the trigger. Push the body onto T2 in Playtest to hold D2 open. The **Scene logic** list selects each device by role, channel and coordinates.

| Behaviour | Effect |
| --- | --- |
| Toggle switch (S) | Toggles when the first player steps on. Everyone must leave before the next toggle. |
| Pressure trigger (T) | Sends power while a player or grounded body overlaps it. |
| Door (D) | Opens if any switch or trigger on the same channel has power. Stays open while occupied. |
| Lift (L) | Rises at 2 m/s with power and descends without it. Carries players. |
| Objective | Touch it once as a team. The default win requires all objectives and gems. Custom rules decide the outcome when present. |
| Dynamic body | Push a box or ball. Set its initial drop height, gravity and bounce. A bounce of 0 stops at impact. A value of 1 preserves impact speed. |

The server advances the puzzle every 50 ms. Switches, triggers and lifts use plates with the model footprint. A ball replaces the model with a sphere whose diameter equals the shorter horizontal dimension. By default, a horizontal push moves a single body one player step and stops. Enable **Momentum and stacking** on each body that should coast or stack. A body blocks players even during a fall. Lifts cannot transport bodies. Hosted matches reserve both player positions against pushes, including before the first command. Solo Playtest reserves only your position. Keep routes clear and test the result in play.

## Generate a model locally

Choose **Generate model** in the asset library to preview an original vase. Select a glaze and compare triangle counts, texture dimensions and GLB bytes. The geometry option rebuilds the profile with 12 sides instead of 48. The texture option redraws the pattern at 64 × 64 instead of 256 × 256. Each change replaces the preview.

Expand **Use a custom or AI-generated profile** to load a JSON file up to 16 KiB. You can ask a model for a radial cross-section like this one. Verify the source and rights yourself before approval. Studio sends no project data or credentials.

<!-- guide: data -->
```json
{"source":"Example bowl","permissions":"CC0","profile":[[0,0],[0.25,0],[0.6,0.4],[0.55,0.4],[0,0.1]]}
```

Supply 3–128 consecutive points as `[radius,height]` pairs. Values must be between 0 and 4. Adjacent points must differ and cannot both have zero radius. The preview uses the same height limits as placement (0.5–8 units per unit of width). Maximum radius and total height must each reach 0.01. Both labels require 1–160 characters, with no control characters or blank labels.

**Approve and import** adds the reviewed model to the shared library. Select a cell to place it. **Undo** reverses one edit at a time. **Cancel** or Escape discards the preview. Manual **Import model** remains available separately.

The [local provider](pottery.ts) receives only the glaze and an abort signal. It needs no AI service, account or network access. Studio builds the GLB from validated profile points and the selected colour, then uses the manual glTF importer and project limits. Provider metadata and credentials stay out of exports. Do not send project files to another provider without explicit consent.

## Import animated models

Choose **Import model** and select a self-contained glTF 2.0 file (.glb or .gltf) up to 2 MiB. Export triangles with dense accessors and embedded buffers and PNG or JPEG textures. Studio retains materials and skins and loops the first animation clip unless the model supports the character controls below. The collider uses the initial dimensions and stays fixed as the skeleton moves. A wireframe orange box indicates that the browser could not decode a saved model.

Keep joints in the scene that uses their skin. The first clip must target nodes in the default scene. Other clips may target nodes in any validated scene. All placed glTF copies share a budget of 250,000 vertices, including secondary scenes.

**Character controls.** Import the original [robot](../../test/fixtures/robot.gltf) and place it on the map. Close **Panels** to reveal the pose controls. The controls affect all compatible placements in this viewport. Each exported player can try a different pose. A scene rebuild resets the preview. Poses never change hit tests in the game rules, scores or network data.

- Supply one clip each named idle, walk and run (case insensitive), 2–128 bones and a bone named `Hips`. Tracks must bind to the default scene and match their property widths. Missing clips, duplicate names or incompatible tracks leave the normal first-clip player in place.
- Set **Speed** from 0 (idle) through 1 (walk) to 2 (run). Adjacent clips share weight linearly, including facial morph weights. The slider controls the pose, not travel across the map.
- **Reach** requires the direct bone chain `Shoulder → Elbow → Hand`. The solver turns the elbow and shoulder toward a point above, ahead and to the right of the shoulder. It uses model axes and scales the offset by model height.
- **Ragdoll** starts a local gravity simulation at the current pose. It constrains joint distances and contacts the model's initial floor plane. It does not simulate collisions with other objects or joint angle limits. **Recover** blends back to the current animation over 0.4 seconds.


Use up to 32 images per file, each at most 2048 pixels per side and 4,194,304 pixels combined. External URLs, separate files, compressed geometry and sparse accessors are unsupported. The complete JSON export, including base64 data, must fit in 4 MiB.

## Import an OBJ model

Save this example as `pyramid.obj` and choose **Import model**. Select an empty point to place the pyramid. Choose another point to reuse the same model.

<!-- guide: data -->
```obj
v -1 0 -1
v 1 0 -1
v 1 0 1
v -1 0 1
v 0 2 0
f 1 2 3 4
f 2 1 5
f 3 2 5
f 4 3 5
f 1 4 5
```

Use a unique filename and a Y-up mesh of at most 512 KiB with triangles or convex faces. Studio derives the asset ID from the filename and assigns one colour. It embeds the triangles in the export and ignores external materials and textures. The box covers the full footprint, even where the pyramid narrows. Erase every copy before you choose **Remove unused asset**.

## Save and host a match

**Export level** downloads the active level and shared asset library as `level.json`. Save before you reload or close the tab. **Open** replaces all level tabs with the selected file. The standalone export omits exits and other levels. If its migration metadata would exceed 4 MiB, use **Save project** instead. **Restore hosted project** returns to the server’s copy. Undo and redo cover up to 30 edits.

**Join hosted match** uses the start level from the project or the standalone level that the server read at startup. Studio shows **Your draft is not hosted** while your project differs from it. All connected editors can read the complete hosted project. To play your export together, stop the sample server. From the checkout, run the command below with the path to the downloaded file (up to 4 MiB).

<!-- guide: checkout -->
```sh
npm run start:studio -- project.json
```

Open two fresh tabs on port 3184. Choose **Join hosted match** in each. The server assigns the two players, moves them every 50 ms and counts each gem once for the team. A change of players resets a match whose start has no exits, calendar or quest. Browser edits stay local.

The [viewport](viewport.ts) uses [the SDK predictor](../../docs/prediction.md) with [`blend`](display.ts) to smooth explorers, the NPC and moving objects between two ticks. The world appears about one tick late. The room still decides every position. Explorers turn toward their steps and swing their boots. They look at the camera until the first step and keep the last direction at rest. The browser's reduced-motion preference turns off the smoothing and the swing, and explorers turn at once. The viewport draws only while something moves or an effect or imported model runs.

See the [level format](../../docs/sdk-studio.md#studio-levels), [game rules](game.ts) and [test guide](../../docs/testing.md#studio).

## Player interface

Open **Player UI** on the active level. **Load sample** replaces the panel draft with a forest outpost. Choose **Desktop** or **Phone** to preview the same controls at different widths. The preview starts on the selected panel's page and uses initial rule values. **Reset** starts the preview from the menu with an empty inventory.

1. Select **Dialogue** in the panel list. Edit the prompt and the two button labels. Set **Give item** to the reward for each choice.
2. Select **Inventory**. Keep `{item}` in **Text** and select `item` for **Show when set**. The panel appears after a choice. The HUD counts team gems. For custom rules, insert a variable such as `{rule.count}` or select it as a visibility condition.
3. Choose **Apply**, then **Playtest**. Use Tab and Enter or tap **Talk to the ranger**. Choose a gift. The inventory shows the new item. Collapse **Panels** to see the map. Exit play and undo to revert the whole edit.
4. Use **Set start** if necessary, then **Export game**. Extract the archive and run `node start.mjs`. Open two tabs before either player chooses. Take different gifts and compare inventories.

The host validates each action and sends each player only their own current page and item. The level file lists all possible choices and rewards. Keep secrets out of panel text and game rules. See [panel fields and reset behavior](../../docs/sdk-studio.md#studio-player-panels).

## Quests

Open **Quests** on the level strip. Choose **Load sample**, **Apply quest**, then **Playtest**. Follow the lantern and plant the seed on the ridge. The journal shows the lantern and pine badge. Retry keeps both. Exit play and start a fresh playtest to try the brook and earn the willow badge instead.

- Write the first objective. Add a branch for each choice. Give each branch a unique ID, a parent (`start` or another ID), a button label and the next objective or ending. A branch without children ends the story. The quest is optional and leaves the level win condition intact.
- To lock a choice until a switch fires, use **Rules** to set a boolean on activation. Select that variable under **Prerequisite**. A false or zero value disables the button. **Apply quest** reports missing references and branches outside the tree rooted at `start`. It cannot prove that players can trigger a rule on the map.
- Enter a reward name to grant a collectible once per quest and owner. Leave it blank for no reward. **Individual** keeps each seat's path and collection private. **Shared** gives everyone the same path and collection. The lowest slot wins simultaneous choices.
- Apply records one undo step. Save the project or export the game to keep the quest definition. [Quest state and saves](../../docs/sdk-studio.md#studio-quests) describes the separate host journal.

## Level rules

Choose **Rules** for the active level. Each rule listens to one **Source**. A switch, pressure trigger or objective shows its X, Z coordinates. **On** means activation. Switches and triggers also support **Off**. The other sources need no object with a role:

| Source | Fires |
| --- | --- |
| All gems | When the team has every gem. Studio writes the current number of gems, so select it again after you add a gem. |
| Gems | When the team has the number of gems that you enter. |
| Caught by the NPC | When the NPC comes within 0.75 m of a player. It fires again after all players get away. An obstacle or a corner of the map can keep a player out of reach. |
| Timer | Once, after the number of seconds that you enter. The time starts when the first player joins the level. |

For example, use **All gems** with **win**, and **Caught by the NPC** and **Timer** with **loss**. The score line shows the gems and the time to the next timer if a rule uses them. Studio refuses to erase a gem, the NPC or a source object while a rule needs it, and names the rule.

All conditions must match. Actions run in order. Channel writes persist until another action changes them. **Set** accepts a matching integer or boolean. **Add** accepts integers only.

**Duplicate** appends a copy. Use the arrows to change execution order. Gem, NPC and timer rules always run after the others. Rename a variable to update its references. Remove references before you delete a variable, change its type or move a source. **Apply rules** records one undo step. **Cancel** or Escape discards the draft. Custom rules replace the default goal, so include an outcome. To restore the default, keep at least one gem and delete all rules and variables.

### Make a two-switch puzzle

1. Choose **＋ Level** and **Set start**. Place crates at (9, 10) and (9, 8). For each crate choose **Toggle switch** and **Apply to object**.
2. Open **Rules**. Add an integer variable named `count` with initial value 0.
3. Choose **+ Rule**. For the first switch, select **On** and change **Outcome** to **Add** with amount 1. Duplicate the rule for **Off** with amount −1.
4. Repeat both rules for the second switch. Place all four updates before any outcome.
5. Add a rule for the first switch **On**. Choose **+ Equals**, set `count` to 2 in the condition and leave **Outcome** at **win**. Duplicate this rule and select the second switch.
6. Choose **Apply rules**, then **Playtest**. Hold Up. The inspector shows `count` rise to 2 and the last six rule matches, newest first. Rule 6 wins. Exit and restart to reset the values and history.

Only local Playtest records this history. The standalone player still receives the public game state, including variable values. See the [rule limits and execution order](../../docs/sdk-studio.md#custom-studio-rules).

## Two-switch puzzle

From the repository root, export the [example](two-switch.ts) and launch it.

<!-- guide: checkout -->
```sh
node --input-type=module -e 'import { puzzle } from "./examples/studio/two-switch.ts"; console.log(JSON.stringify(puzzle))' > puzzle.json
npm run start:studio -- puzzle.json
```

Move both players east to the switches. The second activation opens the door and wins if the first switch is still on. Switches can activate in either order or on the same tick. Choose **Rules** to edit this example. Studio preserves them through project and level exports. A custom outcome ends play. The score shows **Level complete!** or **Level failed**.

## Momentum yard

![The sliding crate, striped ball and three stacked boxes in Playtest](../../docs/assets/studio-110-yard.png)

Export the [five-body example](momentum.ts) from the repository root and start Studio.

<!-- guide: checkout -->
```sh
node --input-type=module -e 'import { momentum } from "./examples/studio/momentum.ts"; console.log(JSON.stringify(momentum))' > momentum.json
npm run start:studio -- momentum.json
```

Select **Playtest**. The 2 kg crate slides from X 4 to about 8.29. The ball rolls east, rebounds off the boundary and stops near X 15.5. Two boxes fall from opposite sides onto a third at X 8, Z 5. Their bases settle at 0, 1 and 2 m. Stop play, select a body in **Scene logic**, change its mass or initial impulse and choose **Apply to object**. Replay to compare. Clear **Momentum and stacking** to restore direct pushes.

Initial speed on each world axis equals impulse divided by mass. A player push adds up to 5 N·s per contacted axis in the push direction, with a 5 m/s target limit. The player waits for clearance. Ground contact reduces speed by friction × gravity × 0.05 each tick. Zero friction allows continuous motion. The ball band turns with distance travelled.

This is a puzzle model. Each tick sweeps X then Z in placement order and applies bounce on blocked axes. Players, scenery, closed doors, lifts and direct-push bodies block the full column. Momentum bodies can pass above each other and use the highest overlapping support below them. The simulation resolves falls from bottom to top. Even a partial footprint can support a stack. There is no tipping, spin transfer or chain push. Place bodies on separate footprints at edit time.

### Replay and cost

Run `npm run build` and `CHROME_PATH=/path/to/chrome node test/studio-momentum.ts`. The [benchmark](../../test/studio-momentum.ts) compares each Node state with a fresh Chrome replay. The [room test](../../test/studio-momentum.test.ts) queues the same commands in the live match and checks each snapshot against a JSON round trip. Slot one moves east for eight ticks then idles. Slot two idles throughout.

On Linux with Node 26.15.1 and headless Chrome 156.0.8078.47, all 240 states matched. The stack stayed fixed for the last 200 ticks. With five dynamic bodies and two players, the largest JSON state was 619 bytes. Mean simulation time was 5.8 µs/tick in Node and 5.1 µs/tick in Chrome over 100 traces after ten warmups. This includes one reset per trace and excludes rendering, transport and JSON conversion. Timings vary with host load.

[Lantern Yard](../lantern-yard/game.ts) uses deterministic Rapier 0.21.0. It restores and saves solver contacts each tick for replay. On the same machine its six crates and two idle players took 211 µs/tick over 240 steps after 20 warmups. The last full JSON state used 23,450 bytes. Only transforms go to its clients. This is a different scene and tick rate. Studio also runs solo rules in the browser. Reuse there would require browser snapshot encoding, asynchronous initialization and distribution of the 4,372,012-byte uncompressed JS module with embedded WebAssembly. The small Studio model keeps replay state in plain JSON and needs no extra browser or standalone dependency.

## Joints and breaks

![A hinged crate and its two cyan attachment points](../../docs/assets/studio-111-after.png)

Select a **Dynamic body** and choose a **Joint**. Use a static object as the anchor. **Apply to object** draws a bar with a cyan pin at each end. The bar shows the connection. Only the body and anchor block movement. Give both objects the same **Group** to move, turn or duplicate them together. Include both in a prefab. Studio rejects edits that leave an empty anchor cell. To remove a support alone, first change the joint to **Free body**.

Try these setups on a flat level. Use a crate at X 8 Z 12 beside the first start and a static crate at X 8 Z 10. Walk west.

- **Hinged gate** — Set the swing to 60° and rest height to 0. A push across the arm turns the box about the post. The host projects the impulse onto the tangent, checks the rotated box along the arc and damps angular speed by 6% per tick. Bounce controls rebound at obstacles and angle limits. A broken hinge releases a momentum body at its last angle. Its later linear sweep uses the enclosing rectangle, but follows the turned box past a neighbour that the rectangle already covers, such as its own post.
- **Suspended platform** — Set rest height to 0.25 m and max drop to 0.15 m. The deck descends under a rider and returns on a damped vertical spring. Each rider adds 1 kg. A higher post reduces cable tension. Each tick compares the weight impulse divided by the vertical fraction of the cable length with the threshold. At 2 N·s the default crate supports itself but drops to the ground with a rider. The deck still carries the rider.
- **Free body** — Set **Shatter body** to 5 N·s. A player contact supplies a 5 N·s break test per axis. The first push destroys the obstacle. The next step can pass through. A lower threshold can also cause a break on landing. The host tests mass times impact speed on landing and on a blocked momentum axis.

Leave the threshold blank to disable breaks. Each break occurs once per attempt. Up to eight simultaneous bursts show four harmless fragments each for 15 simulation ticks. Retry, restart or re-entry restores intact objects and clears the fragments. For a standalone level, stop and start Playtest again.

## NPC routes

Select **Place NPC** under **Gameplay**, then click a clear cell. Repeat to move the purple explorer. Each level supports one NPC. Choose **Patrol** and select **＋ Waypoint**. Click each stop in order, then **Select**. Click a coordinate in the Inspector and choose a new cell to move that stop. Use **×** to delete it. **Remove NPC** also removes its stops.

The teal line shows the patrol loop back to the start with doors closed. Red lines mark unreachable segments. The Inspector lists their destinations, including **home** for the return trip. Compare [Before](../../docs/assets/navigation-before.png) and [After](../../docs/assets/navigation-after.png) in Chrome at 1340 × 870. The second view adds an NPC and four stops to Sunrise Grove. The third stop lies inside a crate.

The optional level field `npc` holds a start, behaviour and up to 16 waypoints. All coordinates use integer cells (X 1–19, Z 1–15). For example, add this field to Sunrise Grove.

<!-- guide: fragment -->
```json
"npc": { "x": 8, "z": 10, "behaviour": "patrol", "waypoints": [{ "x": 5, "z": 5 }, { "x": 12, "z": 5 }] }
```

- **Idle** stays at the start. **Patrol** loops through the stops and back home. An empty patrol waits.
- **Chase** targets the nearest joined player's rounded cell within the grid. The lower slot wins ties. Without a target or route the NPC waits.
- Each 50 ms tick, the host checks the current target after physics and door updates. It searches at most 285 grid cells plus the current position and moves at most 0.25 m. It retries blocked routes each tick. Clients draw the snapshot. Retry resets the NPC.
- Routes follow four directions and use the player footprint and terrain slope limit. Props and lifts block travel. The search uses conservative rectangular bounds for balls and rotated bodies. Pushes, slides and swinging gates respect the NPC footprint. The NPC can hold an open door until it clears the doorway. It cannot push objects, collect gems, trigger plates or use exits.

## NPC behaviour trees

Place an NPC and choose **Behaviour tree**. Compare [Before](../../docs/assets/128-before.png) and [After](../../docs/assets/128-after.png) in Chrome at 1340 × 870. Both views use the same Sunrise Grove patrol. The second view scrolls the Inspector to the NPC and selects the tree.

Use **＋ Branch**, **Up** and **Delete** to build a priority selector with 1–8 ordered sequences. Each sequence checks a sense and an attitude, chooses a target, performs an action and adjusts the target's relationship. For example, set the first branch's **Score change** to 1. A red player starts at −2. After two visible ticks the score reaches zero and that branch no longer follows them.

- **Sight** and **Hearing** use whole metres (0–25, zero disables the sense). Each tick after physics, the NPC samples both joined players in the horizontal plane. Sight works in all directions. A ray that touches a navigation obstacle blocks sight, including closed doors and current body bounds. Height and terrain do not affect sight. Footsteps require actual horizontal movement and pass through obstacles.
- **Memory** retains each last seen or heard position for 0–200 further ticks. Memory branches only match lost contacts. The nearest matching contact wins, with player 1 first on ties. **Follow** routes to its rounded cell. **Wait** holds position. **Patrol** resumes the waypoint loop.
- Assign red or blue to each slot. The faction attitude sets its initial personal score. Negative means hostile, zero means neutral and positive means friendly. Each match adds **Score change** to that player's score for the next tick. Scores and changes use integers from −10 to 10. Scores saturate at the limits. Retry or level entry resets memory and scores.
- **Checks / tick** limits branch checks to 1–8. The first match wins. If the budget runs out before the next branch, the NPC waits. If all branches fail, it patrols. Each tick starts at branch 1. Playtest shows the branch, action, target, check count and scores. Snapshots store these in `npc.decision` with a one-based branch number (or `budget` or `fallback`) and a zero-based target slot or `null`.

Set `npc.behaviour` to `"tree"` and supply `npc.tree` in level JSON. Other modes retain the optional tree for later edits. Use the same editor and host version. Older versions reject tree mode and can discard inactive trees.

<!-- guide: data -->
```json
{
  "sight": 8, "hearing": 4, "memory": 30, "budget": 4,
  "factions": ["red", "blue"], "red": -2, "blue": 2,
  "branches": [
    { "sense": "sight", "attitude": "hostile", "action": "follow", "change": 0 },
    { "sense": "hearing", "attitude": "any", "action": "follow", "change": 0 },
    { "sense": "memory", "attitude": "hostile", "action": "follow", "change": 0 }
  ]
}
```


## Check routes

Select **Check routes** in the Inspector. Studio checks each spawn separately, then allows both players to move. Red outlines mark unreachable required cells, locked doors and one-shot objectives that can trap the team. The check runs in a dedicated worker. The next editor refresh cancels it and clears the report. The report lists blockers under each affected spawn or team. Compare [Before](../../docs/assets/routes-before.png) and [After](../../docs/assets/routes-after.png) on the same synthetic locked crossing in Chrome at 1340 × 870.

For CI, run this command from the checkout root with a level or project export.

<!-- guide: checkout -->
```sh
node examples/studio/check-routes.ts project.json 4000
```

For a level with exits, a solution must reach another level. A contact exit can bypass the ordinary goal. Open gates still require a player to reach them. Replay these frames with `projectGame({ ...project, start: id })` and check the checkpoint level. The report checks each level from its own initial state. It does not prove that a route through the whole project exists.

The optional limit is 1–50000 simulated ticks per search (default 4000, Inspector 1200). For levels with dynamic bodies, `tickLimit` also caps each search at 500,000 divided by the product of body count and object count, rounded down. The JSON `reports` array contains one entry per level ID. Exit 0 means every level has a solution and the search found no trap. Exit 1 means an impossible or unknown level or a witnessed trap. Exit 2 returns an `error` for invalid input.

- **solved** means at least one route won. For a level without exits, replay its `frames` from the initial state with `simulate(createGame(level), frames)`. Each frame has two commands in slot order. Slots are zero-based in JSON. The server game keeps the idle player's body in the world. The search tries four-tick runs, waits, independent moves and simultaneous moves in the same direction. It checks every intermediate tick with the actual movement, push, lift and rule code.
- **impossible** requires a proof. The checker floods an optimistic 1/16 m grid from the permitted starts. It removes only squares wholly outside the playable area or wholly inside a forbidden footprint. Static walls count only on flat maps without lifts or low steps. Movable bodies may activate any trigger, but cannot cross an unpowered closed door. The checker repeatedly admits reachable switches, triggers and possible rule writes until no more channels can activate. It ignores variable tests and negative conditions. A disconnected gem or objective blocks the default win. Custom rules replace those requirements with a reachable win event. The checker assumes that a gem, NPC or timer event can always fire, so such a win is never impossible. See `locks`, `blocked` and each route's slot list. An unused locked door alone does not fail a level.
- **unknown** means no proof or winning replay within the search limits. The search prioritizes nearby inactive targets and can miss narrow passages, precise timing and other command sequences. It does not certify freedom from softlocks. A route's optional `trap.frames` reproduces a nonterminal state where all possible win events were one-shot objectives and have already fired. A solvable level can still have a trap.

The [fixtures](../../test/studio-routes.test.ts) cover each outcome. These checks use Studio's current rules and no exploratory bots.

## Compare and merge Git revisions

Use Node 24+ from the game repository root. The examples below assume a Simwren checkout in the current directory. Otherwise set `tool` to the absolute path of the same script in that checkout. Use a trusted local Git repository. The tool writes only to standard output. Redirect to a **new** file each time. A shell can truncate an existing file before Node starts.

<!-- guide: privileged -->
```sh
tool=examples/studio/history.ts
node "$tool" format download.json > grove.json
git add grove.json
git commit -m "Track the grove"
```

Open the formatted project in Studio on each branch. Format each new download before commit. The formatter uses the Studio schema and omits unsupported metadata. It retains meaningful order and assigns a stable `objectId` to each new placement. Moves retain IDs. Duplicates get their own IDs at the next format. Near the 4 MiB limit, the formatter uses compact JSON if indentation would exceed the limit. Older versions of Studio can strip IDs.

<!-- guide: privileged -->
```sh
left=$(git rev-parse main)
right=$(git rev-parse orchard)
node "$tool" diff grove.json "$left" "$right" > review.html
base=$(git merge-base "$left" "$right")
node "$tool" merge grove.json "$base" "$left" "$right" > candidate.json
```

Use the same repository-relative file path in both commits. The offline report compares overhead maps and changed fields, including rule sets and asset geometry hashes. It can contain private project text. Keep it with the source. The tool does not check out branches, stage changes or alter the Git index.

The merge matches levels and assets by ID. It matches placements by ID within a level. Separate scene fields merge independently. Competing changes to an asset, placement, rule set or ordered list require a choice. A shared new group name can require a choice for the entire scene. A reorder or missing placement IDs can require a choice for the entire collection. Resolve manually, or append `--ours` (main above) or `--theirs` (orchard) to select that side for **all** conflicts. Invalid references, collisions and broken rules still fail validation. A failed command gives no candidate. Reopen and play a successful candidate in Studio before replacing the original and committing it.

Run `node --test test/studio-history.test.ts` and `npm run build && CHROME_PATH=/usr/bin/google-chrome node test/history-browser.ts` in the SDK checkout.
