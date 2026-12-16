import type { Project, Role } from "@prisma/client";

import {
  buildApprovedSnapshot,
  diffAgainstSnapshot,
  parseApprovedSnapshot,
} from "./project-review-diff";
import type { ProjectWithRoles } from "./project.mapper";

const APPROVED_AT = new Date("2026-10-01T10:00:00Z");

function role(overrides: Partial<Role> = {}): Role {
  return {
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

  it("shows no phantom type key change against a snapshot approved before keys existed", () => {
    const { typeKey: _dropped, ...fields } = snapshot.fields;
    const old = { ...snapshot, fields };
    expect(diffAgainstSnapshot(old, project())).toEqual([]);
    expect(diffAgainstSnapshot(old, project({ type: "TV" }))).toEqual([
      { field: "type", before: "FILM", after: "TV" },
    ]);
  });

  it("ignores snapshots it does not understand", () => {
    expect(parseApprovedSnapshot(null)).toBeNull();
    expect(parseApprovedSnapshot({ version: 99 })).toBeNull();
  });
});
