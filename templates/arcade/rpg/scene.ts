play(
  [
    ["a", "Strike", "strike"],
    ["s", "Guard", "guard"],
    ["d", "Tonic", "potion"],
  ],
  s => {
    sky("#182339", "#386a78");
    for (let i = 0; i < 10; i++) {
      const x = i * 52 - 10;
      box(x, 0, 18, 160, "#17283e");
      box(x + 3, 0, 4, 160, "#284057");
      box(x - 5, 12, 28, 8, "#334861");
      box(x - 6, 132, 30, 10, "#334861");
    }
    box(0, 142, 480, 58, "#253048");
    for (let i = 0; i < 20; i++) box((i * 31) % 480, 148 + ((i * 13) % 48), 23, 3, "#384962");
    sprite(
      74,
      69,
      [
        "..bbb....w.",
        ".bbbbb...w.",
        ".bwwbb...w.",
        ".bkkkb...w.",
        "..www...ggg",
        "rrrbbbg..g.",
        "rrgbbbgggg.",
        "rrbbbb.....",
        "..k..k.....",
      ],
      { b: "#99ccf9", w: "#ffffda", k: "#14182c", r: "#fa6d62", g: "#ffc75c" },
      8,
    );
    if (s.foe)
      sprite(
        310,
        62,
        [
          "g.......g",
          ".g.....g.",
          ".ggggggg.",
          "ggggggggg",
          "ggwkgkwgg",
          "ggggggggg",
          ".gwwwwwg.",
          "gg.ggg.gg",
          ".gg...gg.",
        ],
        { g: s.rank === 1 ? "#7de1ad" : "#f58080", w: "#ffffdf", k: "#202037" },
        9,
      );
    for (const [x, value, max, color] of [
      [60, s.hp, s.maxHp, "#7de1ad"],
      [288, s.foe, s.maxFoe, "#ff8585"],
    ] as const) {
      box(x, 32, 132, 10, "#12172c");
      box(x, 32, Math.round((value * 132) / max), 10, color);
    }
    return `Lv ${s.rank} · HP ${s.hp} · Tonics ${s.tonics} · Foe ${s.foe} HP · Attack ${s.attack}`;
  },
  (s, move) => move !== "potion" || s.tonics > 0,
);
