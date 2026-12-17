import type { Project, ProjectStatus } from "@prisma/client";

import { ProjectView } from "@shared";

import { toProjectView, type ProjectWithRoles } from "./project.mapper";

// =============================================================================
// toProjectView — canAddRoles (owner rule 2026-12-17).
// -----------------------------------------------------------------------------
// The same two checks as ProjectService.addRole: the status takes roles
// (PUBLISHED, or DRAFT with roles not frozen), and the apply deadline has not
// passed by the shared Cairo-day rule. January, so Cairo is UTC+2: the 15th's
// Cairo day runs 2026-01-14T22:00Z → 2026-01-15T22:00Z.
// =============================================================================

const DEADLINE = new Date("2026-01-15T00:00:00.000Z");
const BEFORE_DAY = new Date("2026-01-13T10:00:00.000Z");
const LATE_ON_DAY = new Date("2026-01-15T21:30:00.000Z"); // 23:30 in Cairo
const NEXT_CAIRO_DAY = new Date("2026-01-15T22:00:00.000Z"); // 00:00 next day

function project(overrides: Partial<Project> = {}): ProjectWithRoles {
  return {
    id: "pr1",
    producerId: "p1",
    title: "تجربة أداء",
    type: "FILM",
    typeKey: "FILM",
    description: "وصف للمشروع تجريبي للاختبار.",
    city: "Cairo",
    governorate: "Cairo",
    addressLine: null,
    coverUrl: null,
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    applyDeadline: null,
    lat: null,
    lng: null,
    status: "DRAFT",
    rolesFrozen: false,
    moderatedAt: null,
    moderatedBy: null,
    closedAt: null,
    firstPublishedAt: null,
    rejectionReason: null,
    hiddenAt: null,
    hiddenReason: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    ...overrides,
    roles: [],
  } as unknown as ProjectWithRoles;
}

const canAdd = (overrides: Partial<Project>, now: Date): boolean =>
  toProjectView(project(overrides), "OWNER", now).canAddRoles;

describe("toProjectView — canAddRoles", () => {
  describe("by status, with no deadline", () => {
    it.each([
      ["DRAFT", false, true],
      ["DRAFT", true, false],
      ["PUBLISHED", false, true],
      // A live project's roles are frozen; a live call still grows a role.
      ["PUBLISHED", true, true],
      ["PENDING_REVIEW", true, false],
      ["REJECTED", true, false],
      ["REJECTED", false, false],
      ["CLOSED", true, false],
    ] as Array<[ProjectStatus, boolean, boolean]>)(
      "%s with rolesFrozen=%s → %s",
      (status, rolesFrozen, expected) => {
        expect(canAdd({ status, rolesFrozen }, BEFORE_DAY)).toBe(expected);
      },
    );
  });

  describe("by deadline", () => {
    it.each(["DRAFT", "PUBLISHED"] as const)(
      "%s: true before the deadline day and late on it, false from the next Cairo day",
      (status) => {
        const p = { status, applyDeadline: DEADLINE };
        expect(canAdd(p, BEFORE_DAY)).toBe(true);
        expect(canAdd(p, LATE_ON_DAY)).toBe(true);
        expect(canAdd(p, new Date("2026-01-15T21:59:59.999Z"))).toBe(true);
        expect(canAdd(p, NEXT_CAIRO_DAY)).toBe(false);
        expect(canAdd(p, new Date("2026-06-01T12:00:00.000Z"))).toBe(false);
      },
    );

    it("goes by the Cairo day whatever time of day the deadline was encoded at", () => {
      // Cairo midnight of the 15th, which is still the 14th in UTC.
      const p = { applyDeadline: new Date("2026-01-14T22:00:00.000Z") };
      expect(canAdd(p, LATE_ON_DAY)).toBe(true);
      expect(canAdd(p, NEXT_CAIRO_DAY)).toBe(false);
    });

    it("never passes a null deadline (legacy rows)", () => {
      expect(
        canAdd({ status: "PUBLISHED", applyDeadline: null }, NEXT_CAIRO_DAY),
      ).toBe(true);
      expect(
        canAdd(
          { status: "DRAFT", applyDeadline: null },
          new Date("2099-01-01T00:00:00.000Z"),
        ),
      ).toBe(true);
    });

    it.each([
      ["PENDING_REVIEW", true],
      ["REJECTED", true],
      ["CLOSED", true],
      ["DRAFT", true],
    ] as Array<[ProjectStatus, boolean]>)(
      "stays false on %s (rolesFrozen=%s) before the deadline",
      (status, rolesFrozen) => {
        expect(
          canAdd({ status, rolesFrozen, applyDeadline: DEADLINE }, BEFORE_DAY),
        ).toBe(false);
      },
    );
  });

  it("is the same for the admin audience, and the view parses", () => {
    const p = project({ status: "PUBLISHED", applyDeadline: DEADLINE });
    const admin = toProjectView(p, "ADMIN", NEXT_CAIRO_DAY);
    expect(admin.canAddRoles).toBe(false);
    expect(ProjectView.parse(admin).canAddRoles).toBe(false);
    expect(ProjectView.parse(toProjectView(p, "OWNER", LATE_ON_DAY))).toEqual(
      expect.objectContaining({ canAddRoles: true }),
    );
  });

  it("reads the clock when no time is given", () => {
    const view = toProjectView(
      project({ applyDeadline: new Date(Date.now() - 3 * 86_400_000) }),
    );
    expect(view.canAddRoles).toBe(false);
  });
});
