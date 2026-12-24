type Literal = string | number | boolean;
type Field<T> = { matches(value: unknown): value is T };
type Shape = { accepts(value: unknown): value is unknown; normalizeInput(value: never): unknown };
// This is separate, so it also covers each member of a mixed list.
type FormCommand<Form> = Form extends string ? Form : Form extends Shape ? CommandOf<Form> : never;

/** The command type that a shape from `command` or `anyOf` accepts. */
export type CommandOf<Shape extends { accepts(value: unknown): boolean }> = Shape extends {
  accepts(value: unknown): value is infer Command;
}
  ? Command
  : never;

/** A whole number from `min` to `max`, both included. Both bounds must be safe integers. */
export function integer(min: number, max: number): Field<number> {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max)
    throw new RangeError("Use safe integer bounds with min no greater than max.");
  return {
    matches: (value): value is number =>
      Number.isInteger(value) && Number(value) >= min && Number(value) <= max,
  };
}

/** True or false. */
export function flag(): Field<boolean> {
  return { matches: value => typeof value === "boolean" };
}

/** One of the listed strings, finite numbers or booleans. */
export function oneOf<const Values extends readonly Literal[]>(...values: Values): Field<Values[number]> {
  if (
    !values.length ||
    !values.every(value => ["string", "boolean"].includes(typeof value) || Number.isFinite(value))
  )
    throw new RangeError("List at least one string, finite number or boolean.");
  return { matches: (value): value is Values[number] => values.includes(value as Literal) };
}

/**
 * A string with `min` to `max` UTF-16 code units. `max` is at most 1,024. A pattern must also match.
 * Anchor it with `^` and `$` to check the whole text.
 */
export function text({
  min = 1,
  max,
  pattern,
}: {
  min?: number;
  max: number;
  pattern?: RegExp;
}): Field<string> {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || min > max || max > 1024)
    throw new RangeError("Use whole text lengths from 0 to 1024 with min no greater than max.");
  if (pattern && (pattern.global || pattern.sticky))
    throw new RangeError(
      "Remove the g or y flag from the text pattern, because it keeps state between checks.",
    );
  const copy = pattern && new RegExp(pattern);
  return {
    // Check the length first, so a long text never reaches the pattern.
    matches: (value): value is string =>
      typeof value === "string" && value.length >= min && value.length <= max && (!copy || copy.test(value)),
  };
}

/**
 * Declare an object command once. Spread the result into a game to supply `accepts` and `normalizeInput`.
 * A command has exactly the declared fields as its own enumerable properties.
 * Check anything that depends on the slot or state in `legal`.
 *
 * @example
 * const move = command({ x: integer(0, 12), y: integer(0, 8) });
 * type Move = CommandOf<typeof move>;
 * const game: Game<State, Move> = { ...move, slots: 2, tickMs: 100, initial, step };
 */
export function command<Fields extends Record<string, Field<unknown>>>(fields: Fields) {
  // JSON has no symbol keys, so the check and the type both leave them out.
  type Command = {
    [Key in keyof Fields as Exclude<Key, symbol>]: Fields[Key] extends Field<infer Value> ? Value : never;
  };
  const entries = Object.entries(fields);
  if (entries.length < 1 || entries.length > 32) throw new RangeError("Declare 1 to 32 command fields.");
  // Copy each check, so a later edit to `fields` cannot change the rules.
  const checks = entries.map(([key, field]) => {
    if (typeof field?.matches !== "function")
      throw new TypeError(`Declare command field ${JSON.stringify(key)} with integer, flag, oneOf or text.`);
    return [key, field.matches] as const;
  });

  return {
    /** Check the exact fields and their values. Never throws and never runs a getter of the value. */
    accepts(value: unknown): value is Command {
      try {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
        if (Object.keys(value).length !== checks.length) return false;
        return checks.every(([key, matches]) => {
          // An accessor has no descriptor value, and no field matches undefined.
          const property = Object.getOwnPropertyDescriptor(value, key);
          return property?.enumerable === true && matches(property.value);
        });
      } catch {
        // Only a proxy can throw here.
        return false;
      }
    },
    /** Copy an accepted command in the declared field order. JSON cannot store -0, so it becomes 0. */
    normalizeInput(value: Command): Command {
      return Object.fromEntries(checks.map(([key]) => [key, value[key] === 0 ? 0 : value[key]])) as Command;
    },
  };
}

/**
 * Accept one of several commands: a fixed string or a shape from `command`. The first form that matches wins.
 *
 * @example
 * const move = anyOf("ready", command({ build: integer(0, 134) }), command({ sell: integer(0, 134) }));
 * type Move = CommandOf<typeof move>; // "ready" | { build: number } | { sell: number }
 */
export function anyOf<const Forms extends readonly (string | Shape)[]>(...forms: Forms) {
  type Command = FormCommand<Forms[number]>;
  if (forms.length < 1 || forms.length > 32) throw new RangeError("List 1 to 32 command forms.");
  const words = new Set<unknown>();
  const shapes: Shape[] = [];
  for (const form of forms) {
    if (typeof form === "string") {
      if (words.has(form)) throw new RangeError(`Command ${JSON.stringify(form)} is in the list twice.`);
      words.add(form);
    } else if (typeof form?.accepts === "function" && typeof form.normalizeInput === "function") {
      shapes.push({ accepts: form.accepts, normalizeInput: form.normalizeInput });
    } else throw new TypeError("List strings and shapes from command.");
  }

  return {
    /** Check the value against each form. Never throws and never runs a getter of the value. */
    accepts(value: unknown): value is Command {
      return words.has(value) || shapes.some(shape => shape.accepts(value));
    },
    /** Normalize an accepted command with the form that it matches. */
    normalizeInput(value: Command): Command {
      const shape = words.has(value) ? undefined : shapes.find(shape => shape.accepts(value));
      return shape ? (shape.normalizeInput(value as never) as Command) : value;
    },
  };
}
