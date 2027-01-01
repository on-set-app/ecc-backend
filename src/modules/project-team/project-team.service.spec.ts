// PushService imports the ESM-only expo-server-sdk; jest's CommonJS
// transform cannot load it, and nothing here pushes.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import type { ProjectInvite } from "@prisma/client";

import { ErrorCodes } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ProducerProfileRequiredError } from "../../common/errors/domain-errors";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { EmailPort } from "../auth/ports/email.port";
import type { NotificationSender } from "../notification/notification.sender";
import type { ProjectService } from "../project/project.service";

import {
  ProjectInviteEmailUnverifiedError,
  ProjectPermissionDeniedError,
} from "./project-team.errors";
import type {
  ProjectMemberRow,
  ProjectTeamRepository,
  ProjectTeamRow,
} from "./project-team.repository";
import { ProjectTeamService } from "./project-team.service";

// =============================================================================
// ProjectTeamService (UX phase B6): who may manage, see and leave a team, the
// owner-only parts of the team view, and invite delivery without
// enumeration (the email always goes, a bell row only to a proven producer).
// Row rules and races are covered by test/integration/project-team.spec.ts.
// =============================================================================

const NOW = new Date("2026-12-21T10:00:00.000Z");

function invite(over: Partial<ProjectInvite> = {}): ProjectInvite {
  return {
    id: "inv1",
    projectId: "p1",
    email: "new@example.com",
    permission: "REVIEWER",
    status: "PENDING",
    invitedByUserId: "u-owner",
    expiresAt: new Date("2027-01-04T10:00:00.000Z"),
    sendCount: 1,
    lastSentAt: NOW,
    respondedAt: null,
    acceptedUserId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function member(over: Partial<ProjectMemberRow> = {}): ProjectMemberRow {
  return {
    userId: "u-editor",
    permission: "EDITOR",
    createdAt: NOW,
    user: {
      email: "editor@example.com",
      producerProfile: { companyName: "Editor Co", logoUrl: null },
    },
    ...over,
  };
}

const TEAM: ProjectTeamRow = {
  id: "p1",
  title: "Summer campaign",
  producer: { userId: "u-owner", companyName: "Owner Co", logoUrl: null },
  members: [member()],
};

const SENT = {
  invite: invite(),
  projectTitle: "Summer campaign",
  titleReviewed: true,
  companyName: "Owner Co",
};

function makeService(
  owner: { suspended?: boolean; hidden?: boolean; deleted?: boolean } = {},
) {
  const { access } = fakeProjectAccess({
    projects: { p1: { producerId: "pr-owner", userId: "u-owner", ...owner } },
    members: { "p1:u-editor": "EDITOR", "p1:u-viewer": "VIEWER" },
  });
  const repo = {
    findTeam: jest.fn().mockResolvedValue(TEAM),
    listInvites: jest.fn().mockResolvedValue([invite()]),
    findUser: jest.fn().mockResolvedValue({
      email: "owner@example.com",
      emailVerifiedAt: NOW,
      locale: "en",
      producerProfile: { companyName: "Owner Co" },
    }),
    findAccountByEmail: jest.fn().mockResolvedValue(null),
    createInvite: jest.fn().mockResolvedValue(SENT),
    resendInvite: jest.fn().mockResolvedValue(SENT),
    revokeInvite: jest.fn().mockResolvedValue(undefined),
    listPendingForEmail: jest.fn().mockResolvedValue([]),
    acceptInvite: jest.fn().mockResolvedValue({
      projectId: "p1",
      projectTitle: "Summer campaign",
      ownerUserId: "u-owner",
    }),
    declineInvite: jest.fn().mockResolvedValue(undefined),
    updateMemberPermission: jest.fn().mockResolvedValue(member()),
    removeMember: jest.fn().mockResolvedValue(true),
    takeInviteEmailSlot: jest.fn().mockResolvedValue(true),
    isHeldAccountEmail: jest.fn().mockResolvedValue(false),
  };
  const projects = {
    getOne: jest.fn().mockResolvedValue({ id: "p1", myPermission: "EDITOR" }),
  };
  const notifications = { send: jest.fn().mockResolvedValue(undefined) };
  const email = {
    sendProjectInvite: jest.fn().mockResolvedValue(undefined),
  };
  const svc = new ProjectTeamService(
    repo as unknown as ProjectTeamRepository,
    access,
    projects as unknown as ProjectService,
    notifications as unknown as NotificationSender,
    email as unknown as EmailPort,
  );
  return { svc, repo, projects, notifications, email };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate"] });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("ProjectTeamService.getTeam", () => {
  it("shows the owner the invites and the members' emails", async () => {
    const { svc, repo } = makeService();
    const view = await svc.getTeam("u-owner", "p1");

    expect(view.myPermission).toBe("OWNER");
    expect(view.maxTeamSize).toBe(20);
    expect(view.owner).toEqual({
      userId: "u-owner",
      name: "Owner Co",
      logoUrl: null,
      permission: "OWNER",
    });
    expect(view.members).toEqual([
      {
        userId: "u-editor",
        name: "Editor Co",
        logoUrl: null,
        permission: "EDITOR",
        joinedAt: NOW.toISOString(),
        email: "editor@example.com",
      },
    ]);
    expect(view.invites).toHaveLength(1);
    expect(repo.listInvites).toHaveBeenCalledWith("p1", 50);
  });

  it("shows a member the team without invites or emails", async () => {
    const { svc, repo } = makeService();
    const view = await svc.getTeam("u-viewer", "p1");

    expect(view.myPermission).toBe("VIEWER");
    expect(view.invites).toBeNull();
    expect(view.members[0]).not.toHaveProperty("email");
    expect(repo.listInvites).not.toHaveBeenCalled();
  });

  it("404 for a producer with no access", async () => {
    const { svc } = makeService();
    await expect(svc.getTeam("u-stranger", "p1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("reads a PENDING invite past its expiry as EXPIRED", async () => {
    const { svc, repo } = makeService();
    repo.listInvites.mockResolvedValue([
      invite({ expiresAt: new Date("2026-12-20T10:00:00.000Z") }),
    ]);
    const view = await svc.getTeam("u-owner", "p1");
    expect(view.invites?.[0]?.status).toBe("EXPIRED");
  });
});

describe("ProjectTeamService.createInvite", () => {
  const input = { email: "new@example.com", permission: "REVIEWER" as const };

  it("is the owner's alone: 403 for a member, 404 for a stranger", async () => {
    const { svc, repo } = makeService();
    await expect(
      svc.createInvite("u-editor", "p1", input),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
    await expect(
      svc.createInvite("u-stranger", "p1", input),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.createInvite).not.toHaveBeenCalled();
  });

  it("emails an address with no account, in the owner's language, and rings no bell", async () => {
    const { svc, repo, email, notifications } = makeService();
    const view = await svc.createInvite("u-owner", "p1", input);

    expect(repo.createInvite).toHaveBeenCalledWith({
      projectId: "p1",
      ownerUserId: "u-owner",
      email: "new@example.com",
      permission: "REVIEWER",
      now: NOW,
    });
    expect(email.sendProjectInvite).toHaveBeenCalledWith({
      to: "new@example.com",
      companyName: "Owner Co",
      projectTitle: "Summer campaign",
      permission: "REVIEWER",
      locale: "en",
      expiresInDays: 14,
    });
    expect(notifications.send).not.toHaveBeenCalled();
    expect(view).toMatchObject({ id: "inv1", status: "PENDING", sendCount: 1 });
  });

  it("adds a bell row for a producer who has proven the address, in their language", async () => {
    const { svc, repo, email, notifications } = makeService();
    repo.findAccountByEmail.mockResolvedValue({
      id: "u-new",
      role: "PRODUCER",
      emailVerifiedAt: NOW,
      locale: "ar",
    });
    await svc.createInvite("u-owner", "p1", input);

    expect(email.sendProjectInvite).toHaveBeenCalledWith(
      expect.objectContaining({ locale: "ar" }),
    );
    expect(notifications.send).toHaveBeenCalledWith({
      type: "PROJECT_TEAM_INVITE",
      recipientUserId: "u-new",
      tokens: { producer: "Owner Co", project: "Summer campaign" },
      subjectType: "project",
      subjectId: "p1",
      actionRoute: "/project-invites",
    });
  });

  it.each([
    ["a talent account", { role: "TALENT", emailVerifiedAt: NOW }],
    ["an unproven address", { role: "PRODUCER", emailVerifiedAt: null }],
  ])("rings no bell for %s, but the email still goes", async (_, account) => {
    const { svc, repo, email, notifications } = makeService();
    repo.findAccountByEmail.mockResolvedValue({
      id: "u-x",
      locale: "ar",
      ...account,
    });
    await svc.createInvite("u-owner", "p1", input);
    expect(email.sendProjectInvite).toHaveBeenCalledTimes(1);
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it("keeps the invite when the email provider refuses (the owner can resend)", async () => {
    const { svc, email } = makeService();
    email.sendProjectInvite.mockRejectedValue(new Error("provider down"));
    await expect(
      svc.createInvite("u-owner", "p1", input),
    ).resolves.toMatchObject({ id: "inv1" });
  });

  it("leaves the title out of the email until moderation has passed it", async () => {
    const { svc, repo, email, notifications } = makeService();
    repo.createInvite.mockResolvedValue({ ...SENT, titleReviewed: false });
    repo.findAccountByEmail.mockResolvedValue({
      id: "u-new",
      role: "PRODUCER",
      emailVerifiedAt: NOW,
      locale: "en",
    });
    await svc.createInvite("u-owner", "p1", input);
    expect(email.sendProjectInvite).toHaveBeenCalledWith(
      expect.objectContaining({ projectTitle: null }),
    );
    // In the app, to a proven producer, the title stays.
    expect(notifications.send).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: { producer: "Owner Co", project: "Summer campaign" },
      }),
    );
  });

  it("skips the email once the address had its share today, answering the same", async () => {
    const { svc, repo, email } = makeService();
    repo.takeInviteEmailSlot.mockResolvedValue(false);
    await expect(
      svc.createInvite("u-owner", "p1", input),
    ).resolves.toMatchObject({ id: "inv1", status: "PENDING" });
    expect(repo.takeInviteEmailSlot).toHaveBeenCalledWith(
      "new@example.com",
      NOW,
    );
    expect(email.sendProjectInvite).not.toHaveBeenCalled();
  });

  it("sends no email to an account deleted this week, answering the same (Update 5)", async () => {
    const { svc, repo, email } = makeService();
    repo.isHeldAccountEmail.mockResolvedValue(true);
    await expect(
      svc.createInvite("u-owner", "p1", input),
    ).resolves.toMatchObject({ id: "inv1", status: "PENDING" });
    expect(repo.takeInviteEmailSlot).not.toHaveBeenCalled();
    expect(email.sendProjectInvite).not.toHaveBeenCalled();
  });

  it("does not wait for the bell row", async () => {
    const { svc, repo, notifications } = makeService();
    repo.findAccountByEmail.mockResolvedValue({
      id: "u-new",
      role: "PRODUCER",
      emailVerifiedAt: NOW,
      locale: "en",
    });
    notifications.send.mockReturnValue(new Promise(() => undefined));
    await expect(
      svc.createInvite("u-owner", "p1", input),
    ).resolves.toMatchObject({ id: "inv1" });
    expect(notifications.send).toHaveBeenCalledTimes(1);
  });

  it("403 PROJECT_INVITE_EMAIL_UNVERIFIED until the owner has proven their own email", async () => {
    const { svc, repo, email } = makeService();
    repo.findUser.mockResolvedValue({
      email: "owner@example.com",
      emailVerifiedAt: null,
      locale: "en",
      producerProfile: { companyName: "Owner Co" },
    });
    await expect(
      svc.createInvite("u-owner", "p1", input),
    ).rejects.toBeInstanceOf(ProjectInviteEmailUnverifiedError);
    await expect(
      svc.resendInvite("u-owner", "p1", "inv1"),
    ).rejects.toMatchObject({
      code: ErrorCodes.PROJECT_INVITE_EMAIL_UNVERIFIED,
      status: 403,
    });
    expect(repo.createInvite).not.toHaveBeenCalled();
    expect(repo.resendInvite).not.toHaveBeenCalled();
    expect(email.sendProjectInvite).not.toHaveBeenCalled();
  });
});

describe("ProjectTeamService.resendInvite / revokeInvite", () => {
  it("resends through the repository and delivers again", async () => {
    const { svc, repo, email } = makeService();
    repo.resendInvite.mockResolvedValue({
      ...SENT,
      invite: invite({ sendCount: 2 }),
    });
    const view = await svc.resendInvite("u-owner", "p1", "inv1");
    expect(repo.resendInvite).toHaveBeenCalledWith("p1", "inv1", NOW);
    expect(email.sendProjectInvite).toHaveBeenCalledTimes(1);
    expect(view.sendCount).toBe(2);
  });

  it("refuses members both", async () => {
    const { svc, repo } = makeService();
    await expect(
      svc.resendInvite("u-editor", "p1", "inv1"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
    await expect(
      svc.revokeInvite("u-viewer", "p1", "inv1"),
    ).rejects.toBeInstanceOf(ProjectPermissionDeniedError);
    expect(repo.resendInvite).not.toHaveBeenCalled();
    expect(repo.revokeInvite).not.toHaveBeenCalled();
  });
});

describe("ProjectTeamService.updateMember / removeMember", () => {
  it("lets the owner change a permission; 404 for someone not on the team", async () => {
    const { svc, repo } = makeService();
    await expect(
      svc.updateMember("u-owner", "p1", "u-editor", { permission: "VIEWER" }),
    ).resolves.toMatchObject({
      userId: "u-editor",
      email: "editor@example.com",
    });
    expect(repo.updateMemberPermission).toHaveBeenCalledWith(
      "p1",
      "u-editor",
      "VIEWER",
    );

    repo.updateMemberPermission.mockResolvedValue(null);
    await expect(
      svc.updateMember("u-owner", "p1", "u-nobody", { permission: "VIEWER" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lets a member leave with `me` or their own id", async () => {
    const { svc, repo } = makeService();
    await svc.removeMember("u-viewer", "p1", "me");
    await svc.removeMember("u-editor", "p1", "u-editor");
    expect(repo.removeMember).toHaveBeenNthCalledWith(1, "p1", "u-viewer", NOW);
    expect(repo.removeMember).toHaveBeenNthCalledWith(2, "p1", "u-editor", NOW);
  });

  it("refuses a member removing someone else, and the owner leaving", async () => {
    const { svc, repo } = makeService();
    const err = await svc
      .removeMember("u-editor", "p1", "u-viewer")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectPermissionDeniedError);
    expect((err as ProjectPermissionDeniedError).params).toEqual({
      permission: "EDITOR",
      action: "TEAM_MANAGE",
    });
    const own = await svc
      .removeMember("u-owner", "p1", "me")
      .catch((e: unknown) => e);
    expect((own as ProjectPermissionDeniedError).params).toEqual({
      permission: "OWNER",
      action: "TEAM_LEAVE",
    });
    expect(repo.removeMember).not.toHaveBeenCalled();
  });

  it("404 when the member is already gone", async () => {
    const { svc, repo } = makeService();
    repo.removeMember.mockResolvedValue(false);
    await expect(
      svc.removeMember("u-owner", "p1", "u-editor"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("ProjectTeamService: the owner's standing", () => {
  it.each([
    ["suspended", { suspended: true }],
    ["hidden by moderation", { hidden: true }],
  ])(
    "owner %s: a member still sees the team and may leave",
    async (_label, standing) => {
      const { svc, repo } = makeService(standing);
      await expect(svc.getTeam("u-viewer", "p1")).resolves.toMatchObject({
        myPermission: "VIEWER",
      });
      await svc.removeMember("u-viewer", "p1", "me");
      expect(repo.removeMember).toHaveBeenCalledWith("p1", "u-viewer", NOW);
    },
  );

  it("owner deleted: the team is gone for its members (404)", async () => {
    const { svc } = makeService({ deleted: true });
    await expect(svc.getTeam("u-viewer", "p1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("ProjectTeamService invitee side", () => {
  const ME = {
    email: "new@example.com",
    emailVerifiedAt: NOW,
    locale: "ar",
    producerProfile: { companyName: "New Co" },
  };

  it("lists nothing until the caller has proven their email", async () => {
    const { svc, repo } = makeService();
    repo.findUser.mockResolvedValue({ ...ME, emailVerifiedAt: null });
    await expect(svc.listMyInvites("u-new")).resolves.toEqual({
      emailVerified: false,
      items: [],
    });
    expect(repo.listPendingForEmail).not.toHaveBeenCalled();
  });

  it("lists the pending invites to the proven email", async () => {
    const { svc, repo } = makeService();
    repo.findUser.mockResolvedValue(ME);
    repo.listPendingForEmail.mockResolvedValue([
      {
        ...invite(),
        project: {
          title: "Summer campaign",
          producer: { companyName: "Owner Co", logoUrl: null },
        },
      },
    ]);
    await expect(svc.listMyInvites("u-new")).resolves.toEqual({
      emailVerified: true,
      items: [
        {
          id: "inv1",
          projectId: "p1",
          projectTitle: "Summer campaign",
          ownerName: "Owner Co",
          ownerLogoUrl: null,
          permission: "REVIEWER",
          invitedAt: NOW.toISOString(),
          expiresAt: "2027-01-04T10:00:00.000Z",
        },
      ],
    });
    expect(repo.listPendingForEmail).toHaveBeenCalledWith(
      "new@example.com",
      NOW,
    );
  });

  it("accept needs a producer profile, then a proven email (else 404)", async () => {
    const { svc, repo } = makeService();
    repo.findUser.mockResolvedValue({ ...ME, producerProfile: null });
    const err = await svc.accept("u-new", "inv1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProducerProfileRequiredError);
    expect((err as ProducerProfileRequiredError).code).toBe(
      ErrorCodes.PRODUCER_PROFILE_REQUIRED,
    );

    repo.findUser.mockResolvedValue({ ...ME, emailVerifiedAt: null });
    await expect(svc.accept("u-new", "inv1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.acceptInvite).not.toHaveBeenCalled();
  });

  it("accept joins, tells the owner and answers with the project", async () => {
    const { svc, repo, projects, notifications } = makeService();
    repo.findUser.mockResolvedValue(ME);

    await expect(svc.accept("u-new", "inv1")).resolves.toEqual({
      id: "p1",
      myPermission: "EDITOR",
    });
    expect(repo.acceptInvite).toHaveBeenCalledWith({
      inviteId: "inv1",
      email: "new@example.com",
      userId: "u-new",
      now: NOW,
    });
    expect(notifications.send).toHaveBeenCalledWith({
      type: "PROJECT_TEAM_JOINED",
      recipientUserId: "u-owner",
      tokens: { producer: "New Co", project: "Summer campaign" },
      subjectType: "project",
      subjectId: "p1",
      actionRoute: "/projects/p1/team",
    });
    expect(projects.getOne).toHaveBeenCalledWith("u-new", "p1");
  });

  it("decline matches the proven email too", async () => {
    const { svc, repo } = makeService();
    repo.findUser.mockResolvedValue({ ...ME, email: null });
    await expect(svc.decline("u-new", "inv1")).rejects.toBeInstanceOf(
      NotFoundError,
    );

    repo.findUser.mockResolvedValue(ME);
    await svc.decline("u-new", "inv1");
    expect(repo.declineInvite).toHaveBeenCalledWith(
      "inv1",
      "new@example.com",
      NOW,
    );
  });
});
