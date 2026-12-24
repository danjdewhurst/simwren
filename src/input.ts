type Literal = string | number | boolean;
type Field<T> = { matches(value: unknown): value is T };

/** The command type that a shape from `command` accepts. */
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
      throw new TypeError(`Declare command field ${JSON.stringify(key)} with integer, flag or oneOf.`);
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
