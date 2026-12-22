import { openableByProducer } from "./talent.repository";

// =============================================================================
// UX phase B3a — the saved-talent rule below the service: VERIFIED_PRODUCERS
// talent is opened to a verified producer only. The search's own rules are in
// search/search-sql.spec.ts.
// =============================================================================

describe("openableByProducer — visibility (UX phase B3a)", () => {
  const listed = (verified: boolean): unknown => {
    const where = openableByProducer({
      id: "p1",
      canSearchTalent: true,
      verified,
      minors: { switchOn: false, verifiedProducer: verified },
    });
    const [, openBy] = where.AND as [unknown, { OR: unknown[] }];
    return openBy.OR[0];
  };

  it("opens PUBLIC talent to any producer, VERIFIED_PRODUCERS to a verified one", () => {
    expect(listed(false)).toEqual({ visibility: { in: ["PUBLIC"] } });
    expect(listed(true)).toEqual({
      visibility: { in: ["PUBLIC", "VERIFIED_PRODUCERS"] },
    });
  });

  it("still opens any talent through a booking or a live application", () => {
    const where = openableByProducer({
      id: "p1",
      canSearchTalent: true,
      verified: false,
      minors: { switchOn: false, verifiedProducer: false },
    });
    const [, openBy] = where.AND as [unknown, { OR: unknown[] }];
    expect(openBy.OR).toHaveLength(3);
    expect(openBy.OR[1]).toHaveProperty("bookings");
    expect(openBy.OR[2]).toHaveProperty("applications");
  });
});
