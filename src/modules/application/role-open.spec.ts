import { roleNotOpenReason, type RoleOpenFields } from "./role-open";

// =============================================================================
// roleNotOpenReason — the one "open role" rule for applying, inviting and the
// invite sheet. Each reason, and the order they are checked in.
// =============================================================================

// 12:00 Cairo on 2027-03-10 (UTC+2).
const NOW = new Date("2027-03-10T10:00:00.000Z");

// UX phase B7: the GUARDIAN_MINORS switch.
const OFF = { guardianMinors: false };
const ON = { guardianMinors: true };

function openRole(): RoleOpenFields {
  return {
    closedAt: null,
    ageMin: 20,
    ageMax: 35,
    ageGroup: null,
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
    expect(roleNotOpenReason(openRole(), NOW, OFF)).toBeNull();
  });

  it("is null with no deadline and no shoot end", () => {
    expect(
      roleNotOpenReason(
        withProject({ applyDeadline: null, shootEnd: null }),
        NOW,
        OFF,
      ),
    ).toBeNull();
  });

  it.each([
    ["a DRAFT project", { status: "DRAFT" }],
    ["a CLOSED project", { status: "CLOSED" }],
    ["a deleted project", { deletedAt: new Date() }],
    ["a project hidden by moderation", { hiddenAt: new Date() }],
  ])("PROJECT_NOT_LIVE for %s", (_label, patch) => {
    expect(roleNotOpenReason(withProject(patch), NOW, OFF)).toBe(
      "PROJECT_NOT_LIVE",
    );
  });

  it("ROLE_CLOSED for a closed role", () => {
    expect(
      roleNotOpenReason({ ...openRole(), closedAt: new Date() }, NOW, OFF),
    ).toBe("ROLE_CLOSED");
  });

  it("DEADLINE_PASSED once the deadline's Cairo day is over", () => {
    const yesterday = withProject({
      applyDeadline: new Date("2027-03-09T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(yesterday, NOW, OFF)).toBe("DEADLINE_PASSED");
  });

  it("stays open through the whole deadline day", () => {
    const today = withProject({
      applyDeadline: new Date("2027-03-10T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(today, NOW, OFF)).toBeNull();
  });

  it("SHOOT_ENDED once the shoot's last Cairo day is over", () => {
    const ended = withProject({
      applyDeadline: null,
      shootEnd: new Date("2027-03-09T00:00:00.000Z"),
    });
    expect(roleNotOpenReason(ended, NOW, OFF)).toBe("SHOOT_ENDED");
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
    expect(roleNotOpenReason(withOwner(patch), NOW, OFF)).toBe(
      "OWNER_UNAVAILABLE",
    );
  });

  it("AGE_RANGE_NOT_ADULT for a legacy range below 18", () => {
    expect(roleNotOpenReason({ ...openRole(), ageMin: 12 }, NOW, OFF)).toBe(
      "AGE_RANGE_NOT_ADULT",
    );
    expect(
      roleNotOpenReason({ ...openRole(), ageMin: null, ageMax: 16 }, NOW, OFF),
    ).toBe("AGE_RANGE_NOT_ADULT");
  });

  describe("UX phase B7: roles for guardian-managed minors", () => {
    const kid: RoleOpenFields = {
      ...openRole(),
      ageGroup: "KID",
      ageMin: 6,
      ageMax: 10,
    };

    // B7 review, finding 1: and only while the project's owner is verified
    // now (the fixture above carries no badge, which reads as unverified).
    const withBadge = (
      role: RoleOpenFields,
      badge: { verified: boolean; verificationExpiresAt: Date | null },
    ): RoleOpenFields => ({
      ...role,
      project: {
        ...role.project,
        producer: { ...role.project.producer, ...badge },
      },
    });
    const LIVE = { verified: true, verificationExpiresAt: null };
    const verifiedKid = withBadge(kid, LIVE);

    it("are open under 18 with the switch on", () => {
      expect(roleNotOpenReason(verifiedKid, NOW, ON)).toBeNull();
    });

    it("stay AGE_RANGE_NOT_ADULT with the switch off, as today", () => {
      expect(roleNotOpenReason(kid, NOW, OFF)).toBe("AGE_RANGE_NOT_ADULT");
    });

    it("leave the adult rule on every other role with the switch on", () => {
      expect(roleNotOpenReason({ ...openRole(), ageMin: 12 }, NOW, ON)).toBe(
        "AGE_RANGE_NOT_ADULT",
      );
      expect(
        roleNotOpenReason(
          { ...openRole(), ageGroup: "ADULT", ageMax: 16 },
          NOW,
          ON,
        ),
      ).toBe("AGE_RANGE_NOT_ADULT");
    });

    it("still apply every other reason to them", () => {
      expect(roleNotOpenReason({ ...kid, closedAt: new Date() }, NOW, ON)).toBe(
        "ROLE_CLOSED",
      );
    });

    describe("B7 review: the project owner verified now", () => {
      it.each([
        ["never verified", { verified: false, verificationExpiresAt: null }],
        [
          "a badge past its expiry",
          {
            verified: true,
            verificationExpiresAt: new Date("2027-03-10T09:59:00.000Z"),
          },
        ],
      ])("OWNER_NOT_VERIFIED with an owner %s", (_label, badge) => {
        expect(roleNotOpenReason(withBadge(kid, badge), NOW, ON)).toBe(
          "OWNER_NOT_VERIFIED",
        );
      });

      it("OWNER_NOT_VERIFIED for a row read without the badge (fails closed)", () => {
        expect(roleNotOpenReason(kid, NOW, ON)).toBe("OWNER_NOT_VERIFIED");
      });

      it("open again once the badge is renewed", () => {
        const renewed = withBadge(kid, {
          verified: true,
          verificationExpiresAt: new Date("2027-03-10T10:01:00.000Z"),
        });
        expect(roleNotOpenReason(renewed, NOW, ON)).toBeNull();
      });

      it("a suspended owner is still OWNER_UNAVAILABLE first", () => {
        const suspended = withBadge(kid, LIVE);
        const role = {
          ...suspended,
          project: {
            ...suspended.project,
            producer: {
              ...suspended.project.producer,
              user: { deletedAt: null, suspendedAt: new Date() },
            },
          },
        };
        expect(roleNotOpenReason(role, NOW, ON)).toBe("OWNER_UNAVAILABLE");
      });

      it("switch off: the badge changes nothing", () => {
        for (const badge of [
          LIVE,
          { verified: false, verificationExpiresAt: null },
        ]) {
          expect(roleNotOpenReason(withBadge(kid, badge), NOW, OFF)).toBe(
            "AGE_RANGE_NOT_ADULT",
          );
          expect(
            roleNotOpenReason(withBadge(openRole(), badge), NOW, OFF),
          ).toBeNull();
        }
      });
    });

    // B7 review, finding 2: a KID row whose ages break the KID rule is a
    // legacy KID role: with the switch on it answers as with it off, for
    // adults (open where its range allows) and whatever the owner's badge.
    describe("B7 review: legacy KID roles", () => {
      it.each([
        ["no ages", null, null, null],
        ["an adult range", 20, 30, null],
        ["no upper age, adult lower", 18, null, null],
        ["a mixed range", 10, 25, "AGE_RANGE_NOT_ADULT"],
        ["no upper age, child lower", 8, null, "AGE_RANGE_NOT_ADULT"],
      ] as const)(
        "%s: the switch-off answer (%s-%s → %s)",
        (_label, ageMin, ageMax, expected) => {
          const legacy: RoleOpenFields = {
            ...openRole(),
            ageGroup: "KID",
            ageMin,
            ageMax,
          };
          for (const badge of [
            LIVE,
            { verified: false, verificationExpiresAt: null },
          ]) {
            const role = withBadge(legacy, badge);
            expect(roleNotOpenReason(role, NOW, ON)).toBe(expected);
            expect(roleNotOpenReason(role, NOW, OFF)).toBe(expected);
          }
        },
      );
    });
  });

  it("is null with no age range at all", () => {
    expect(
      roleNotOpenReason(
        { ...openRole(), ageMin: null, ageMax: null },
        NOW,
        OFF,
      ),
    ).toBeNull();
  });

  it("checks in order: project, role, deadline, shoot, owner, age", () => {
    const everything: RoleOpenFields = {
      closedAt: new Date(),
      ageMin: 10,
      ageMax: 12,
      ageGroup: null,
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
    expect(roleNotOpenReason(everything, NOW, OFF)).toBe("PROJECT_NOT_LIVE");
    const live = { ...everything.project, status: "PUBLISHED" };
    expect(roleNotOpenReason({ ...everything, project: live }, NOW, OFF)).toBe(
      "ROLE_CLOSED",
    );
    expect(
      roleNotOpenReason(
        { ...everything, closedAt: null, project: live },
        NOW,
        OFF,
      ),
    ).toBe("DEADLINE_PASSED");
    expect(
      roleNotOpenReason(
        {
          ...everything,
          closedAt: null,
          project: { ...live, applyDeadline: null },
        },
        NOW,
        OFF,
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
        OFF,
      ),
    ).toBe("OWNER_UNAVAILABLE");
  });
});
