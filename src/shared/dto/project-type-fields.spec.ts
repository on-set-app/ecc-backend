import { CreditView, ProductionView } from "./credits";
import { DiscoverRoleProject, DiscoverRolesQuery } from "./discovery";
import { CreateProjectInput, ProjectView, UpdateProjectInput } from "./project";
import { SavedSearchFilters } from "./saved-search";

// =============================================================================
// Round 4 set 3 (contract §3.3, §3.5): project type keys on the wire. All
// additive: set-2 builds keep sending `type` and reading `type`/`projectType`.
// =============================================================================

const BASE = {
  title: "Feature film",
  description: "A long enough description for the schema to accept it.",
} as const;

describe("CreateProjectInput — project type", () => {
  it.each([
    ["typeKey", { typeKey: "TALK_SHOW" }],
    ["legacy type", { type: "FILM" }],
  ])("accepts %s alone", (_label, fields) => {
    expect(CreateProjectInput.safeParse({ ...BASE, ...fields }).success).toBe(
      true,
    );
  });

  it.each([
    ["names no type", {}],
    ["sends both", { typeKey: "TALK_SHOW", type: "TV" }],
  ])("refuses a project that %s (exactly one)", (_label, fields) => {
    const result = CreateProjectInput.safeParse({ ...BASE, ...fields });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["typeKey"]);
  });

  it("trims typeKey and refuses an empty or oversized one", () => {
    const parsed = CreateProjectInput.parse({ ...BASE, typeKey: " FILM " });
    expect(parsed.typeKey).toBe("FILM");
    for (const typeKey of ["   ", "K".repeat(65)]) {
      expect(CreateProjectInput.safeParse({ ...BASE, typeKey }).success).toBe(
        false,
      );
    }
  });

  it("still refuses an unknown legacy value", () => {
    expect(
      CreateProjectInput.safeParse({ ...BASE, type: "PODCAST" }).success,
    ).toBe(false);
  });
});

describe("UpdateProjectInput — project type", () => {
  it("accepts typeKey, type, both or neither", () => {
    for (const fields of [
      { typeKey: "SERIES" },
      { type: "TV" },
      { typeKey: "SERIES", type: "TV" },
      { title: "Renamed project" },
    ]) {
      expect(UpdateProjectInput.safeParse(fields).success).toBe(true);
    }
  });
});

describe("DiscoverRolesQuery — project type filters", () => {
  it.each([
    [{ projectType: "TV" }],
    [{ projectTypeKey: "TALK_SHOW" }],
    [{ projectTypeGroup: "tv" }],
    [{}],
  ])("accepts %o", (facet) => {
    expect(DiscoverRolesQuery.safeParse(facet).success).toBe(true);
  });

  it.each([
    [{ projectType: "TV", projectTypeKey: "TALK_SHOW" }],
    [{ projectTypeKey: "TALK_SHOW", projectTypeGroup: "tv" }],
    [{ projectType: "TV", projectTypeGroup: "tv" }],
  ])("refuses more than one: %o", (facets) => {
    expect(DiscoverRolesQuery.safeParse(facets).success).toBe(false);
  });

  it("keeps an unknown key or slug valid (it simply matches nothing)", () => {
    expect(
      DiscoverRolesQuery.parse({ projectTypeKey: "GONE_SINCE" }),
    ).toMatchObject({ projectTypeKey: "GONE_SINCE", sort: "MATCH", limit: 20 });
  });
});

describe("SavedSearchFilters — project type filters", () => {
  it("stores a key or a group, still strictly", () => {
    expect(SavedSearchFilters.parse({ projectTypeKey: "TALK_SHOW" })).toEqual({
      projectTypeKey: "TALK_SHOW",
    });
    expect(SavedSearchFilters.parse({ projectTypeGroup: "tv" })).toEqual({
      projectTypeGroup: "tv",
    });
    expect(SavedSearchFilters.safeParse({ sort: "NEWEST" }).success).toBe(
      false,
    );
  });

  it("keeps stored legacy searches readable", () => {
    expect(SavedSearchFilters.parse({ projectType: "FILM" })).toEqual({
      projectType: "FILM",
    });
  });

  it("holds at most one project type filter", () => {
    expect(
      SavedSearchFilters.safeParse({
        projectType: "FILM",
        projectTypeKey: "FILM",
      }).success,
    ).toBe(false);
  });
});

describe("views carry the key next to the legacy value", () => {
  it("ProjectView and DiscoverRoleProject require typeKey", () => {
    expect(ProjectView.shape.typeKey.safeParse("FILM").success).toBe(true);
    expect(DiscoverRoleProject.shape.typeKey.safeParse(undefined).success).toBe(
      false,
    );
  });

  it("CreditView and ProductionView require projectTypeKey", () => {
    expect(CreditView.shape.projectTypeKey.safeParse("FILM").success).toBe(
      true,
    );
    expect(
      ProductionView.shape.projectTypeKey.safeParse(undefined).success,
    ).toBe(false);
  });
});
