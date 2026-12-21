import {
  PROJECT_PERMISSION_MATRIX,
  ProjectActionValues,
  projectPermissionAllows,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import { fakeProjectAccess } from "../../../test/helpers/project-access";

import { ProjectAccessService } from "./project-access.service";
import { ProjectPermissionDeniedError } from "./project-team.errors";

// =============================================================================
// ProjectAccessService (UX phase B6): the one permission check. Owner by
// producer profile, members by their row, strangers 404, members without the
// permission 403 PROJECT_PERMISSION_DENIED.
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
    ).resolves.toBe("OWNER");
    expect(prisma.projectMember.findUnique).not.toHaveBeenCalled();
  });

  it("reads a member's permission from their row, and null for anyone else", async () => {
    const { access } = makeAccess();

    await expect(
      access.permissionOn("u-editor", "pr-e", PROJECT),
    ).resolves.toBe("EDITOR");
    await expect(access.permissionOn("u-viewer", null, PROJECT)).resolves.toBe(
      "VIEWER",
    );
    await expect(
      access.permissionOn("u-stranger", "pr-s", PROJECT),
    ).resolves.toBeNull();
  });

  it("reads the row on every call: a removal or a downgrade applies at once", async () => {
    const { access, team } = makeAccess();
    await expect(access.permissionOn("u-editor", null, PROJECT)).resolves.toBe(
      "EDITOR",
    );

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
    expect(access.require("REVIEWER", "APPLICANT_SHORTLIST", "x")).toBe(
      "REVIEWER",
    );
    expect(access.require("OWNER", "TEAM_MANAGE", "x")).toBe("OWNER");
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

describe("ProjectAccessService list filters", () => {
  it("owned or a member whose permission allows the action", () => {
    const { access } = makeAccess();
    expect(access.projectsWhere("u1", "BOOKING_VIEW")).toEqual({
      OR: [
        { producer: { userId: "u1" } },
        {
          members: {
            some: {
              userId: "u1",
              permission: { in: ["EDITOR", "REVIEWER", "VIEWER"] },
            },
          },
        },
      ],
    });
    expect(access.memberProjectsWhere("u1", "TALENT_INVITE")).toEqual({
      members: { some: { userId: "u1", permission: { in: ["EDITOR"] } } },
    });
  });

  it("owned only when no member permission allows the action", () => {
    const { access } = makeAccess();
    expect(access.projectsWhere("u1", "PROJECT_CLOSE")).toEqual({
      producer: { userId: "u1" },
    });
    expect(access.memberProjectsWhere("u1", "TEAM_MANAGE")).toBeNull();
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
