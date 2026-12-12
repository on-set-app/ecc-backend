import { rateLimitIpKey } from "./rate-limit-ip-key";

describe("rateLimitIpKey", () => {
  describe("IPv4", () => {
    it.each(["203.0.113.7", "127.0.0.1", "0.0.0.0", "255.255.255.255"])(
      "keeps %s as it is",
      (ip) => {
        expect(rateLimitIpKey(ip)).toBe(ip);
      },
    );

    it("trims surrounding whitespace", () => {
      expect(rateLimitIpKey(" 203.0.113.7\n")).toBe("203.0.113.7");
    });
  });

  describe("IPv4-mapped IPv6", () => {
    it.each([
      ["::ffff:203.0.113.7", "203.0.113.7"],
      ["::FFFF:203.0.113.7", "203.0.113.7"],
      ["::ffff:cb00:7107", "203.0.113.7"],
      ["0:0:0:0:0:ffff:203.0.113.7", "203.0.113.7"],
      ["0000:0000:0000:0000:0000:FFFF:CB00:7107", "203.0.113.7"],
      ["::ffff:127.0.0.1", "127.0.0.1"],
      ["::ffff:0.0.0.0", "0.0.0.0"],
    ])("reads %s as its IPv4 %s", (ip, expected) => {
      expect(rateLimitIpKey(ip)).toBe(expected);
    });

    it("shares the plain IPv4 address's bucket", () => {
      expect(rateLimitIpKey("::ffff:198.51.100.20")).toBe(
        rateLimitIpKey("198.51.100.20"),
      );
    });

    it("does not treat other embedded-IPv4 forms as mapped", () => {
      // IPv4-compatible (deprecated) and NAT64: ordinary IPv6 prefixes.
      expect(rateLimitIpKey("::203.0.113.7")).toBe("::/64");
      expect(rateLimitIpKey("64:ff9b::203.0.113.7")).toBe("64:ff9b::/64");
      expect(rateLimitIpKey("::fffe:203.0.113.7")).toBe("::/64");
    });
  });

  describe("IPv6", () => {
    it.each([
      ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
      ["2001:0db8:0001:0002:0003:0004:0005:0006", "2001:db8:1:2::/64"],
      ["2001:DB8:1:2:AAAA:BBBB:CCCC:DDDD", "2001:db8:1:2::/64"],
      ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
      ["2001:db8:1:2::", "2001:db8:1:2::/64"],
      ["2001:db8::1", "2001:db8::/64"],
      ["2001:db8::", "2001:db8::/64"],
      ["2001:db8:0:0:1::", "2001:db8::/64"],
      ["2001::1:2:3:4", "2001::/64"],
      ["::1", "::/64"],
      ["::", "::/64"],
      ["fe80::1", "fe80::/64"],
    ])("keys %s by its /64, %s", (ip, expected) => {
      expect(rateLimitIpKey(ip)).toBe(expected);
    });

    it("gives every address in one /64 the same key", () => {
      const keys = new Set(
        [
          "2001:db8:abcd:12::1",
          "2001:db8:abcd:12:ffff:ffff:ffff:ffff",
          "2001:0DB8:ABCD:0012:1234:5678:9abc:def0",
          "2001:db8:abcd:12:0:0:0:0",
          "2001:db8:abcd:12::203.0.113.7",
          "2001:db8:abcd:12::1%eth0",
        ].map(rateLimitIpKey),
      );
      expect([...keys]).toEqual(["2001:db8:abcd:12::/64"]);
    });

    it("gives neighbouring /64s different keys", () => {
      expect(rateLimitIpKey("2001:db8:abcd:12::1")).not.toBe(
        rateLimitIpKey("2001:db8:abcd:13::1"),
      );
    });

    it("drops a zone id", () => {
      expect(rateLimitIpKey("fe80::1%eth0")).toBe("fe80::/64");
      expect(rateLimitIpKey("FE80::abcd%25en0")).toBe("fe80::/64");
      expect(rateLimitIpKey("::ffff:10.0.0.1%lo")).toBe("10.0.0.1");
    });

    describe("canonical form (RFC 5952)", () => {
      it.each([
        // The longest zero run is compressed, not the first one.
        ["2001:0:0:1::5", "2001:0:0:1::/64"],
        ["0:0:0:1::5", "0:0:0:1::/64"],
        ["::1:0:0:0:5", "0:0:0:1::/64"],
        // A single zero group is never "::".
        ["2001:db8:0:1::", "2001:db8:0:1::/64"],
        ["1:0:2:3::", "1:0:2:3::/64"],
        // No zero group in the prefix: the zero half is the run.
        ["ffff:ffff:ffff:ffff:1:2:3:4", "ffff:ffff:ffff:ffff::/64"],
        // Leading zeros go, letters go lowercase.
        ["00AB:0CD:000E:F::", "ab:cd:e:f::/64"],
      ])("writes %s as %s", (ip, expected) => {
        expect(rateLimitIpKey(ip)).toBe(expected);
      });

      it("matches the WHATWG URL serializer for 2,000 generated addresses", () => {
        // Seeded LCG: the same addresses every run. Zero groups are common
        // so every compression case comes up.
        let seed = 0x5eed;
        const next = () => {
          seed = (seed * 1_103_515_245 + 12_345) >>> 0;
          return seed;
        };
        // The high half of each draw: an LCG's low bits cycle quickly.
        const group = () => ((next() >>> 16) % 3 === 0 ? 0 : next() >>> 16);
        for (let n = 0; n < 2000; n += 1) {
          const groups = Array.from({ length: 8 }, group);
          // Spell the input the long way, upper case, leading zeros kept.
          const input = groups
            .map((g) => g.toString(16).toUpperCase().padStart(4, "0"))
            .join(":");
          const prefix = [...groups.slice(0, 4), 0, 0, 0, 0]
            .map((g) => g.toString(16))
            .join(":");
          const mapped =
            groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
          if (mapped) continue;
          const expected = new URL(`http://[${prefix}]/`).hostname.slice(1, -1);
          expect(rateLimitIpKey(input)).toBe(`${expected}/64`);
        }
      });
    });
  });

  describe("not an IP address", () => {
    it.each([
      "",
      "unknown",
      "-",
      "1.2.3",
      "01.2.3.4",
      "1::2::3",
      "[::1]",
      "2001:db8::g",
    ])("returns %p unchanged", (value) => {
      expect(rateLimitIpKey(value)).toBe(value);
    });
  });
});
