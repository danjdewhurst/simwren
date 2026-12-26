/**
 * About 400 days, so the first read changes the year, month, weekday, half of the day and second.
 * A change to or from summer time can rarely keep the half of the day in local time.
 */
const stride = (400 * 24 + 12) * 3_600_000 + 1001;

/**
 * @internal Let the caller repeat rules with other clock values, so a rule that reads a clock gives another result.
 * Each read moves further. A reference that a module took before this call, such as `const { now } = Date`, keeps
 * the real clock. Call restore after use.
 */
export function movableClock() {
  const RealDate = globalThis.Date;
  const own = Object.getOwnPropertyDescriptor(performance, "now");
  const realNow = performance.now.bind(performance);
  let moved = false;
  let reads = 0;
  const shift = () => (moved ? stride * (1 + (reads++ % 1000)) : 0);
  const now = () => RealDate.now() + shift();
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self),
    apply: target => new target(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
  Object.defineProperty(performance, "now", {
    configurable: true,
    writable: true,
    value: () => realNow() + shift(),
  });
  return {
    later<T>(run: () => T): T {
      moved = true;
      try {
        return run();
      } finally {
        moved = false;
      }
    },
    restore() {
      globalThis.Date = RealDate;
      if (own) Object.defineProperty(performance, "now", own);
      else Reflect.deleteProperty(performance, "now");
    },
  };
}
