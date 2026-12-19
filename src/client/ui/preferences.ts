/** One shortcut and standard pad button per action. Touch names identify native button positions. */
export interface PlayerBinding {
  key: string;
  gamepad: number;
  touch: string;
}

export interface PlayerPreferences {
  controls: Record<string, PlayerBinding>;
  sound: { on: boolean; muted: boolean; effects: number; music: number };
  subtitles: boolean;
  subtitleScale: number;
  reducedMotion: boolean;
  palette: "default" | "contrast" | "ocean";
}

type PreferenceProblem = { reason: "invalid" | "conflict"; action?: string; field?: keyof PlayerBinding };

/** Validate a complete profile before replacing any active controls. Names and touch slots come from defaults. */
export function preferenceProblem(defaults: PlayerPreferences, candidate: unknown): PreferenceProblem | null {
  const invalid = { reason: "invalid" } as const;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return invalid;
  const { sound, controls, subtitles, subtitleScale, reducedMotion, palette } =
    candidate as Partial<PlayerPreferences>;
  const volume = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;
  if (
    !sound ||
    typeof sound.on !== "boolean" ||
    typeof sound.muted !== "boolean" ||
    !volume(sound.music) ||
    !volume(sound.effects) ||
    typeof subtitles !== "boolean" ||
    typeof reducedMotion !== "boolean" ||
    typeof subtitleScale !== "number" ||
    !(subtitleScale >= 1 && subtitleScale <= 2) ||
    !(palette === "default" || palette === "contrast" || palette === "ocean") ||
    !controls ||
    typeof controls !== "object" ||
    Array.isArray(controls) ||
    Object.keys(controls).length !== Object.keys(defaults.controls).length
  )
    return invalid;
  const slots = new Set(Object.values(defaults.controls).map(binding => binding.touch));
  const seen = { key: new Set<string>(), gamepad: new Set<number>(), touch: new Set<string>() };
  for (const action of Object.keys(defaults.controls)) {
    const binding = controls[action];
    if (!Object.hasOwn(controls, action) || !binding) return { ...invalid, action };
    const { key, gamepad, touch } = binding;
    if (typeof key !== "string" || !/^(?:[a-z0-9]|Arrow(?:Up|Down|Left|Right))$/.test(key))
      return { ...invalid, action, field: "key" };
    if (!Number.isInteger(gamepad) || gamepad < 0 || gamepad > 16)
      return { ...invalid, action, field: "gamepad" };
    if (typeof touch !== "string" || !touch || !slots.has(touch))
      return { ...invalid, action, field: "touch" };
    for (const field of ["key", "gamepad", "touch"] as const) {
      const used: ReadonlySet<string | number> = seen[field];
      if (used.has(binding[field])) return { reason: "conflict", action, field };
    }
    seen.key.add(key);
    seen.gamepad.add(gamepad);
    seen.touch.add(touch);
  }
  return null;
}

/** Pass a game-specific player id. Reads and writes also work with a custom storage adapter. */
export function playerPreferences(
  player: string,
  defaults: PlayerPreferences,
  storage?: Pick<Storage, "getItem" | "setItem">,
) {
  if (!player || preferenceProblem(defaults, defaults))
    throw new Error("Supply a player id and valid, distinct default controls.");
  const key = "simwren:preferences:" + player;
  const initial = structuredClone(defaults);
  function load(): PlayerPreferences {
    try {
      const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? "null");
      if (saved?.version === 1 && !preferenceProblem(initial, saved.value)) return saved.value;
    } catch {
      // A browser may deny even read access.
    }
    return structuredClone(initial);
  }
  let current = load();
  function save(next: PlayerPreferences) {
    const problem = preferenceProblem(initial, next);
    if (problem) return { problem, persisted: false };
    current = structuredClone(next);
    try {
      (storage ?? localStorage).setItem(key, JSON.stringify({ version: 1, value: current }));
      return { problem: null, persisted: true };
    } catch {
      return { problem: null, persisted: false };
    }
  }
  return { read: () => structuredClone(current), save, reset: () => save(initial) };
}

/** Render the current cue as plain text even when audio cannot start. Pass null to clear it. */
export function subtitle(
  node: HTMLElement,
  preferences: Pick<PlayerPreferences, "subtitles" | "subtitleScale">,
  cue: { speaker: string; text: string } | null,
) {
  node.hidden = !preferences.subtitles || !cue;
  node.style.fontSize = `${preferences.subtitleScale}rem`;
  node.textContent = cue && preferences.subtitles ? `${cue.speaker}: ${cue.text}` : "";
}
