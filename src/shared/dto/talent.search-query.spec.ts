import { TALENT_SEARCH_QUERY_MAX, TalentSearchQuery } from "./talent";

describe("TalentSearchQuery — name query", () => {
  it("trims the name query", () => {
    expect(TalentSearchQuery.parse({ q: "  Nour  " }).q).toBe("Nour");
  });

  it("treats a blank name query as absent", () => {
    expect(TalentSearchQuery.parse({ q: "   " }).q).toBeUndefined();
    expect(TalentSearchQuery.parse({}).q).toBeUndefined();
  });

  it("rejects a name query over the limit", () => {
    const tooLong = "a".repeat(TALENT_SEARCH_QUERY_MAX + 1);
    expect(TalentSearchQuery.safeParse({ q: tooLong }).success).toBe(false);
  });
});
