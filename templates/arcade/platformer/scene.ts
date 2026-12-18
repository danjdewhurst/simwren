play(
  [
    ["a", "Left", "left"],
    ["d", "Right", "right"],
    ["w", "Jump", "jump"],
  ],
  s => {
    sky("#6355a6", "#ffc385");
    sprite(
      366,
      20,
      ["..aaa..", ".aaaaa.", "aaaaaaa", "aaaaaaa", "aaaaaaa", ".aaaaa.", "..aaa.."],
      { a: "#ffe3a2" },
      7,
    );
    for (let x = 0; x < 480; x += 4) {
      const ridge = Math.round(92 + 23 * Math.sin(x / 46) + 10 * Math.cos(x / 23));
      box(x, ridge, 4, 200, "#856699");
      box(x, Math.round(130 + 18 * Math.cos(x / 26)), 4, 200, "#513f77");
    }
    for (let i = 0; i < 15; i++) {
      if (s.gaps.includes(i)) continue;
      const x = i * 32;
      box(x, 150, 32, 50, "#30294b");
      box(x, 150, 32, 6, "#abe191");
      box(x, 156, 32, 5, "#518789");
      box(x + 6, 161, 8, 6 + (i % 3) * 4, "#524574");
      box(x + 20, 178, 6, 5, "#524574");
    }
    box(461, 89, 3, 61, "#fff5cd");
    sprite(437, 89, ["..rrrrrr", ".rrrrrrr", "rrrrrrrr", ".rrrrrrr", "..rrrrrr"], { r: "#ff5f57" });
    ctx.save();
    if (s.direction === -1) {
      ctx.translate(s.x * 64 + 32, 0);
      ctx.scale(-1, 1);
    }
    sprite(
      s.x * 32 + 1,
      123 - (s.air ? 48 : 0),
      [
        "...r...r..",
        "...rrrrr..",
        "..rrrwwrw.",
        "..rrrwbwb.",
        "...rwwwww.",
        "rr.rrrrr..",
        ".rrrwwrr..",
        "..rrrrr...",
        "..bb..bb..",
      ],
      { r: "#ff7545", w: "#fff2bf", b: "#221938" },
    );
    ctx.restore();
    return `Tile ${s.x + 1} / 15 · Facing ${s.direction === 1 ? "right" : "left"}`;
  },
);
