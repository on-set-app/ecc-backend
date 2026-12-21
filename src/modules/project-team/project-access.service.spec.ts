import {
  PROJECT_PERMISSION_MATRIX,
  ProjectActionValues,
  projectPermissionAllows,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import { fakeProjectAccess } from "../../../test/helpers/project-access";

import {
  hiddenFromMember,
  ProjectAccessService,
} from "./project-access.service";
import {
  ProjectOwnerUnavailableError,
  ProjectPermissionDeniedError,
} from "./project-team.errors";

// =============================================================================
// ProjectAccessService (UX phase B6): the one permission check. Owner by
// producer profile, members by their row, strangers 404, members without the
// permission 403 PROJECT_PERMISSION_DENIED, members of an unavailable owner
// 403 PROJECT_OWNER_UNAVAILABLE outside the owner's reads.
// =============================================================================

const PROJECT = { id: "p1", producerId: "pr-owner" };

function makeAccess() {
  return fakeProjectAccess({
    projects: { p1: { producerId: "pr-owner", userId: "u-owner" } },
    members: {
      "p1:u-editor": "EDITOR",
      "p1:u-reviewer": "REVIEWER",
      "p1:u-viewer": "VIEWER",
    },
  });
}

const OWNER_GRANT = { permission: "OWNER", ownerUnavailable: false } as const;

describe("ProjectAccessService.permissionOn", () => {
  it("answers the owner from the producer profile, without a query", async () => {
    const prisma = {
      projectMember: {
        findUnique: jest.fn().mockRejectedValue(new Error("no query")),
      },
    };
    const access = new ProjectAccessService(prisma as unknown as PrismaService);

    await expect(
      access.permissionOn("u-owner", "pr-owner", PROJECT),
    ).resolves.toEqual(OWNER_GRANT);
    expect(prisma.projectMember.findUnique).not.toHaveBeenCalled();
  });

  it("reads a member's permission from their row, and null for anyone else", async () => {
    const { access } = makeAccess();

    await expect(
      access.permissionOn("u-editor", "pr-e", PROJECT),
    ).resolves.toEqual({ permission: "EDITOR", ownerUnavailable: false });
    await expect(
      access.permissionOn("u-viewer", null, PROJECT),
    ).resolves.toMatchObject({ permission: "VIEWER" });
    await expect(
      access.permissionOn("u-stranger", "pr-s", PROJECT),
    ).resolves.toBeNull();
  });

  it("reads the row on every call: a removal or a downgrade applies at once", async () => {
    const { access, team } = makeAccess();
    await expect(
      access.permissionOn("u-editor", null, PROJECT),
    ).resolves.toMatchObject({ permission: "EDITOR" });

    team.members["p1:u-editor"] = "VIEWER";
    await expect(
      access.check("u-editor", null, PROJECT, "ROLE_EDIT", "Role not found"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);

    delete team.members["p1:u-editor"];
    await expect(
      access.check(
        "u-editor",
        null,
        PROJECT,
        "PROJECT_VIEW",
        "Project not found",
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("ProjectAccessService.check / require", () => {
  it("404 with the caller's message for no access", async () => {
    const { access } = makeAccess();
    const err = await access
      .check("u-stranger", "pr-s", PROJECT, "PROJECT_VIEW", "Booking not found")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as NotFoundError).title).toBe("Booking not found");
  });

  it("403 PROJECT_PERMISSION_DENIED with the permission and action", async () => {
    const { access } = makeAccess();
    const err = await access
      .check(
        "u-reviewer",
        "pr-r",
        PROJECT,
        "OFFER_SEND",
        "Application not found",
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectPermissionDeniedError);
    expect((err as ProjectPermissionDeniedError).status).toBe(403);
    expect((err as ProjectPermissionDeniedError).params).toEqual({
      permission: "REVIEWER",
      action: "OFFER_SEND",
    });
  });

  it("returns the permission when the action is allowed", async () => {
    const { access } = makeAccess();
    expect(
      access.require(
        { permission: "REVIEWER", ownerUnavailable: false },
        "APPLICANT_SHORTLIST",
        "x",
      ),
    ).toBe("REVIEWER");
    expect(access.require(OWNER_GRANT, "TEAM_MANAGE", "x")).toBe("OWNER");
  });
});

describe("ProjectAccessService: the owner's standing", () => {
  function withOwner(standing: {
    suspended?: boolean;
    hidden?: boolean;
    deleted?: boolean;
  }) {
    return fakeProjectAccess({
      projects: {
        p1: { producerId: "pr-owner", userId: "u-owner", ...standing },
      },
      members: { "p1:u-editor": "EDITOR", "p1:u-viewer": "VIEWER" },
    });
  }

  it.each([
    ["suspended", { suspended: true }],
    ["hidden by moderation", { hidden: true }],
  ])(
    "owner %s: members keep the owner's reads, every other action is 403 PROJECT_OWNER_UNAVAILABLE",
    async (_label, standing) => {
      const { access } = withOwner(standing);
      for (const action of [
        "PROJECT_VIEW",
        "APPLICANT_VIEW",
        "NOTE_VIEW",
        "BOOKING_VIEW",
        "TEAM_VIEW",
      ] as const) {
        await expect(
          access.check("u-editor", "pr-e", PROJECT, action, "x"),
        ).resolves.toBe("EDITOR");
      }
      await expect(
        access.checkById("u-viewer", "p1", "TEAM_LEAVE"),
      ).resolves.toMatchObject({ permission: "VIEWER" });
      for (const action of [
        "PROJECT_EDIT",
        "APPLICANT_SHORTLIST",
        "NOTE_WRITE",
        "OFFER_SEND",
        "TALENT_INVITE",
        "CLIENT_LINK_MANAGE",
        "MESSAGE",
        "APPLICATIONS_MARK_SEEN",
      ] as const) {
        const err = await access
          .check("u-editor", "pr-e", PROJECT, action, "x")
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ProjectOwnerUnavailableError);
        expect((err as ProjectOwnerUnavailableError).status).toBe(403);
        expect((err as ProjectOwnerUnavailableError).params).toEqual({
          action,
        });
      }
      await expect(
        access.checkById("u-editor", "p1", "PROJECT_EDIT"),
      ).rejects.toBeInstanceOf(ProjectOwnerUnavailableError);
    },
  );

  it("a member's own permission is still checked first (403 PROJECT_PERMISSION_DENIED)", async () => {
    const { access } = withOwner({ suspended: true });
    await expect(
      access.check("u-viewer", "pr-v", PROJECT, "OFFER_SEND", "x"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
  });

  it("owner deleted: no member access at all (404)", async () => {
    const { access } = withOwner({ deleted: true });
    await expect(
      access.permissionOn("u-editor", "pr-e", PROJECT),
    ).resolves.toBeNull();
    await expect(
      access.checkById("u-viewer", "p1", "PROJECT_VIEW"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      access.memberProjects("u-viewer", "PROJECT_VIEW"),
    ).resolves.toEqual([]);
  });

  it("memberProjects lists a project with an unavailable owner for reads only", async () => {
    const { access } = withOwner({ hidden: true });
    await expect(
      access.memberProjects("u-editor", "BOOKING_VIEW"),
    ).resolves.toEqual([{ id: "p1", producerId: "pr-owner" }]);
    await expect(
      access.memberProjects("u-editor", "TALENT_INVITE"),
    ).resolves.toEqual([]);
  });
});

describe("ProjectAccessService.checkById", () => {
  it("returns the owner and the caller's permission", async () => {
    const { access } = makeAccess();
    await expect(
      access.checkById("u-viewer", "p1", "TEAM_VIEW"),
    ).resolves.toEqual({
      projectId: "p1",
      ownerProducerId: "pr-owner",
      ownerUserId: "u-owner",
      permission: "VIEWER",
    });
    await expect(
      access.checkById("u-owner", "p1", "TEAM_MANAGE"),
    ).resolves.toMatchObject({ permission: "OWNER" });
  });

  it("404 for a stranger and for a missing project, 403 for a member", async () => {
    const { access } = makeAccess();
    await expect(
      access.checkById("u-stranger", "p1", "PROJECT_VIEW"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      access.checkById("u-owner", "p-missing", "PROJECT_VIEW"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      access.checkById("u-editor", "p1", "TEAM_MANAGE"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
  });

  it("refuses the owner TEAM_LEAVE (an owner is not a member)", async () => {
    const { access } = makeAccess();
    await expect(
      access.checkById("u-owner", "p1", "TEAM_LEAVE"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
  });
});

describe("ProjectAccessService.mayAct", () => {
  it("is checkById as a yes or no", async () => {
    const { access } = makeAccess();
    await expect(
      access.mayAct("u-owner", "p1", "CLIENT_LINK_MANAGE"),
    ).resolves.toBe(true);
    await expect(
      access.mayAct("u-editor", "p1", "CLIENT_LINK_MANAGE"),
    ).resolves.toBe(true);
    await expect(
      access.mayAct("u-reviewer", "p1", "CLIENT_LINK_MANAGE"),
    ).resolves.toBe(false);
    await expect(
      access.mayAct("u-stranger", "p1", "CLIENT_LINK_MANAGE"),
    ).resolves.toBe(false);
    await expect(
      access.mayAct("u-owner", "p-missing", "PROJECT_VIEW"),
    ).resolves.toBe(false);
  });
});

describe("ProjectAccessService.memberProjects", () => {
  it("the caller's member projects whose permission allows the action", async () => {
    const { access } = makeAccess();
    await expect(
      access.memberProjects("u-reviewer", "BOOKING_VIEW"),
    ).resolves.toEqual([{ id: "p1", producerId: "pr-owner" }]);
    await expect(
      access.memberProjects("u-reviewer", "TALENT_INVITE"),
    ).resolves.toEqual([]);
    await expect(
      access.memberProjects("u-stranger", "BOOKING_VIEW"),
    ).resolves.toEqual([]);
  });

  it("no query when no member permission allows the action", async () => {
    const prisma = {
      projectMember: {
        findMany: jest.fn().mockRejectedValue(new Error("no query")),
      },
    };
    const access = new ProjectAccessService(prisma as unknown as PrismaService);
    await expect(access.memberProjects("u1", "TEAM_MANAGE")).resolves.toEqual(
      [],
    );
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });
});

describe("hiddenFromMember", () => {
  it("hides a talent who blocked a member's own producer profile, never from the owner", () => {
    expect(hiddenFromMember(["pr-m"], "pr-m", "pr-owner")).toBe(true);
    expect(hiddenFromMember(["pr-x"], "pr-m", "pr-owner")).toBe(false);
    expect(hiddenFromMember(["pr-owner"], "pr-owner", "pr-owner")).toBe(false);
  });
});

describe("PROJECT_PERMISSION_MATRIX", () => {
  it("names every action, and the owner may take all but TEAM_LEAVE", () => {
    for (const action of ProjectActionValues) {
      expect(PROJECT_PERMISSION_MATRIX[action]).toBeDefined();
      expect(projectPermissionAllows("OWNER", action)).toBe(
        action !== "TEAM_LEAVE",
      );
    }
  });

  it("is nested: a viewer's rights are a reviewer's, a reviewer's an editor's", () => {
    for (const action of ProjectActionValues) {
      if (
        projectPermissionAllows("VIEWER", action) &&
        action !== "TEAM_LEAVE"
      ) {
        expect(projectPermissionAllows("REVIEWER", action)).toBe(true);
      }
      if (projectPermissionAllows("REVIEWER", action)) {
        expect(projectPermissionAllows("EDITOR", action)).toBe(true);
      }
    }
  });

  it("keeps a viewer read-only", () => {
    const viewerMay = ProjectActionValues.filter((a) =>
      projectPermissionAllows("VIEWER", a),
    );
    expect(viewerMay).toEqual([
      "PROJECT_VIEW",
      "APPLICATIONS_MARK_SEEN",
      "APPLICANT_VIEW",
      "NOTE_VIEW",
      "BOOKING_VIEW",
      "TEAM_VIEW",
      "TEAM_LEAVE",
    ]);
  });
});
