import { isIPv4, isIPv6 } from "node:net";

// =============================================================================
// rateLimitIpKey — the part of a client address a per-IP limit counts.
// -----------------------------------------------------------------------------
// An IPv4 address is one subscriber at most (often fewer, behind NAT), so it is
// its own bucket. An IPv6 subscriber is normally handed a whole /64 (SLAAC and
// privacy extensions mint new addresses inside it at will), so keying on the
// full address would give one client an unlimited number of buckets. IPv6 is
// therefore counted per /64 prefix.
//
//   203.0.113.7                    → 203.0.113.7
//   ::ffff:203.0.113.7             → 203.0.113.7          (IPv4-mapped: the IPv4)
//   2001:DB8:0:1:aaaa::1%en0       → 2001:db8:0:1::/64    (zone id dropped)
//   anything that is not an IP     → returned trimmed, unchanged
//
// The prefix is written in RFC 5952 canonical form (lowercase, no leading
// zeros, the longest run of two or more zero groups as "::"), so every
// spelling of the same /64 lands in the same bucket.
// =============================================================================

const IPV6_GROUPS = 8;
const PREFIX_GROUPS = 4; // 4 × 16 bits = /64

export function rateLimitIpKey(ip: string): string {
  const trimmed = ip.trim();
  const zoneAt = trimmed.indexOf("%");
  const address = zoneAt === -1 ? trimmed : trimmed.slice(0, zoneAt);

  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return trimmed;

  const groups = ipv6Groups(address);
  if (isIPv4Mapped(groups)) {
    const [hi, lo] = [groups[6]!, groups[7]!];
    return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join(".");
  }
  const prefix = [
    ...groups.slice(0, PREFIX_GROUPS),
    ...Array<number>(IPV6_GROUPS - PREFIX_GROUPS).fill(0),
  ];
  return `${canonicalIPv6(prefix)}/64`;
}

/** `::ffff:a.b.c.d` in any spelling: 80 zero bits, then 16 one bits. */
function isIPv4Mapped(groups: readonly number[]): boolean {
  return groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
}

/** The eight 16-bit groups of a valid IPv6 address (no zone id). */
function ipv6Groups(address: string): number[] {
  let text = address.toLowerCase();
  // A dotted IPv4 tail (`::ffff:1.2.3.4`, `64:ff9b::1.2.3.4`) is two groups.
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const [a, b, c, d] = tail.split(".").map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const hex = (n: number) => n.toString(16);
    text = `${text.slice(0, lastColon + 1)}${hex((a << 8) | b)}:${hex((c << 8) | d)}`;
  }

  const [head = "", rest] = text.split("::");
  const parse = (part: string) =>
    part === "" ? [] : part.split(":").map((g) => parseInt(g, 16));
  const left = parse(head);
  if (rest === undefined) return left;
  const right = parse(rest);
  const zeros = Array<number>(IPV6_GROUPS - left.length - right.length).fill(0);
  return [...left, ...zeros, ...right];
}

/** RFC 5952 §4: lowercase hex, no leading zeros, longest zero run → "::". */
function canonicalIPv6(groups: readonly number[]): string {
  let bestStart = -1;
  let bestLength = 1; // a single zero group is never compressed
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < groups.length && groups[end] === 0) end += 1;
    if (end - i > bestLength) {
      bestStart = i;
      bestLength = end - i;
    }
    i = end;
  }

  const hex = (part: readonly number[]) =>
    part.map((g) => g.toString(16)).join(":");
  if (bestStart === -1) return hex(groups);
  return `${hex(groups.slice(0, bestStart))}::${hex(groups.slice(bestStart + bestLength))}`;
}
