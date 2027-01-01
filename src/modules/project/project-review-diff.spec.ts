import type { Project, Role } from "@prisma/client";

import { LEGACY_PROJECT_TYPE_MAP } from "@shared";

import {
  buildApprovedSnapshot,
  diffAgainstSnapshot,
  parseApprovedSnapshot,
} from "./project-review-diff";
import type { ProjectWithRoles } from "./project.mapper";

const APPROVED_AT = new Date("2026-10-01T10:00:00Z");

function role(overrides: Partial<Role> = {}): Role {
  return {
    heldAt: null,
    id: "r1",
    projectId: "p1",
    title: "Lead",
    headcount: 1,
    gender: "FEMALE",
    ageMin: 20,
    ageMax: 30,
    heightMinCm: null,
    heightMaxCm: null,
    weightMinKg: null,
    weightMaxKg: null,
    eyeColor: null,
    hairColor: null,
    build: null,
    clothingSize: null,
    languageLevel: null,
    experienceLevel: null,
    professionalLevel: null,
    licenceLevel: null,
    stuntLevel: null,
    accentLevel: null,
    category: "ACTOR",
    categories: ["ACTOR"],
    requiredSkills: [],
    preferredSkills: [],
    ageGroup: null,
    dialects: [],
    payStatus: "PAID",
    payAmountEgp: 5000,
    description: "The lead.",
    closedAt: null,
    autoClosedAt: null,
    createdAt: APPROVED_AT,
    ...overrides,
  };
}

function project(
  overrides: Partial<Project> = {},
  roles: Role[] = [role()],
): ProjectWithRoles {
  return {
    heldAt: null,
    heldFromStatus: null,
    id: "p1",
    producerId: "pp1",
    title: "Cairo Nights",
    type: "FILM",
    typeKey: "FILM",
    description: "A film.",
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    city: "Cairo",
    governorate: "Cairo",
    addressLine: null,
    lat: null,
    lng: null,
    status: "PENDING_REVIEW",
    applyDeadline: null,
    coverUrl: null,
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: true,
    closedAt: null,
    archivedAt: null,
    firstPublishedAt: null,
    submittedAt: null,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    createdAt: APPROVED_AT,
    updatedAt: APPROVED_AT,
    deletedAt: null,
    ...overrides,
    roles,
  };
}

describe("project re-review diff", () => {
  const snapshot = buildApprovedSnapshot(project(), APPROVED_AT);

  it("round-trips through JSON and reports no change for an untouched project", () => {
    const parsed = parseApprovedSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(parsed?.approvedAt).toBe(APPROVED_AT.toISOString());
    expect(diffAgainstSnapshot(parsed!, project())).toEqual([]);
  });

  it("lists project and role field changes since the approval", () => {
    const edited = project({ title: "Cairo Nights 2" }, [
      role({ payAmountEgp: 9000, gender: "MALE" }),
    ]);
    expect(diffAgainstSnapshot(snapshot, edited)).toEqual([
      { field: "title", before: "Cairo Nights", after: "Cairo Nights 2" },
      { field: "roles[Lead].gender", before: "FEMALE", after: "MALE" },
      { field: "roles[Lead].payAmountEgp", before: "5000", after: "9000" },
    ]);
  });

  it("reports added and removed roles", () => {
    const edited = project({}, [role({ id: "r2", title: "Extra" })]);
    expect(diffAgainstSnapshot(snapshot, edited)).toEqual([
      { field: "roles[Extra]", before: null, after: "added" },
      { field: "roles[Lead]", before: "present", after: "removed" },
    ]);
  });

  it("reports a type key change next to the legacy type (round 4 set 3)", () => {
    const edited = project({ typeKey: "TALK_SHOW", type: "TV" });
    expect(diffAgainstSnapshot(snapshot, edited)).toEqual([
      { field: "type", before: "FILM", after: "TV" },
      { field: "typeKey", before: "FILM", after: "TALK_SHOW" },
    ]);
  });

  describe("a snapshot approved before keys existed (no typeKey)", () => {
    // What the backfill gave the project: LEGACY_PROJECT_TYPE_MAP[type].
    const preDeploy = (type: "FILM" | "TV") => {
      const { typeKey: _dropped, ...fields } = buildApprovedSnapshot(
        project({ type, typeKey: LEGACY_PROJECT_TYPE_MAP[type] }),
        APPROVED_AT,
      ).fields;
      return { ...snapshot, fields };
    };

    it("shows no change for an untouched project", () => {
      expect(diffAgainstSnapshot(preDeploy("FILM"), project())).toEqual([]);
    });

    it("reports a move to a sibling key of the same legacy type", () => {
      const edited = project({ type: "TV", typeKey: "TALK_SHOW" });
      expect(diffAgainstSnapshot(preDeploy("TV"), edited)).toEqual([
        {
          field: "typeKey",
          before: LEGACY_PROJECT_TYPE_MAP.TV,
          after: "TALK_SHOW",
        },
      ]);
    });

    it("reports a move to another legacy type with both fields", () => {
      const edited = project({
        type: "TV",
        typeKey: LEGACY_PROJECT_TYPE_MAP.TV,
      });
      expect(diffAgainstSnapshot(preDeploy("FILM"), edited)).toEqual([
        { field: "type", before: "FILM", after: "TV" },
        {
          field: "typeKey",
          before: LEGACY_PROJECT_TYPE_MAP.FILM,
          after: LEGACY_PROJECT_TYPE_MAP.TV,
        },
      ]);
    });
  });

  it("derives the legacy type from the key: an admin legacyType change is no change", () => {
    const approved = buildApprovedSnapshot(
      project({ type: "TV", typeKey: "TALK_SHOW" }),
      APPROVED_AT,
    );
    const retyped = project({ type: "SOCIAL", typeKey: "TALK_SHOW" });
    expect(diffAgainstSnapshot(approved, retyped)).toEqual([]);
  });

  it("ignores snapshots it does not understand", () => {
    expect(parseApprovedSnapshot(null)).toBeNull();
    expect(parseApprovedSnapshot({ version: 99 })).toBeNull();
  });
});
