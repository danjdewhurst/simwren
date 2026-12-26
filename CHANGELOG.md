# Changelog

Release Please prepares entries from commit messages. Dates refer to release preparation in UTC. See the [release guide](docs/release.md) for compatibility rules, publication and recovery.

## [0.3.1](https://github.com/danjdewhurst/simwren/compare/v0.3.0...v0.3.1) (2026-12-25)

### Upgrade

This patch has five changes that the [version policy](docs/release.md#version-policy) calls breaking. They needed a minor release. If one of them affects your game, follow these steps from 0.3.0.

- **Circle movement.** `slide` from `simwren/physics` moves a circle back to exact contact with a wall. A 0.3.0 trace of a game that calls `slide` can stop with `divergence`, although the rules are the same. Change `rulesRevision` and record the trace again.
- **Player names.** A room message can have the new field `names`. A custom client from `simwren/rooms` 0.3.0 closes with code 4002 when a player gives a name. Build the client again with 0.3.1, restart the host and reload the open tabs.
- **Leave an open roster.** `leave` from a guest now frees only the seat of that guest, and the match continues. Only the first seat can end the match for everyone.
- **Removed players.** `RoomClose` has the new member `"removed"`, for close code 4014. Add a case to each `switch` that must handle every member.
- **Level rules.** `handler.on` in the `Rules` type of `simwren/level3d` can be an event without a cell. Check `"x" in handler.on` before you read the cell. A 0.3.0 host refuses a level with the new events.


### Features

* **audio:** play short tones without sound files ([4c84ae0](https://github.com/danjdewhurst/simwren/commit/4c84ae011b380f8bf4cda86cd1af577d62392831))
* **audio:** turn tones on and off with one sound button ([6839e61](https://github.com/danjdewhurst/simwren/commit/6839e612d6054ffb6c498bfe457904f920503e0a))
* **burrowbound:** walk while a direction is held ([62d60c3](https://github.com/danjdewhurst/simwren/commit/62d60c39be882937de971e18f4587f78014022cf))
* **burrow:** walk while a direction is held ([e6ed357](https://github.com/danjdewhurst/simwren/commit/e6ed3577a94d2a0579f536b69edd8bef9e97c3e7))
* **cli:** answer version and help forms, name the wrong word and print the address ([f26223b](https://github.com/danjdewhurst/simwren/commit/f26223bf353f2303624d0b73291bc9a1fe8b3c6a))
* **cli:** capture any recorded tick and player ([d63c3ad](https://github.com/danjdewhurst/simwren/commit/d63c3adab8d0058911dd8cf74fa0e294d1a205cd))
* **client:** let a player practise with bots ([991de5d](https://github.com/danjdewhurst/simwren/commit/991de5d5786a23f3a93e7166f437599fee17d178))
* **cli:** let client.ts import the game's own modules ([4c2d160](https://github.com/danjdewhurst/simwren/commit/4c2d1602db096e8808c52b5ef5dcd7803c40d73f))
* **cli:** name the line of a compile error and the field that changed on replay ([d9925c0](https://github.com/danjdewhurst/simwren/commit/d9925c0fe9f693578fb6724c645dd269d59726f9))
* **cli:** warn about browser imports that the page cannot load ([89b7be5](https://github.com/danjdewhurst/simwren/commit/89b7be5c92de285cc7391bd8a9f7fa9069c02fbe))
* compress text assets in the game host ([fdc08fa](https://github.com/danjdewhurst/simwren/commit/fdc08fa12805e7f74eba6a3b9cc3f5606ab3e972))
* **deploy:** keep player saves in a Docker volume with --data ([81a1064](https://github.com/danjdewhurst/simwren/commit/81a10643a249b8a7d07865a6ef716ed5d44c5758))
* **deploy:** write a folder that runs without Docker with --output ([96b3ec0](https://github.com/danjdewhurst/simwren/commit/96b3ec0e375aba0e3060564a00755f1c2d3e7854))
* **dev:** keep the match after an edit ([fb77ad2](https://github.com/danjdewhurst/simwren/commit/fb77ad2a7374ffc11b3a0e982e8bcfe2608538fe))
* **dev:** keep the seat of a tab after a reload ([1b797a6](https://github.com/danjdewhurst/simwren/commit/1b797a685a7eeb5acfba742e7e2611c6c0f5d302))
* **dev:** open the current live match in the replay debugger ([f53e567](https://github.com/danjdewhurst/simwren/commit/f53e567414ca1ddb155326042473d8a5225c5425))
* **dev:** play the empty seats with the project's bots ([e946448](https://github.com/danjdewhurst/simwren/commit/e946448eed700651ba25d0270c978742303cf550))
* **dev:** play with a network delay ([04ef224](https://github.com/danjdewhurst/simwren/commit/04ef22473c1ab82233630c51bf98485ca17a574c))
* **dev:** show every seat on one page ([04a7adb](https://github.com/danjdewhurst/simwren/commit/04a7adb1726aad1687ba55157ccf725251b65b42))
* **dev:** show the browser error when the client fails ([4421783](https://github.com/danjdewhurst/simwren/commit/4421783e29adaf1c7654b8c9f6e75e18d4eb7b53))
* **dev:** show the traffic of each player ([6265208](https://github.com/danjdewhurst/simwren/commit/6265208d8ca3765a2b168f89ae7173ae09238fe3))
* **examples:** add Foggy Pane, a drawing and guessing game ([73e4a58](https://github.com/danjdewhurst/simwren/commit/73e4a58704b694b3966a8bb372488a7c92b1df7a))
* **examples:** add Harbour Run, a boat race for two players ([25f37bc](https://github.com/danjdewhurst/simwren/commit/25f37bc8ef8bb244721c3e13ed04d43256501dce))
* **examples:** add Lantern Leap, a platform game for one or two players ([0a1b000](https://github.com/danjdewhurst/simwren/commit/0a1b00037f70553d81519183c94e057b80201833))
* **examples:** add Paint the Quay, a party game for up to eight players ([4bc3439](https://github.com/danjdewhurst/simwren/commit/4bc3439786351e475533f49d98608f66e12750c6))
* **examples:** glide between tiles in Burrow Run and Burrowbound ([5e216db](https://github.com/danjdewhurst/simwren/commit/5e216db546e53a1326c7219476643181f1cc928b))
* **examples:** show the name of the rival in four games ([3900cff](https://github.com/danjdewhurst/simwren/commit/3900cff8a0b1dc4a193a1bf18b9d29cfcd32ceae))
* **examples:** turn Lantern Yard into a ball game with a score and a winner ([57bf961](https://github.com/danjdewhurst/simwren/commit/57bf961773d2b03e7b1130bf38854eb489218817))
* **fuzz:** try commands that the project lists and count the accepted ones ([cd64774](https://github.com/danjdewhurst/simwren/commit/cd647740e26e6b452bd6f19c490967b58855f22e))
* **input:** declare a command shape once ([88c26d1](https://github.com/danjdewhurst/simwren/commit/88c26d1b12af1efc088ce348c358715beff595ac))
* **input:** declare text fields and games with several commands ([c993365](https://github.com/danjdewhurst/simwren/commit/c993365d1c2a9e7882e39dfb619c7ead6db3e998))
* **level:** find a route with custom steps ([fb46e0b](https://github.com/danjdewhurst/simwren/commit/fb46e0b69db73781da7f31d995c8b2ea29aab6fa))
* **lobby:** show in the tab title that the match has started ([57941be](https://github.com/danjdewhurst/simwren/commit/57941be1fa622371564bc91689d0d014aefa3de1))
* **rooms:** accept entity deltas in the standard lobby ([79b96dd](https://github.com/danjdewhurst/simwren/commit/79b96dd25ac199cd79cd4f88116b9c0db4da3106))
* **rooms:** let each player leave an open roster ([97adfa3](https://github.com/danjdewhurst/simwren/commit/97adfa37b115d84ab025df87a6700fb2182ac3cd))
* **rooms:** let players give a name in private rooms ([cad86cb](https://github.com/danjdewhurst/simwren/commit/cad86cbb0221da32a2e04c0e3935afd00b525000))
* **rooms:** let the creator of an open roster remove a player ([b2f4a1c](https://github.com/danjdewhurst/simwren/commit/b2f4a1c81dda5b87dfca6afc566365631c9e3771))
* **rooms:** play on a phone in the same network with --address ([6b3c833](https://github.com/danjdewhurst/simwren/commit/6b3c83352ee8dda4c9195643281adf0cb6429cb7))
* **rooms:** play seven more examples by invite link ([9934823](https://github.com/danjdewhurst/simwren/commit/9934823c07036b3f498a7a17d6941b91a1542334))
* **rooms:** share an invite as a link ([d05d093](https://github.com/danjdewhurst/simwren/commit/d05d0933685960819b168cbcf941596c7708256c))
* **rooms:** show how many players are here and who dropped ([23501d8](https://github.com/danjdewhurst/simwren/commit/23501d8fde2d752cc5f766543637f790b61a06b6))
* **studio:** draw movement at the display rate and animate the explorers ([8d19212](https://github.com/danjdewhurst/simwren/commit/8d19212be0e96bce4cd31948396d7f10c33fd651))
* **studio:** let an agent build a whole level over MCP ([d2d0d83](https://github.com/danjdewhurst/simwren/commit/d2d0d83e7d76e0d436d8230f8d47ecf2de01ec43))
* **studio:** let level rules react to gems, a caught player and a timer ([bd79501](https://github.com/danjdewhurst/simwren/commit/bd79501c17104eb6c8a765a6e698ce7c0dfa8e1b))
* **studio:** paint terrain with a brush ([0888ab6](https://github.com/danjdewhurst/simwren/commit/0888ab68652b2af73ba91e36d5ef148b8ac1490c))
* **studio:** playtest both players on one computer ([0b38426](https://github.com/danjdewhurst/simwren/commit/0b38426e71f84eb727d84510b541bd0a521b1db5))
* **testing:** show when a recorded value changed ([4c94339](https://github.com/danjdewhurst/simwren/commit/4c943395df738ae84a89ac53254a4637e57196a0))
* **testing:** sweep a project's bots across many seeds ([79a45a5](https://github.com/danjdewhurst/simwren/commit/79a45a5234d6ba568fc6019b8df9c2f2cae7eb5e))
* **thornwall:** show the time to the next wave and the beetles left ([60517f2](https://github.com/danjdewhurst/simwren/commit/60517f2f3596545eef54e4129c5d200f7d3dd43f))
* **tide-call:** play a rematch in the same room ([96648cd](https://github.com/danjdewhurst/simwren/commit/96648cd92ba08dc2069fa0a1b91b999d12e15eb3))
* **ui:** add bindMovement for held keys, touch buttons and a gamepad stick ([04c6ceb](https://github.com/danjdewhurst/simwren/commit/04c6ceb922548917bce8fea039c7d52ea5e5e4da))
* **ui:** add bindTiles for pointer, touch and keyboard tile selection ([24924ac](https://github.com/danjdewhurst/simwren/commit/24924ac3b2034988924d9bb26e853a416e022319))
* **ui:** add observeCanvas for canvas size and pixel ratio ([a7ac511](https://github.com/danjdewhurst/simwren/commit/a7ac51182fe71427b353f0ae73571e2611724760))
* **ui:** bind controls to physical keys ([1f49e0d](https://github.com/danjdewhurst/simwren/commit/1f49e0dd6ef814120c36d7479f3ae9ac6ce7bcd2))
* **ui:** turn and zoom a 3D camera with bindLook ([aef7a04](https://github.com/danjdewhurst/simwren/commit/aef7a0448d20cc47858f3435b47d5573d11b4ea3))


### Bug Fixes

* **audio:** keep quiet tones from rising ([19a3ba8](https://github.com/danjdewhurst/simwren/commit/19a3ba8d6c22a2e8a8477d93e79eb880e5641852))
* **build:** keep the commands of a checkout executable ([172ce46](https://github.com/danjdewhurst/simwren/commit/172ce46060297f2c521d27da9945a51de5075e55))
* **burrowbound:** tell a fallen player to wait for help ([2144258](https://github.com/danjdewhurst/simwren/commit/21442583665ed795d39a17d406850a207308928d))
* **castle-crash:** give both players a fair round ([32831f4](https://github.com/danjdewhurst/simwren/commit/32831f4e23b1d4bf9670febeb80d74a551b9ba95))
* **castle-crash:** keep the camera still with reduced motion ([0f43cce](https://github.com/danjdewhurst/simwren/commit/0f43ccebc4660a79bc461ecff9492b87422705bb))
* **cli:** draw recorded views without starting a room ([3c5d887](https://github.com/danjdewhurst/simwren/commit/3c5d887328834f93fe5e2227c711e12767046b39))
* **cli:** end dev and rooms after a stop signal when project code keeps a timer open ([304a4e5](https://github.com/danjdewhurst/simwren/commit/304a4e56c7d934479bc55361e406164087663f4b))
* **client:** close before the draw error report ([9bc8160](https://github.com/danjdewhurst/simwren/commit/9bc816029f3bcea9c20f6ef4f5342756e7d17f40))
* **client:** report the real error when a draw callback throws ([0403077](https://github.com/danjdewhurst/simwren/commit/0403077327e403b698fab5c2eb0789dd2af6e037))
* **cli:** keep the reason when a recorded screenshot is refused ([ae4c037](https://github.com/danjdewhurst/simwren/commit/ae4c0376ff7185977b80f6765992f6300a3a6cad))
* **cli:** let a fixed rule pass a retest of its fuzz trace ([53bc714](https://github.com/danjdewhurst/simwren/commit/53bc714991a8cf0b9f5a9fcfd81b6c2b93490bce))
* **cli:** limit and escape every project diagnostic ([d18803e](https://github.com/danjdewhurst/simwren/commit/d18803ee6a876ac247a9b6b016fdd2a305a0ed9f))
* **cli:** name the tick and refused command, and save the trace of every failed match ([fbc463b](https://github.com/danjdewhurst/simwren/commit/fbc463b51d79e561a650b20167ded7008ce95165))
* **cli:** show the real error when project code fails ([fb32321](https://github.com/danjdewhurst/simwren/commit/fb32321e5bc1af3f1c3b36140ed18a1d5ad9bb18))
* **cli:** stay silent about imports that the check cannot judge ([b55633d](https://github.com/danjdewhurst/simwren/commit/b55633dbb26a0547ad05e32afc56c3d591662d5b))
* **cli:** tell the author to import the .ts file ([ed0784e](https://github.com/danjdewhurst/simwren/commit/ed0784ee52cdf27250aeb15cf9a6fb30498075ba))
* **create:** keep player saves out of Git in a new project ([a718a6c](https://github.com/danjdewhurst/simwren/commit/a718a6c48ed3fa3bba45eb6890a91c77e8624781))
* **create:** keep the compiler error visible when an export fails ([c5fff89](https://github.com/danjdewhurst/simwren/commit/c5fff89ca34d4a7ee010cbc0ef8e6666b2f060a3))
* **deploy:** accept games with partial snapshots in the startup check ([c9bfe25](https://github.com/danjdewhurst/simwren/commit/c9bfe257c0344a117a0b41baef6e3063aba90599))
* **deploy:** fail early when the player save store cannot open ([6b4668e](https://github.com/danjdewhurst/simwren/commit/6b4668eaa1541a406d2b26a6fc311b69c50851c0))
* **deploy:** keep preloads out of the import check ([41bfd14](https://github.com/danjdewhurst/simwren/commit/41bfd14bc0d1b4f590ed91b5f44690b6eddbddde))
* **deploy:** stage every rule module of a game ([84a5a66](https://github.com/danjdewhurst/simwren/commit/84a5a666e025c0d7a09f42dffde67001c2665cab))
* **dev:** keep a late replay result off a newly opened trace ([eb02c28](https://github.com/danjdewhurst/simwren/commit/eb02c28d3092c52a98390c977ea8da1845ae6201))
* **dev:** keep bot views typed and tests independent of frame batches ([4c0cf9a](https://github.com/danjdewhurst/simwren/commit/4c0cf9ad898faf4ee809934a05fde1c45228262d))
* **dev:** keep the seat of a page that plays with a practice bot ([a38a523](https://github.com/danjdewhurst/simwren/commit/a38a523df2ae2488076f5808953d4c6a99602bc5))
* **dev:** mark a state field that only the current rules have in the replay debugger ([ca92409](https://github.com/danjdewhurst/simwren/commit/ca924092e5c33162781c31b6f261b1c0771257de))
* **dev:** rebuild after every save in subdirectories on Linux ([37de163](https://github.com/danjdewhurst/simwren/commit/37de163004c2bcc3bec31acaf8b9c0e5cc73daa0))
* **dev:** show the error and line when the rules throw in a live match ([d909b3c](https://github.com/danjdewhurst/simwren/commit/d909b3ceacafba224261bf9c075bec8d878d8a16))
* **examples:** explain a used port or a missing file in one line ([fd24508](https://github.com/danjdewhurst/simwren/commit/fd2450806dfba289c091c6bf96bc6dd28dedf874))
* **examples:** fit Thornwall and Beam Yard on a landscape phone ([7c5bf83](https://github.com/danjdewhurst/simwren/commit/7c5bf83335f83bc22c12a28c080fb126476cc31c))
* **examples:** let a courier jump from the side of a ball ([f27ea64](https://github.com/danjdewhurst/simwren/commit/f27ea64f359040ced4c5f9532dba5473b1f46227))
* **examples:** move over the Beam Yard grid with arrow keys ([5007e56](https://github.com/danjdewhurst/simwren/commit/5007e5606b0d119db388c82e3259c0d0433e2372))
* **examples:** show the board and the controls together on a landscape phone ([409bff1](https://github.com/danjdewhurst/simwren/commit/409bff18723f2dcf05e681df08abf75bdea5608f))
* free the seat of a player whose connection dies silently ([e5008e7](https://github.com/danjdewhurst/simwren/commit/e5008e7c52463d171dcc877b9c2d558475a46ce9))
* **input:** leave symbol fields out of the command type ([a2a5e34](https://github.com/danjdewhurst/simwren/commit/a2a5e340ffd9a19d7df7a610a9a0f6284178dfd8))
* **level3d:** accept level objects that touch exactly ([605f2a7](https://github.com/danjdewhurst/simwren/commit/605f2a70f6a9ac19606e25c7d0e6289a104b191e))
* **level3d:** import OBJ faces with a vertex on a straight edge ([9f7961e](https://github.com/danjdewhurst/simwren/commit/9f7961e6463ca0ed2a5a41689db5a7236927c1ee))
* **level:** leave undefined fields out of entities ([3f1b803](https://github.com/danjdewhurst/simwren/commit/3f1b803ec356bd5830d68fd806dce2e7e9496b00))
* **paint-quay:** show player names and keep "You" whole on a phone ([94d7fbf](https://github.com/danjdewhurst/simwren/commit/94d7fbf03c008c684f069d719ed17cd89182cd7e))
* **physics:** let circles slide past a wall corner after decimal steps ([b4cdf04](https://github.com/danjdewhurst/simwren/commit/b4cdf04b7835b54d769b23226680cd51e8120f41))
* **predict:** keep commands pending until the room handles them ([0fd45ce](https://github.com/danjdewhurst/simwren/commit/0fd45ce8cdbdbc2db3d2206711e696fe3d36d4f0))
* **predict:** keep interpolation smooth with a snapshot cadence ([8b1532b](https://github.com/danjdewhurst/simwren/commit/8b1532b8406363e7815e513af9dc5f3b729a605e))
* **predict:** learn the command delay with a snapshot cadence ([5fd1ede](https://github.com/danjdewhurst/simwren/commit/5fd1edef929ed28ea75718c8358fe2c8ff1b082a))
* **predict:** never look further ahead than maxAheadMs ([399703a](https://github.com/danjdewhurst/simwren/commit/399703a03e2d65b392d50529a5d8860329d3e66f))
* **predict:** stop interpolation from showing an earlier tick ([48e4409](https://github.com/danjdewhurst/simwren/commit/48e44098cde040e13d62139c2e79f57ea9d58dcb))
* **rooms:** drop a connection that floods the match host ([9b49dd4](https://github.com/danjdewhurst/simwren/commit/9b49dd4ee13aa42cb34baccb2692e3aee15b6772))
* **rooms:** finish a capture whose factory closes the room ([78b00c0](https://github.com/danjdewhurst/simwren/commit/78b00c08ed089e5d86b15355e28c066750e51eed))
* **rooms:** keep a waiting room open when a player drops before the start ([9cbb3e1](https://github.com/danjdewhurst/simwren/commit/9cbb3e1a8407164f42c05cab7e1d825ff2247c12))
* **rooms:** keep live players after a stall and retry after the first check ([2ed20c9](https://github.com/danjdewhurst/simwren/commit/2ed20c94459c3cf2267d95ef3d3774a953f07938))
* **rooms:** keep other matches running when a PostgreSQL room removal fails ([daa2365](https://github.com/danjdewhurst/simwren/commit/daa2365db952eef046981d08d609ab4aabf6a03a))
* **rooms:** keep players connected during slow storage commits ([e59a68a](https://github.com/danjdewhurst/simwren/commit/e59a68a4465cb3848a4cf6eecfa29d0bff628dd0))
* **rooms:** let a saved profile replace a silent connection in seconds ([505a3ba](https://github.com/danjdewhurst/simwren/commit/505a3ba88655532b80e2a94a4e3202cca787a00a))
* **rooms:** return to a private match without waiting for the heartbeat ([b2ce33e](https://github.com/danjdewhurst/simwren/commit/b2ce33e28931a40e89a91244375d2c7730ae4942))
* **rooms:** start PostgreSQL room hosts in schemas whose names need quotes ([04c977a](https://github.com/danjdewhurst/simwren/commit/04c977abe2f120cb70434dd60346d261655ea234))
* **rooms:** tell the other players at once when a connection starts to close ([c532500](https://github.com/danjdewhurst/simwren/commit/c5325004f4a78d9467422aabddac15f0ec997195))
* **saves:** accept new profiles after an operator removes old saves ([f6e7750](https://github.com/danjdewhurst/simwren/commit/f6e7750068c3ff6f07f30d9f443be9521735359e))
* serve the game page when a link has a query string ([7105c72](https://github.com/danjdewhurst/simwren/commit/7105c726c7959ec3c17bd1d4d3be5a15c1331a94))
* **server:** decode -0 in a client command as 0 ([4eaa699](https://github.com/danjdewhurst/simwren/commit/4eaa699bc93faf93caf7c699e0453a95de202ea1))
* **server:** ignore messages from a connection that lost its seat ([01d06c7](https://github.com/danjdewhurst/simwren/commit/01d06c71729adcef3a7ddb8e54ceadc553cfbe61))
* **spectators:** keep a live viewer that requests a large highlight ([f8fa144](https://github.com/danjdewhurst/simwren/commit/f8fa1443c4c4da64012ecfd970538b47dec46e3f))
* **studio:** keep a key pressed right after Resume ([c48a225](https://github.com/danjdewhurst/simwren/commit/c48a225d15642c3ac8d4cba2334545fabcebdc10))
* **studio:** keep quick taps, follow the physical keys and accept a gamepad ([8b5d58f](https://github.com/danjdewhurst/simwren/commit/8b5d58fec1abc338a7706a3716f1288c2124ef78))
* **studio:** name the rule and the object that an edit would remove ([c2b65ce](https://github.com/danjdewhurst/simwren/commit/c2b65ceb5fd93bfeca60f07760d27a3b7b3ef257))
* **studio:** play again after a win or a loss ([9eb9a2b](https://github.com/danjdewhurst/simwren/commit/9eb9a2b606bfc1e34db3990cf74b0406b003f14c))
* **studio:** reject a move that hands a level rule to another object ([468cd5f](https://github.com/danjdewhurst/simwren/commit/468cd5fd146b2cfcb4cfe50c36f946fa080fa943))
* **templates:** disable an arcade action that the rules refuse ([1d85520](https://github.com/danjdewhurst/simwren/commit/1d8552028f5f02e3aa6ec6047b217095d3166376))
* **templates:** fit arcade games and their buttons on a landscape phone ([3819df4](https://github.com/danjdewhurst/simwren/commit/3819df49b61f956fca4199b8e2b9def5db2f351b))
* **templates:** keep quick presses in the arcade games ([fbefd46](https://github.com/danjdewhurst/simwren/commit/fbefd4635b6b37f17e4ed4fdb257999c15bafe9c))
* **templates:** keep Restart enabled in a second room on the same page ([32921ab](https://github.com/danjdewhurst/simwren/commit/32921ab7ec17872dc8abbe2dd4791bc4d2c03447))
* **templates:** let solo games import SDK modules live and in the export ([99594c7](https://github.com/danjdewhurst/simwren/commit/99594c7cb3f8c9e8b47fa030d086235bdef06574))
* **templates:** map simwren/input in the starter pages ([f910444](https://github.com/danjdewhurst/simwren/commit/f910444292d1c35827f863d678f5cf57d6e730f2))
* **templates:** stop the missing icon error in solo games ([b933a0e](https://github.com/danjdewhurst/simwren/commit/b933a0e11d6bc1f49d457e8c2bf7ea844ceb2f9c))
* **testing:** keep private rule fields and awkward reports in a sweep ([ec71f84](https://github.com/danjdewhurst/simwren/commit/ec71f848d62303219fc76ecbef2750171786fb43))
* **testing:** keep the seed when rules restart a round ([4c62dd1](https://github.com/danjdewhurst/simwren/commit/4c62dd1a4cf7d90617e2b97826cf36644392c06c))
* **testing:** keep the true initial state in fuzz reports ([fc214c0](https://github.com/danjdewhurst/simwren/commit/fc214c0661ca2997f3613debe6494b051b0771f9))
* **testing:** keep true states in fuzz reports when rounds share data ([69262eb](https://github.com/danjdewhurst/simwren/commit/69262eb0efa7d42ae67dcb1f945011173639e131))
* **thornwall:** keep the disconnect message when the marker moves ([52e1e35](https://github.com/danjdewhurst/simwren/commit/52e1e353ceb6c08b7c918ffa0ebcfea06005ed1e))
* **tide-call:** load the card sheet with the page ([a9aea6a](https://github.com/danjdewhurst/simwren/commit/a9aea6ababeca08b1da1ef3b5af46b5e065b9b9f))
* **ui:** end blocked movement and match the nearest direction ([58b6239](https://github.com/danjdewhurst/simwren/commit/58b623925c65bfcccb4e105c441b49badd9add4a))
* **ui:** keep a touch hold when a long press asks for a context menu ([43ba7a5](https://github.com/danjdewhurst/simwren/commit/43ba7a5e67a4454ef8408983a926d19d41e81ecd))
* **ui:** keep Space for every interactive control and reset held keys ([f2fc949](https://github.com/danjdewhurst/simwren/commit/f2fc949c432530fdba95726f5fd66caac4361582))
* **ui:** let key releases reach the game while a room dialog is open ([7108654](https://github.com/danjdewhurst/simwren/commit/7108654efc1bbceacd7db601ede8686799b634fa))
* **ui:** reject clips with missing frames ([cb618c8](https://github.com/danjdewhurst/simwren/commit/cb618c8c773c0240ba1ecd30790eec301d71cb9a))
* **ui:** release a held key while a room dialog is open ([9a9804c](https://github.com/danjdewhurst/simwren/commit/9a9804cb1dd4ff9d2bfdd33817d0579cf26d5c1d))
* **ui:** stop the long touch menu inside a closed shadow root ([3110cfb](https://github.com/danjdewhurst/simwren/commit/3110cfb381e68fd0897998f6825ac76c87a8b6ae))
* **valley:** keep the last view when the window changes after a disconnect ([97588d5](https://github.com/danjdewhurst/simwren/commit/97588d5e27ff3b9d03acfad72a750a0cdb0c72fa))
* **voice:** end the microphone processor when push-to-talk stops ([6be7f8c](https://github.com/danjdewhurst/simwren/commit/6be7f8ce801b753d8bf6642ca32632e0ae29c9cb))


### Performance Improvements

* **castle-crash:** stop the lag that grows on a slow link ([9c27187](https://github.com/danjdewhurst/simwren/commit/9c27187fb44a6c890e45ad600492af6915baade4))
* **echo-valley:** smooth movement between snapshots ([f012b86](https://github.com/danjdewhurst/simwren/commit/f012b86d16184d1b722b8af6dea786d7b6fe25b6))
* **testing:** build state paths only for a failure ([c517a9d](https://github.com/danjdewhurst/simwren/commit/c517a9d0363124ad0e026d1ed7418a3316f6c13c))
* **testing:** keep recorded steps as JSON text ([c5e6999](https://github.com/danjdewhurst/simwren/commit/c5e69992de85e55d61cce2ed7e05a6cb55d69f2a))

## [0.3.0](https://github.com/danjdewhurst/simwren/compare/v0.2.1...v0.3.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* `simwren check` and `simwren playtest` now exit 1 with code `mutation` if a rule, bot or project callback edits existing state, or if `accepts`, `legal` or `step` edits a command. Copy the data before you change it and return the copy. Use `normalizeInput` to adjust a live command. The `project.playtest()` result type also gains the `mutation` failure with `target` and `path`.

### Features

* capture private traces for stalled playtests and failed assertions ([28dba12](https://github.com/danjdewhurst/simwren/commit/28dba12beda86a4b7ae5be540a1452c649052f4d))
* draw repeatable random numbers with simwren/random ([37c134b](https://github.com/danjdewhurst/simwren/commit/37c134b7e2a3179a35b41f5925c3f08fca52229e))
* **examples:** defend a nest together in Thornwall ([d27388f](https://github.com/danjdewhurst/simwren/commit/d27388f93bd3085ea6b6915c6b49355e33cc1fc1))
* find rule defects with simwren fuzz ([9e96011](https://github.com/danjdewhurst/simwren/commit/9e960114fa5be1169662554876abd264a8d517d3))
* report rules that edit state or inputs in place ([fa4f5b4](https://github.com/danjdewhurst/simwren/commit/fa4f5b44df1b8447f3081d3e5e85c2a6e2bde9e6))
* retest match completion on recorded inputs ([2e6394f](https://github.com/danjdewhurst/simwren/commit/2e6394fe6d5ed236ae0ace4fc9415bd50ec247b5))
* retest project assertions on recorded inputs ([99034ac](https://github.com/danjdewhurst/simwren/commit/99034ac5607b8cb04b649a7cab2283b86930822b))


### Bug Fixes

* end CLI commands when a project import stalls or leaves handles open ([5ea1a41](https://github.com/danjdewhurst/simwren/commit/5ea1a41f12a49d6ed168ec48036ad25a54ad09e0))
* hold remote Studio edits only for uncommitted text ([e2e8abb](https://github.com/danjdewhurst/simwren/commit/e2e8abb6974171c1ed4409c66478c1b4a932e759))
* identify unsupported completion retests on older adapters ([f2f8a6a](https://github.com/danjdewhurst/simwren/commit/f2f8a6a99fc5b8e0ba9d0a76c7fdf935051db9c1))
* ignore a refused Escape when Back closes the room lobby ([2ec9767](https://github.com/danjdewhurst/simwren/commit/2ec9767f20e3ea887fbfc2400bc3d8c544a8a9c7))
* keep the room lobby open after repeated Escape ([ea82713](https://github.com/danjdewhurst/simwren/commit/ea82713c02061095d4684d35085d90a2a1809884))
* keep the stored Studio draft when Redo leaves its work ([534feef](https://github.com/danjdewhurst/simwren/commit/534feef5287a8962734da7448829965092c12cd9))
* let Android Back leave a page with an open room lobby ([89796d3](https://github.com/danjdewhurst/simwren/commit/89796d373fb86ef0212dcecb0cedd3f48011c681))
* let remote Studio edits arrive while a checkbox has focus ([7cda21c](https://github.com/danjdewhurst/simwren/commit/7cda21cf1a50b90ff5421e40a92696b697582a90))
* let slow project imports finish and report only stalled ones ([3451166](https://github.com/danjdewhurst/simwren/commit/3451166a22f2f049223d6fa45d4051107f5f351d))
* normalize signed zero in Terrain and Trail input ([a2777d3](https://github.com/danjdewhurst/simwren/commit/a2777d3a620140d0f236115632a97fb996859d0f))
* place the dev overlay correctly after characters that change length in lower case ([d4aa116](https://github.com/danjdewhurst/simwren/commit/d4aa116dd4315401e24ab6ebe93f5591e9a4fcb9))
* resume Studio autosave after Undo returns to a stored draft ([ca1656f](https://github.com/danjdewhurst/simwren/commit/ca1656f0d7d3277e9a600f7d2a002119c0eb8b56))
* retry a profile save that fails while its seat ends ([e782e7d](https://github.com/danjdewhurst/simwren/commit/e782e7d93251e89ee996406cd5211a43aa1fef32))
* stop a climbing body before it enters a raised hinge ([e91df8c](https://github.com/danjdewhurst/simwren/commit/e91df8c824bdd9a115edd3fe4ba27ca96f2ba09a))


### Performance Improvements

* skip hinge lift checks for bodies outside the swing ([84608b0](https://github.com/danjdewhurst/simwren/commit/84608b0ac007d80237c90228e5ad7d9c0e6a1c62))

## [0.2.1](https://github.com/danjdewhurst/simwren/compare/v0.2.0...v0.2.1) (2026-12-20)


### Features

* **examples:** play Castle Crash against a bot or a second player with four projectiles, destructible towers and slow-motion replay in the checkout ([#310](https://github.com/danjdewhurst/simwren/issues/310)) ([a11fbfc](https://github.com/danjdewhurst/simwren/commit/a11fbfc27f4c2f30a61bcb69cfd10e78193993b7))
* **ui:** replay recent player views with createReplay and bindReplay in Seed Dash and Lantern Yard ([#306](https://github.com/danjdewhurst/simwren/issues/306)) ([087e53a](https://github.com/danjdewhurst/simwren/commit/087e53a8f8e30918b198255dd326fe5ff788766d))

## [0.2.0] - 2026-12-20

This release expands the SDK from 13 to 36 entry points and retains all 0.1.0 import paths. It includes the [candidate features](#020-rc1---2026-12-18), including four solo templates, inventory, RPG rules, public lobbies and the Studio MCP command. The changes below followed the candidate.

### Added

- **Breaking wire change for opt-in rooms.** Upgrade both peers before you enable `rosterV1` snapshots. Private hosts can opt into [late co-op joins and seat replacement](docs/rooms.md#open-co-op-roster) ([#288](https://github.com/danjdewhurst/simwren/issues/288)).

- Route groups to the nearest reachable goal with `distanceFields` from `simwren/level`. ([#283](https://github.com/danjdewhurst/simwren/issues/283)).

- [Persistent room hosts](docs/rooms.md#save-players-and-matches-together) can commit player progress, seat ownership and match state in a single SQLite or PostgreSQL transaction.

- Both hosts support [snapshot cadence](docs/rooms.md#snapshot-cadence) and bounded catch-up ([#286](https://github.com/danjdewhurst/simwren/issues/286)).

- **Breaking wire change for opt-in rooms.** Upgrade the host and client together for version 1. Private hosts can send [partial entity snapshots](docs/rooms.md#partial-entity-snapshots) to paired clients ([#289](https://github.com/danjdewhurst/simwren/issues/289)).

- Combat games can [rewind hitscan targets](docs/sdk-rules.md#optional-hitscan-rewind) by up to 250 ms ([#285](https://github.com/danjdewhurst/simwren/issues/285)).

- Find nearby points with `spatial` from `simwren/physics`. ([#284](https://github.com/danjdewhurst/simwren/issues/284)).

- Sweep circles and trace tile rays with `slide` and `firstHit` from `simwren/physics`. ([#290](https://github.com/danjdewhurst/simwren/issues/290)).

- Private SDK hosts can [recover full matches](docs/rooms.md#recover-private-matches) from SQLite after a restart. Player saves now support SQLite and a caller-supplied PostgreSQL client.

- Project and select tiles and check occlusion with `isometric` from `simwren/ui`. ([#291](https://github.com/danjdewhurst/simwren/issues/291)).

- Measure [crowd simulation and trace capture costs](https://github.com/danjdewhurst/simwren/blob/main/examples/crowd/README.md) with one or four players ([#293](https://github.com/danjdewhurst/simwren/issues/293)).

- The host example demonstrates [controlled local match transfer](docs/host.md#controlled-local-handoff) ([#292](https://github.com/danjdewhurst/simwren/issues/292)).

- Games can select one replay command from [ordered input batches](docs/rooms.md#ordered-input-batches) ([#287](https://github.com/danjdewhurst/simwren/issues/287)).

### Changed

- The [example index](docs/examples.md) now lists player counts and separates solo games, multiplayer games, tutorials, demos and benchmarks ([#238](https://github.com/danjdewhurst/simwren/issues/238)).

- The README now separates the game author walkthrough from engine setup, CI and release tasks ([#235](https://github.com/danjdewhurst/simwren/issues/235)).

- The [SDK reference](docs/reference.md) now links to nine packaged guides by task. Existing section anchors remain available ([#234](https://github.com/danjdewhurst/simwren/issues/234)).

### Fixed

- Room hosts now limit concurrent profile loads to 16, including storage operations that outlive the connection or timeout. Extra loads receive 4013 ([#268](https://github.com/danjdewhurst/simwren/issues/268)).
- A failed profile transfer now preserves the original seat if the destination fills, creation pauses or a write fails temporarily during the read. A replacement can reuse its old room’s capacity ([#267](https://github.com/danjdewhurst/simwren/issues/267)).
- A room’s `closed` handler can call `rooms.stop()` without an early or duplicate save store close. The host waits for final writes or their deadline ([#266](https://github.com/danjdewhurst/simwren/issues/266)).
- Seed Dash playtests now report the first replay mismatch even if the final scores agree ([#230](https://github.com/danjdewhurst/simwren/issues/230)).
- The SDK and Studio MCP guides now distinguish the 0.2.0 npm package from a local archive ([#229](https://github.com/danjdewhurst/simwren/issues/229)).
- Single-room hosts now contain game callback failures and close the affected room with code 1011 ([#228](https://github.com/danjdewhurst/simwren/issues/228)).
- Replay now checks an explicit `null` initial state at tick 0 for ordinary and restored traces ([#227](https://github.com/danjdewhurst/simwren/issues/227)).

### Upgrade

- From 0.1.0 or the candidate, run `npm install --save-exact simwren@0.2.0`. Rebuild the host and client, restart the host and reload clients. Replay a known trace before you change rules. Trace format 1 remains supported.
- For the default initial state, omit the fourth argument to `replayTrace` or pass `undefined`. An explicit `null` now requires a null state at tick 0 ([#227](https://github.com/danjdewhurst/simwren/issues/227)).
- Upgrade both peers before you enable single-room chat, `rosterV1` or partial entity snapshots. These optional protocols require support at both ends. Keep them off for older peers.
- From 0.1.0, stop old writers before the local save lock transition. Back up saves before you [upgrade a player save](docs/release.md#upgrade-a-player-save). Older hosts reject v2 saves. Keep the originals for rollback.

## [0.2.0-rc.1] - 2026-12-18

This candidate targets standalone trials [#208](https://github.com/danjdewhurst/simwren/issues/208). Check npm for availability before installation. The [SDK inventory](docs/release.md#sdk-inventory) covers 36 entry points, up from 13 in 0.1.0. All previous paths remain. Runtime dependencies and supported Node versions are unchanged. The new `simwren-studio-mcp` command ships alongside `simwren`.

The Studio editor, desktop and mobile packagers, marketplace, sample games, benchmarks and browser test tools still require a checkout. See [examples by task](docs/examples.md).

### Added

- The [SDK inventory](docs/release.md#sdk-inventory) lists public names, stability and retirement rules ([#213](https://github.com/danjdewhurst/simwren/issues/213)).
- The [example index](docs/examples.md) lists tasks, package requirements and launch commands. CI checks guide code and links ([#216](https://github.com/danjdewhurst/simwren/issues/216)).
- [Studio shared sessions](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#share-an-editing-session) add editor and viewer roles, presence, conflict resolution and per-author undo ([#145](https://github.com/danjdewhurst/simwren/issues/145)).
- The [plugin SDK](docs/plugins.md) adds versioned opt-in hooks for Studio inspectors and game rules, with Model usage and Mirror Dash examples ([#146](https://github.com/danjdewhurst/simwren/issues/146)).
- [Optional room chat](https://github.com/danjdewhurst/simwren/blob/main/docs/chat.md) adds push-to-talk, text and server moderation for room, team and nearby channels ([#135](https://github.com/danjdewhurst/simwren/issues/135)).
- [Studio platform packages](https://github.com/danjdewhurst/simwren/blob/v0.2.0/docs/platform.md) add a Linux launcher and an Android offline player with USB multiplayer ([#149](https://github.com/danjdewhurst/simwren/issues/149)).
- [Public matchmaking](docs/matchmaking.md) adds opt-in lobbies, whole-party queues and expiring offers ([#132](https://github.com/danjdewhurst/simwren/issues/132)).
- The optional [spectator host](docs/spectators.md) adds delayed live cameras, replay seeks and highlight exports ([#136](https://github.com/danjdewhurst/simwren/issues/136)).
- [Studio Git history](https://github.com/danjdewhurst/simwren/tree/main/examples/studio#compare-and-merge-git-revisions) adds stable placement IDs, offline visual comparisons and validated three-way merges ([#150](https://github.com/danjdewhurst/simwren/issues/150)).
- The [asset marketplace](https://github.com/danjdewhurst/simwren/blob/main/examples/marketplace/README.md) adds a curated local library with verified packs, version selection and script previews ([#148](https://github.com/danjdewhurst/simwren/issues/148)).
- The [Studio MCP server](https://github.com/danjdewhurst/simwren/blob/main/docs/studio-mcp.md#preview-a-natural-language-edit) previews local English requests to place models, move groups and set mechanic channels. Authors can accept, reject or undo edits ([#139](https://github.com/danjdewhurst/simwren/issues/139)).
- The optional [host SDK](https://github.com/danjdewhurst/simwren/blob/main/docs/host.md) allocates and drains private match servers with bounded capacity and a local load test ([#133](https://github.com/danjdewhurst/simwren/issues/133)).
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#generate-a-model-locally) can preview, optimise and import an original vase locally ([#142](https://github.com/danjdewhurst/simwren/issues/142)).
- [Player preferences](https://github.com/danjdewhurst/simwren/blob/main/docs/reference.md#browser-ui) add control remaps, subtitles and visual options to the [Last Light audio example](https://github.com/danjdewhurst/simwren/tree/main/examples/audio) ([#152](https://github.com/danjdewhurst/simwren/issues/152)).
- The [material editor](https://github.com/danjdewhurst/simwren/tree/main/examples/materials) previews reusable surface graphs on WebGL 2 and WebGPU ([#119](https://github.com/danjdewhurst/simwren/issues/119)).
- [Studio workflow benchmarks](https://github.com/danjdewhurst/simwren/blob/main/docs/benchmark/studio.md) compare cold and warm author tasks and score submitted projects ([#144](https://github.com/danjdewhurst/simwren/issues/144)).
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md#import-animated-models) and exported games support speed blends, facial morphs, hand targets and recoverable ragdolls on skinned glTF models ([#118](https://github.com/danjdewhurst/simwren/issues/118)).
- The optional [Studio profiler](https://github.com/danjdewhurst/simwren/blob/main/docs/studio-profiler.md) correlates frame, simulation, physics, graphics, memory and network activity in Studio and exported development games ([#147](https://github.com/danjdewhurst/simwren/issues/147)).
- [Solo game templates](docs/reference.md#solo-game-templates) add a CLI picker, four playable games and single-file offline exports ([#151](https://github.com/danjdewhurst/simwren/issues/151)).

- [Terrain Trail](https://github.com/danjdewhurst/simwren/blob/main/examples/trail/README.md) streams nearby terrain and textures within a per-player budget and restores both walkers after reconnect ([#117](https://github.com/danjdewhurst/simwren/issues/117)).
- [Shared worlds](docs/rooms.md#persist-a-shared-world) add optional local checkpoints, recovery and rollback to `simwren/server` ([#131](https://github.com/danjdewhurst/simwren/issues/131)).
- [Beam Yard](docs/reference.md#try-beam-yard) and `simwren/construction` add snap previews, host checks and partial collapse for modular structures ([#129](https://github.com/danjdewhurst/simwren/issues/129)).
- [Terrain Studio](docs/reference.md#try-terrain-studio) adds seeded tiled landscapes, sculpt and cover brushes, map files and a walk test ([#116](https://github.com/danjdewhurst/simwren/issues/116)).

- [Fair-play diagnostics](docs/fair-play.md) add optional server checks and bounded private evidence for human review ([#134](https://github.com/danjdewhurst/simwren/issues/134)).
- [Studio quests](docs/reference.md#studio-quests) add shared and individual story paths, rule prerequisites and one-time rewards ([#126](https://github.com/danjdewhurst/simwren/issues/126)).
- [Vehicle controllers](docs/vehicles.md) add optional car, boat and aircraft physics and host seat checks through `simwren/vehicles` ([#121](https://github.com/danjdewhurst/simwren/issues/121)).

- [Player interest](docs/reference.md#player-interest) filters private snapshots by region, distance and explicit relevance with `projectInterest` ([#130](https://github.com/danjdewhurst/simwren/issues/130)).
- [Seeded layouts](docs/layout.md) add connected rooms, settlement plots, landmarks and treasure encounters to Studio and `simwren/layout` ([#127](https://github.com/danjdewhurst/simwren/issues/127)).
- [Combat](docs/reference.md#combat) adds optional host rules for melee, hitscan and projectile weapons through `simwren/combat` ([#123](https://github.com/danjdewhurst/simwren/issues/123)).
- [Character progression](docs/rpg.md) adds optional `simwren/rpg` rules for attributes, abilities, skill choices and host rewards ([#124](https://github.com/danjdewhurst/simwren/issues/124)).

- [Inventory rules](docs/reference.md#inventory) add private bags, resource collection, transfers, equipment and crafting through `simwren/inventory` ([#125](https://github.com/danjdewhurst/simwren/issues/125)).
- Studio adds player menus, HUDs, dialogue and private inventory choices to Playtest and exported games ([#114](https://github.com/danjdewhurst/simwren/issues/114)). Update the editor and host together. Older editors drop panels on save.

- [Shared environments](docs/reference.md#environment) add an optional Studio calendar, seeded weather, regional wind and tick events through `simwren/environment` ([#122](https://github.com/danjdewhurst/simwren/issues/122)). Update the editor and host together. Older editors discard `environment` on save.
- The optional `simwren/camera3d` module adds follow, fixed and orbit rigs and skippable camera timelines. Try the Wildwood tour ([#120](https://github.com/danjdewhurst/simwren/issues/120)).

- Studio adds hinged gates, suspended platforms and breakable bodies ([#111](https://github.com/danjdewhurst/simwren/issues/111)). Update the editor and host together. Older editors discard the optional joint and break fields or reject prefabs with those fields.
- Studio saves sun direction, shadow quality, fog, particles and reduced effects per level ([#112](https://github.com/danjdewhurst/simwren/issues/112)). Older editors discard these optional settings on save.
- Studio supports NPC patrols, chase and idle behaviour with a route preview ([#113](https://github.com/danjdewhurst/simwren/issues/113)). Update the editor and host together. Older editors discard the optional `npc` field.
- Studio adds NPC behaviour trees, perception, faction attitudes, relationships and playtest diagnostics ([#128](https://github.com/danjdewhurst/simwren/issues/128)). Update the host and editor together. Older versions reject tree mode and can discard inactive trees.

- Studio exports now include a local Docker host with private invites, independent matches and seat recovery ([#107](https://github.com/danjdewhurst/simwren/issues/107)).

- Studio links levels through team exits and shared checkpoints in Playtest, hosted matches and exported games ([#105](https://github.com/danjdewhurst/simwren/issues/105)). Update the editor and host together to retain exits.
- Studio adds an optional [local MCP server](docs/studio-mcp.md) for project inspection, solo playtests and opt-in edits with preview and undo ([#137](https://github.com/danjdewhurst/simwren/issues/137)).

- Studio adds named group prefabs with per-object overrides, independent puzzle channels and project-wide template edits ([#104](https://github.com/danjdewhurst/simwren/issues/104)). Update the host and editor together to preserve links.
- Studio adds **Check routes**, cell highlights and a headless route report for cooperative puzzles and softlocks ([#141](https://github.com/danjdewhurst/simwren/issues/141)). Update the Studio host and client together for the new route module.

- Studio dynamic bodies can slide, roll and stack with optional mass, friction and initial impulses ([#110](https://github.com/danjdewhurst/simwren/issues/110)). Existing levels retain direct pushes. Use a matching editor and host to preserve the new fields.
- Studio adds a visual level rule editor and a local Playtest inspector for live variables and recent rule matches ([#109](https://github.com/danjdewhurst/simwren/issues/109)). Update the Studio host and client together for the editor module.

- Studio adds **Export game** and `npm run export:studio -- project.json game.tar` for a standalone local player and authoritative server ([#106](https://github.com/danjdewhurst/simwren/issues/106)). Update the Studio client and host together for the runtime archive and shared controls.

- Studio saves local project drafts, detects conflicts between tabs and offers recovery or discard after reload ([#103](https://github.com/danjdewhurst/simwren/issues/103)). Update the Studio client and host together for `/drafts.js`.
- `simwren/testing` adds seeded, bounded level exploration with replayable solo and cooperative defect reports ([#138](https://github.com/danjdewhurst/simwren/issues/138)).
- Studio levels support typed variables, contact events, channel overrides and custom win or loss rules ([#108](https://github.com/danjdewhurst/simwren/issues/108)). See [custom rules](docs/reference.md#custom-studio-rules). Update the host and client together before opening these files.
- Studio can save multiple levels in a project with a shared library and start level. The new `simwren/project3d` entry point reads projects and standalone levels ([#102](https://github.com/danjdewhurst/simwren/issues/102)). Update Studio client and host together for `/project.json`.
- `simwren/testing` adds [replay fix reviews](https://github.com/danjdewhurst/simwren/blob/main/docs/regression.md) with a minimal private fixture and a shareable verification report ([#143](https://github.com/danjdewhurst/simwren/issues/143)).
- The optional Node module `simwren/balance` compares seeded two-player matches across rule variants and saves replay samples ([#140](https://github.com/danjdewhurst/simwren/issues/140)). See the [balance guide](docs/balance.md).
- Studio adds animated glTF models, group transforms, channel logic and dynamic bodies ([#100](https://github.com/danjdewhurst/simwren/issues/100)). Update the Studio host and client together for the new state fields. The SDK accepts older levels. Older editors may discard new object settings.
- [Studio](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/README.md) adds a visual editor, solo playtest and two-player host. The optional `simwren/level3d` module imports OBJ models, validates self-contained JSON levels and builds collision worlds ([#98](https://github.com/danjdewhurst/simwren/issues/98)).
- [Echo Valley](https://github.com/danjdewhurst/simwren/blob/main/examples/echo-valley/README.md) adds a two-player rescue game. Its optional SDK modules cover heightmaps and scene entry (`simwren/world3d`), push blocks, lifts and triggers (`simwren/dynamics3d`), and directional sound (`simwren/spatial3d`) ([#96](https://github.com/danjdewhurst/simwren/issues/96)).
- The SDK adds optional `predictionDelayMs`. Wildwood predicts local movement and smooths remote movement. Run `npm run --silent latency:wildwood` for a comparison with snapshots ([#94](https://github.com/danjdewhurst/simwren/issues/94)).
- Optional character movement, skeletal animation and follow cameras in `simwren/character`, `simwren/model3d` and `simwren/follow3d`. [Wildwood](https://github.com/danjdewhurst/simwren/blob/main/examples/wildwood/README.md) demonstrates all three ([#92](https://github.com/danjdewhurst/simwren/issues/92)).
- [Lantern Yard](https://github.com/danjdewhurst/simwren/blob/main/examples/lantern-yard/README.md), a two-player 3D physics sandbox with checkout CLI playtests and replay ([#90](https://github.com/danjdewhurst/simwren/issues/90)).
- [Burrowbound](https://github.com/danjdewhurst/simwren/blob/main/examples/burrowbound/README.md), a cooperative dungeon example with two browser clients, bots and replay tests ([#86](https://github.com/danjdewhurst/simwren/issues/86)).

### Fixed

- Only one [local save store](docs/rooms.md) can take over a lock after a host exits, even if several stores start at once. Stop all hosts and disable automatic restarts before upgrades or rollbacks. All contenders must use the new protocol ([#181](https://github.com/danjdewhurst/simwren/issues/181)).

### Upgrade

- Pin the candidate with `npm install --save-exact simwren@0.2.0-rc.1` after publication. Rebuild client and host together, restart the host and reload clients. Replay a reference trace before you change rules. Trace format 1 remains supported.
- **Breaking wire addition.** Optional single-room chat adds a roster revision and binary packets. Enable it only after both ends use this SDK. Existing games default to chat off. Private invite rooms keep their existing protocol.
- Stop all old writers before the local save lock transition. Keep the original files for rollback.

- **Breaking format addition.** Hosts read v1 and v2 player saves. New saves still use v1. Update all hosts and [back up each save](docs/release.md#upgrade-a-player-save) before the optional `upgradeSave` call. Older hosts reject v2 ([#214](https://github.com/danjdewhurst/simwren/issues/214)).

## [0.1.0] - 2026-12-16

The first public release. Install it with `npm install simwren` or start a game with `npx simwren create my-game`. Node.js 24 and 26 are supported.

### Added

- **Game contract.** `simwren` defines public and private games, command checks, player views and `simulate`. `simwren/project` defines a local project with bots, a tick budget and a report.
- **Rooms and hosts.** `simwren/server` attaches an authoritative WebSocket room to an HTTP server, creates a host with an explicit file list and runs independent private rooms with invitations, seat recovery and limits. `simwren/client` and `simwren/rooms` connect browser clients.
- **Traces.** `simwren/testing` runs bot matches, records a version 1 trace, validates it, replays every tick and reports the first difference.
- **CLI.** The `simwren` command has `create`, `check`, `dev`, `playtest`, `replay`, `inspect`, `rooms`, `screenshot`, `deploy`, `host` and `verify`. Each command accepts `--json` for one JSON result on stdout.
- **Starter.** `simwren create` writes the Last Light starter with a minimal or a responsive layout.
- **Assets** ([#63](https://github.com/danjdewhurst/simwren/issues/63)). Declare images, sprite sheets, fonts and audio in `assets.json`. `simwren/assets` loads them by name in local and deployed games.
- **2D graphics** ([#64](https://github.com/danjdewhurst/simwren/issues/64)). `simwren/ui` draws animated sprites in layers with a 2D camera.
- **Input** ([#65](https://github.com/danjdewhurst/simwren/issues/65)). `simwren/ui` maps keyboard, mouse, touch and gamepad input to the same game actions.
- **Physics** ([#66](https://github.com/danjdewhurst/simwren/issues/66)). `simwren/physics` moves boxes under gravity and resolves collisions with identical results in live play and replay.
- **Levels** ([#67](https://github.com/danjdewhurst/simwren/issues/67)). `simwren/level` validates tilemaps, creates entities with stable IDs and changes scenes inside game rules.
- **Audio** ([#68](https://github.com/danjdewhurst/simwren/issues/68)). `simwren/audio` plays music and sound effects with separate volumes and mute.
- **Prediction** ([#69](https://github.com/danjdewhurst/simwren/issues/69)). `simwren/predict` interpolates snapshots and predicts local movement. Room snapshots carry an input acknowledgement. The room stays authoritative.
- **Saves** ([#70](https://github.com/danjdewhurst/simwren/issues/70)). Hosts save player profiles and game progress in version 1 save files across sessions and restarts.
- **Developer tools** ([#71](https://github.com/danjdewhurst/simwren/issues/71)). `simwren dev` rebuilds and reloads the game after each saved edit, serves a visual replay debugger and shows a simulation and frame timing overlay. Use `--no-watch` to turn off live reload and `--no-overlay` to hide the overlay.
- **Distribution** ([#72](https://github.com/danjdewhurst/simwren/issues/72)). Install the SDK and the CLI from npm. `simwren create` writes a starter that depends on the published version range. The [release guide](docs/release.md) gives the version policy and the compatibility rules for traces and saves. The [security policy](SECURITY.md) describes private vulnerability reports.
- **Self-hosting** (alpha, no 0.x compatibility promise). `simwren deploy` builds a private Docker image of a generated game. `simwren host` pauses room creation. `simwren verify` checks a live match with two players.

### Upgrade

- Projects that `simwren create` wrote from a checkout before this release depend on a local `file:` path. Replace that dependency with `npm install simwren@^0.1.0`. Existing version 1 traces and saves stay valid.

[0.1.0]: https://github.com/danjdewhurst/simwren/releases/tag/v0.1.0
