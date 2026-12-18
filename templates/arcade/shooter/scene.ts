play(
  [
    ["a", "Left", "left"],
    ["d", "Right", "right"],
    ["f", "Fire", "fire"],
  ],
  s => {
    sky("#0a1029", "#332461");
    for (let x = 0; x < 480; x += 96) {
      box(x, 0, 1, 200, "#8782ff42");
      box(x + 42, 143, 12, 2, "#aaaef1");
    }
    for (const lane of s.targets) {
      sprite(
        lane * 96 + 28,
        10 + Math.round((s.turn * 126) / s.budget),
        [".p......p.", "..pppppp..", ".pppppppp.", "ppwwppwwpp", "pppppppppp", ".p..pp..p.", "p........p"],
        { p: "#ff7397", w: "#ffecbc" },
        4,
      );
    }
    const x = s.lane * 96 + 48;
    if (s.beam) {
      box(x - 5, 0, 10, 160, "#73eaff55");
      box(x - 1, 0, 2, 160, "#a6ffff");
    }
    sprite(
      x - 20,
      151,
      [
        "....ww....",
        "....ww....",
        "...wbbw...",
        "..wwbbww..",
        ".wwwwwwww.",
        "wwbbwwbbww",
        "..p....p..",
        "..y....y..",
      ],
      { w: "#befaff", p: "#f875ad", b: "#5877ef", y: "#ffde9c" },
      4,
    );
    return `Lane ${s.lane + 1} · ${s.targets.length} drones · ${s.budget - s.turn} moves left`;
  },
);
