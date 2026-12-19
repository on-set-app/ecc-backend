import { roleNotOpenReason, type RoleOpenFields } from "./role-open";

// =============================================================================
// roleNotOpenReason — the one "open role" rule for applying, inviting and the
// invite sheet. Each reason, and the order they are checked in.
// =============================================================================

// 12:00 Cairo on 2027-03-10 (UTC+2).
const NOW = new Date("2027-03-10T10:00:00.000Z");

function openRole(): RoleOpenFields {
  return {
    closedAt: null,
    ageMin: 20,
    ageMax: 35,
    project: {
      status: "PUBLISHED",
      shootEnd: new Date("2027-04-30T00:00:00.000Z"),
      applyDeadline: new Date("2027-03-20T00:00:00.000Z"),
      deletedAt: null,
      hiddenAt: null,
      producer: {
        deletedAt: null,
        hiddenAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
    },
  };
}

function withProject(
  patch: Partial<RoleOpenFields["project"]>,
): RoleOpenFields {
  const role = openRole();
  return { ...role, project: { ...role.project, ...patch } };
}

function withOwner(
  patch: Partial<RoleOpenFields["project"]["producer"]>,
): RoleOpenFields {
  const role = openRole();
  return withProject({ producer: { ...role.project.producer, ...patch } });
}

describe("roleNotOpenReason", () => {
  it("is null for an open role", () => {
    expect(roleNotOpenReason(openRole(), NOW)).toBeNull();
  });

  it("is null with no deadline and no shoot end", () => {
    expect(
      roleNotOpenReason(
        withProject({ applyDeadline: null, shootEnd: null }),
        NOW,
      ),
    ).toBeNull();
  });

  it.each([
    ["a DRAFT project", { status: "DRAFT" }],
    ["a CLOSED project", { status: "CLOSED" }],
    ["a deleted project", { deletedAt: new Date() }],
    ["a project hidden by moderation", { hiddenAt: new Date() }],
  ])("PROJECT_NOT_LIVE for %s", (_label, patch) => {
    expect(roleNotOpenReason(withProject(patch), NOW)).toBe("PROJECT_NOT_LIVE");
  });

  it("ROLE_CLOSED for a closed role", () => {
    expect(
      roleNotOpenReason({ ...openRole(), closedAt: new Date() }, NOW),
    ).toBe("ROLE_CLOSED");
  });

  it("DEADLINE_PASSED once the deadline's Cairo day is over", () => {
    const yesterday = withProject({
      applyDeadline: new Date("2027-03-09T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(yesterday, NOW)).toBe("DEADLINE_PASSED");
  });

  it("stays open through the whole deadline day", () => {
    const today = withProject({
      applyDeadline: new Date("2027-03-10T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(today, NOW)).toBeNull();
  });

  it("SHOOT_ENDED once the shoot's last Cairo day is over", () => {
    const ended = withProject({
      applyDeadline: null,
      shootEnd: new Date("2027-03-09T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(ended, NOW)).toBe("SHOOT_ENDED");
  });

  it.each([
    ["a deleted producer profile", { deletedAt: new Date() }],
    ["a producer hidden by moderation", { hiddenAt: new Date() }],
    [
      "a deleted producer account",
      { user: { deletedAt: new Date(), suspendedAt: null } },
    ],
    [
      "a suspended producer account",
      { user: { deletedAt: null, suspendedAt: new Date() } },
    ],
  ])("OWNER_UNAVAILABLE for %s", (_label, patch) => {
    expect(roleNotOpenReason(withOwner(patch), NOW)).toBe("OWNER_UNAVAILABLE");
  });

  it("AGE_RANGE_NOT_ADULT for a legacy range below 18", () => {
    expect(roleNotOpenReason({ ...openRole(), ageMin: 12 }, NOW)).toBe(
      "AGE_RANGE_NOT_ADULT",
    );
    expect(
      roleNotOpenReason({ ...openRole(), ageMin: null, ageMax: 16 }, NOW),
    ).toBe("AGE_RANGE_NOT_ADULT");
  });

  it("is null with no age range at all", () => {
    expect(
      roleNotOpenReason({ ...openRole(), ageMin: null, ageMax: null }, NOW),
    ).toBeNull();
  });

  it("checks in order: project, role, deadline, shoot, owner, age", () => {
    const everything: RoleOpenFields = {
      closedAt: new Date(),
      ageMin: 10,
      ageMax: 12,
      project: {
        status: "CLOSED",
        shootEnd: new Date("2027-01-01T00:00:00.000Z"),
        applyDeadline: new Date("2027-01-01T00:00:00.000Z"),
        deletedAt: null,
        hiddenAt: null,
        producer: {
          deletedAt: new Date(),
          hiddenAt: null,
          user: { deletedAt: null, suspendedAt: null },
        },
      },
    };
    expect(roleNotOpenReason(everything, NOW)).toBe("PROJECT_NOT_LIVE");
    const live = { ...everything.project, status: "PUBLISHED" };
    expect(roleNotOpenReason({ ...everything, project: live }, NOW)).toBe(
      "ROLE_CLOSED",
    );
    expect(
      roleNotOpenReason({ ...everything, closedAt: null, project: live }, NOW),
    ).toBe("DEADLINE_PASSED");
    expect(
      roleNotOpenReason(
        {
          ...everything,
          closedAt: null,
          project: { ...live, applyDeadline: null },
        },
        NOW,
      ),
    ).toBe("SHOOT_ENDED");
    expect(
      roleNotOpenReason(
        {
          ...everything,
          closedAt: null,
          project: { ...live, applyDeadline: null, shootEnd: null },
        },
        NOW,
      ),
    ).toBe("OWNER_UNAVAILABLE");
  });
});
