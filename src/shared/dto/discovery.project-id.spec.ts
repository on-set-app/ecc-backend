import { DiscoverRolesQuery } from "./discovery";
import { SavedSearchFilters } from "./saved-search";

// Round 4 set 3: the talent Project page lists one project's open roles via
// GET /v1/discover/roles?projectId=…; a saved search never stores it.
describe("DiscoverRolesQuery.projectId", () => {
  it("accepts a project id and trims it", () => {
    const q = DiscoverRolesQuery.parse({ projectId: " cmabc123 " });
    expect(q.projectId).toBe("cmabc123");
  });

  it("is optional", () => {
    expect(DiscoverRolesQuery.parse({}).projectId).toBeUndefined();
  });

  it("rejects an empty or oversized id", () => {
    expect(DiscoverRolesQuery.safeParse({ projectId: "  " }).success).toBe(
      false,
    );
    expect(
      DiscoverRolesQuery.safeParse({ projectId: "x".repeat(65) }).success,
    ).toBe(false);
  });

  it("is not a saved-search filter", () => {
    expect(
      SavedSearchFilters.safeParse({ projectId: "cmabc123" }).success,
    ).toBe(false);
  });
});
