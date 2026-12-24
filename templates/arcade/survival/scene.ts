play(
  [
    ["f", "Fish", "fish"],
    ["c", "Chop", "chop"],
    ["s", "Stoke", "stoke"],
  ],
  s => {
    sky("#142743", s.hour === 12 ? "#ffc885" : "#6a9dae");
    sprite(
      336,
      20,
      ["..mmm..", ".mm....", "mm.....", "mm.....", "mmm...m", ".mmmmm.", "..mmm.."],
      { m: "#ffedc4" },
      5,
    );
    for (let i = 0; i < 15; i++) {
      const x = i * 36 - 8;
      const y = 64 + ((i * 17) % 32);
      box(x, y, 6, 80, "#13273a");
      for (let j = 0; j < 9; j++)
        box(x - j * 4, y + j * 7, j * 8 + 6, 8, j % 3 === 0 ? "#9ac7cf" : "#204455");
    }
    box(0, 145, 480, 55, "#b4d9de");
    box(0, 165, 160, 35, "#487994");
    for (let i = 0; i < 14; i++) box((i * 31) % 136, 168 + ((i * 7) % 32), 18, 2, "#80b8cb");
    sprite(
      165,
      80,
      ["....r....", "...rrr...", "..rryrr..", ".rryykrr.", "rryykkkrr", "ryykkkkkr", "yykkkkkkk"],
      { r: "#da7250", y: "#ffbd69", k: "#3e3041" },
      10,
    );
    box(276, 153, 57, 8, "#533439");
    if (s.heat)
      sprite(
        280,
        151 - s.heat * 7,
        ["...r...", "..rr.r.", ".rrr.rr", "rrryyrr", "rryyyr.", ".ryyyyr", "..yyy.."],
        { r: "#ff7143", y: "#ffdf77" },
        s.heat,
      );
    return `Hour ${s.hour}/12 · Food ${s.food} · Heat ${s.heat} · Wood ${s.wood}`;
  },
  (s, move) => move !== "stoke" || s.wood > 0,
);
