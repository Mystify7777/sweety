import { isIPv4, isIPv6 } from "node:net";

/**
 * Reduces a client address to the key it is rate limited under.
 *
 *  - IPv4-mapped IPv6 (`::ffff:1.2.3.4`) is the same client as `1.2.3.4`.
 *  - An IPv6 address is reduced to its /64 network. One subscriber normally
 *    controls a whole /64, so keying on the full address would let a single
 *    attacker rotate through billions of "different" clients.
 *  - Anything that is not an IP address shares one "unknown" key rather than
 *    getting a key of its own, so it cannot be used to mint fresh keys.
 */

const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** The eight 16-bit groups of a valid IPv6 address, as numbers. */
function ipv6Groups(address: string): number[] | null {
  let text = address;

  // An embedded dotted IPv4 tail (64:ff9b::1.2.3.4) is two groups.
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (tail) {
    const octets = tail.slice(1).map(Number);
    if (octets.some((o) => o > 255)) return null;
    const high = ((octets[0] as number) << 8) | (octets[1] as number);
    const low = ((octets[2] as number) << 8) | (octets[3] as number);
    text = `${text.slice(0, tail.index)}${high.toString(16)}:${low.toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;

  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0] as string);
  const rest = halves.length === 2 ? parse(halves[1] as string) : [];
  const missing = 8 - head.length - rest.length;

  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;

  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const numbers = groups.map((g) => parseInt(g, 16));

  return numbers.length === 8 && numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff)
    ? numbers
    : null;
}

export function rateLimitClientKey(raw: string | undefined): string {
  if (!raw) return "unknown";

  // Drop an IPv6 zone identifier such as "fe80::1%eth0".
  const address = raw.split("%")[0] as string;

  const mapped = MAPPED_IPV4.exec(address);
  if (mapped && isIPv4(mapped[1] as string)) return mapped[1] as string;

  if (isIPv4(address)) return address;

  if (isIPv6(address)) {
    const groups = ipv6Groups(address);
    if (groups) return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
  }

  return "unknown";
}
