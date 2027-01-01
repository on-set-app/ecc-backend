import { MarkTabBadgeSeenInput, TabBadges } from "./badges";

describe("MarkTabBadgeSeenInput", () => {
  it("takes roles, and projects with or without a roleId", () => {
    expect(MarkTabBadgeSeenInput.parse({ tab: "roles" })).toEqual({
      tab: "roles",
    });
    expect(MarkTabBadgeSeenInput.parse({ tab: "projects" })).toEqual({
      tab: "projects",
    });
    expect(
      MarkTabBadgeSeenInput.parse({ tab: "projects", roleId: " rol_1 " }),
    ).toEqual({ tab: "projects", roleId: "rol_1" });
  });

  it("refuses other tabs, no tab and an empty roleId", () => {
    for (const body of [
      {},
      { tab: "today" },
      { tab: "messages" },
      { tab: "profile" },
      { tab: "projects", roleId: "  " },
    ]) {
      expect(MarkTabBadgeSeenInput.safeParse(body).success).toBe(false);
    }
  });
});

describe("TabBadges", () => {
  it("has a number for messages and a number or null for each other tab", () => {
    expect(
      TabBadges.safeParse({ messages: 0, roles: 1, today: 2, projects: null })
        .success,
    ).toBe(true);
    expect(
      TabBadges.safeParse({ messages: null, roles: 1, today: 2, projects: 0 })
        .success,
    ).toBe(false);
    expect(
      TabBadges.safeParse({ messages: 0, roles: -1, today: 0, projects: null })
        .success,
    ).toBe(false);
  });
});
