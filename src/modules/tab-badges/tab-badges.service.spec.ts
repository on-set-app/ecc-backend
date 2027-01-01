import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/decorators/current-user.decorator";
import type { MessagingService } from "../messaging/messaging.service";
import type { ProjectService } from "../project/project.service";
import type { ProjectAccessService } from "../project-team/project-access.service";

import type {
  BadgeProducer,
  BadgeTalent,
  TabBadgesRepository,
} from "./tab-badges.repository";
import { TabBadgesService } from "./tab-badges.service";

// Update 5: which numbers each side gets, where each comes from, and what
// each seen call writes. The counts' SQL is covered by
// test/integration/tab-badges.spec.ts.

const TALENT: BadgeTalent = {
  id: "tal_1",
  invitationsSeenAt: null,
  blockedProducers: [],
};
const PRODUCER: BadgeProducer = { id: "pro_1", applicantsSeenAt: null };

const talentUser: AuthUser = { userId: "u_t", role: "TALENT" };
const producerUser: AuthUser = { userId: "u_p", role: "PRODUCER" };

function build(opts: {
  talent?: BadgeTalent | null;
  producer?: BadgeProducer | null;
  roleProject?: string | null;
  memberProjects?: Array<{ id: string; producerId: string }>;
}) {
  const repo = {
    findTalent: jest.fn().mockResolvedValue(opts.talent ?? null),
    findProducer: jest.fn().mockResolvedValue(opts.producer ?? null),
    findRoleProjectId: jest.fn().mockResolvedValue(opts.roleProject ?? null),
    markInvitationsSeen: jest.fn().mockResolvedValue(undefined),
    markApplicantsSeen: jest.fn().mockResolvedValue(undefined),
    countRoles: jest.fn().mockResolvedValue(2),
    countToday: jest.fn().mockResolvedValue(1),
    countProjects: jest.fn().mockResolvedValue(5),
  };
  const messaging = { unreadChatCount: jest.fn().mockResolvedValue(3) };
  const access = {
    memberProjects: jest.fn().mockResolvedValue(opts.memberProjects ?? []),
  };
  const projects = {
    markApplicationsSeen: jest.fn().mockResolvedValue({ marked: 1 }),
  };
  const service = new TabBadgesService(
    repo as unknown as TabBadgesRepository,
    messaging as unknown as MessagingService,
    access as unknown as ProjectAccessService,
    projects as unknown as ProjectService,
  );
  return { service, repo, messaging, access, projects };
}

describe("TabBadgesService.get", () => {
  it("gives a talent messages, roles and today, and no projects", async () => {
    const { service, messaging, repo } = build({ talent: TALENT });
    await expect(service.get(talentUser)).resolves.toEqual({
      messages: 3,
      roles: 2,
      today: 1,
      projects: null,
    });
    expect(messaging.unreadChatCount).toHaveBeenCalledWith("TALENT", "tal_1");
    expect(repo.countProjects).not.toHaveBeenCalled();
  });

  it("gives a producer messages and projects over own and team projects", async () => {
    const { service, messaging, repo, access } = build({
      producer: PRODUCER,
      memberProjects: [{ id: "prj_team", producerId: "pro_other" }],
    });
    await expect(service.get(producerUser)).resolves.toEqual({
      messages: 3,
      roles: null,
      today: null,
      projects: 5,
    });
    expect(messaging.unreadChatCount).toHaveBeenCalledWith("PRODUCER", "pro_1");
    expect(access.memberProjects).toHaveBeenCalledWith("u_p", "APPLICANT_VIEW");
    expect(repo.countProjects).toHaveBeenCalledWith(PRODUCER, ["prj_team"]);
    expect(repo.countRoles).not.toHaveBeenCalled();
    expect(repo.countToday).not.toHaveBeenCalled();
  });

  it("gives an account with no profile zeroes in its role's layout", async () => {
    const { service, messaging } = build({});
    await expect(service.get(talentUser)).resolves.toEqual({
      messages: 0,
      roles: 0,
      today: 0,
      projects: null,
    });
    await expect(service.get(producerUser)).resolves.toEqual({
      messages: 0,
      roles: null,
      today: null,
      projects: 0,
    });
    await expect(
      service.get({ userId: "u_a", role: "ADMIN" }),
    ).resolves.toEqual({
      messages: 0,
      roles: null,
      today: null,
      projects: null,
    });
    expect(messaging.unreadChatCount).not.toHaveBeenCalled();
  });
});

describe("TabBadgesService.markSeen", () => {
  it("roles: stamps the talent's invitations seen time", async () => {
    const { service, repo } = build({ talent: TALENT });
    await service.markSeen(talentUser, { tab: "roles" });
    expect(repo.markInvitationsSeen).toHaveBeenCalledWith(
      "tal_1",
      expect.any(Date),
    );
  });

  it("roles: refuses an account without a talent profile", async () => {
    const { service, repo } = build({ producer: PRODUCER });
    await expect(
      service.markSeen(producerUser, { tab: "roles" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(repo.markInvitationsSeen).not.toHaveBeenCalled();
  });

  it("projects with a roleId: the project cards' own seen for that role", async () => {
    const { service, repo, projects } = build({
      producer: PRODUCER,
      roleProject: "prj_1",
    });
    await service.markSeen(producerUser, { tab: "projects", roleId: "rol_1" });
    expect(repo.findRoleProjectId).toHaveBeenCalledWith("rol_1");
    expect(projects.markApplicationsSeen).toHaveBeenCalledWith("u_p", "prj_1", {
      roleId: "rol_1",
    });
    expect(repo.markApplicantsSeen).not.toHaveBeenCalled();
  });

  it("projects with an unknown roleId: 404 and no write", async () => {
    const { service, projects } = build({ producer: PRODUCER });
    await expect(
      service.markSeen(producerUser, { tab: "projects", roleId: "nope" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(projects.markApplicationsSeen).not.toHaveBeenCalled();
  });

  it("projects without a roleId: only the caller's own clear time", async () => {
    const { service, repo, projects } = build({ producer: PRODUCER });
    await service.markSeen(producerUser, { tab: "projects" });
    expect(repo.markApplicantsSeen).toHaveBeenCalledWith(
      "pro_1",
      expect.any(Date),
    );
    expect(projects.markApplicationsSeen).not.toHaveBeenCalled();
  });

  it("projects: refuses an account without a producer profile", async () => {
    const { service } = build({ talent: TALENT });
    await expect(
      service.markSeen(talentUser, { tab: "projects" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("answers the fresh numbers after the mark", async () => {
    const { service } = build({ talent: TALENT });
    await expect(
      service.markSeen(talentUser, { tab: "roles" }),
    ).resolves.toEqual({ messages: 3, roles: 2, today: 1, projects: null });
  });
});
