import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { encodeQR } from "qr";

/** The address ranges that a home or office network uses. Docker bridges use them too. */
const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8);
privateRanges.addSubnet("172.16.0.0", 12);
privateRanges.addSubnet("192.168.0.0", 16);

/** Find the IPv4 address of this computer that --address selects. Never guess between two of them. */
export function chooseAddress(value: string, interfaces = networkInterfaces()) {
  const addresses = Object.entries(interfaces).flatMap(([name, entries = []]) =>
    entries.filter(entry => entry.family === "IPv4").map(entry => ({ ...entry, name })),
  );
  const list = (found: typeof addresses) =>
    found.map(({ address, name }) => `${address} (${name})`).join(", ");
  const external = addresses.filter(entry => !entry.internal);
  const failure = (reason: string, found = external) => ({
    ok: false as const,
    code: "usage",
    reason,
    nextStep: found.length
      ? `Use --address with one of these addresses: ${list(found)}.`
      : "Connect this computer to a network, then retry.",
  });
  if (value === "lan") {
    const found = external.filter(entry => privateRanges.check(entry.address));
    const [first] = found;
    if (!first) return failure("This computer has no private IPv4 address.");
    if (found.length > 1) return failure("This computer has more than one private IPv4 address.", found);
    return { ok: true as const, address: first.address };
  }
  const own = addresses.some(entry => {
    if (entry.address === value) return true;
    // The system can own the whole loopback range, but it lists only one address of it.
    const prefix = entry.internal && isIPv4(value) && Number(entry.cidr?.split("/")[1]);
    if (!prefix) return false;
    const loopback = new BlockList();
    loopback.addSubnet(entry.address, prefix);
    return loopback.check(value);
  });
  return own
    ? { ok: true as const, address: value }
    : failure("--address is not an IPv4 address of this computer.");
}

/** Show a link that a phone camera can read. The colours work on a dark and a light terminal. */
export function printQr(url: string) {
  console.error("\x1b[97;40m" + encodeQR(url, "ascii", { border: 4 }) + "\x1b[0m");
}
