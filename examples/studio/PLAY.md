# Play

Use Node.js 24 or later and a WebGL 2 browser. Extract the entire archive into an empty directory. Run `node start.mjs` there. No install or build is necessary. Open the root page on the local machine at port 3185. Set PORT to change it. Stop with Ctrl+C.

Move with WASD, arrow keys or touch. Open a second tab for cooperative play. In a linked game, enter a purple gate to move both players to the next level. Some gates require a level win. Retry restores the latest arrival and Restart returns to the first level. Both reset local variables and objects for both players. Rejoin to take an open seat. The server pauses an empty linked game until someone returns. In a single level game a join or departure resets the match. This server accepts local connections only.

Keep LICENSE (Simwren), three-LICENSE (Three.js) and node_modules/ws/LICENSE (ws) with the game. The creator must supply any additional model licences before distribution. The level, embedded models, rules and game state are public to players.
