import type { EventEmitter2 } from "@nestjs/event-emitter";

import { Events } from "@shared";

import type { DiscoveryRepository } from "./discovery.repository";
import { RoleMatchListener } from "./role-match.listener";

// =============================================================================
// RoleMatchListener spec — one alert per talent per approval, never twice for
// the same role (QA 2026-11-02: re-approval re-sent everything), never to a
// mismatched gender, relevant-role deep link, empty no-ops, swallowed errors.
// =============================================================================

const PROJECT = {
  id: "proj1",
  title: "Cairo Nights",
  producer: { companyName: "Mizan" },
};
const ROLES = [
  {
    id: "r-actor",
    title: "Lead",
    category: "ACTOR",
    gender: "MALE",
    project: PROJECT,
  },
  {
    id: "r-model",
    title: "Face",
    category: "MODEL",
    gender: "FEMALE",
    project: PROJECT,
  },
];

type Match = {
  userId: string;
  talentId: string;
  gender: string;
  categories: string[];
};

function makeListener(
  opts: {
    roles?: typeof ROLES;
    matches?: Match[];
    alreadyAlerted?: Array<{ roleId: string; talentId: string }>;
  } = {},
) {
  const repo = {
    listOpenRolesForProject: jest.fn().mockResolvedValue(opts.roles ?? ROLES),
    findMatchingTalentUsers: jest.fn().mockResolvedValue(opts.matches ?? []),
    findRoleMatchAlerts: jest.fn().mockResolvedValue(opts.alreadyAlerted ?? []),
    recordRoleMatchAlerts: jest.fn().mockResolvedValue(undefined),
  };
  const events = { emitAsync: jest.fn() };
  const listener = new RoleMatchListener(
    repo as unknown as DiscoveryRepository,
    events as unknown as EventEmitter2,
  );
  return { listener, repo, events };
}

const PAYLOAD = { projectId: "proj1", producerId: "p1" };

describe("RoleMatchListener", () => {
  it("emits one RoleMatched per matched talent, deep-linked to a relevant role", async () => {
    const { listener, events } = makeListener({
      matches: [
        {
          userId: "u1",
          talentId: "t1",
          gender: "FEMALE",
          categories: ["MODEL"],
        },
        {
          userId: "u2",
          talentId: "t2",
          gender: "MALE",
          categories: ["ACTOR", "MODEL"],
        },
      ],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u1", roleId: "r-model" }),
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u2", roleId: "r-actor" }),
    );
  });

  it("never alerts a talent whose gender no matching role is for", async () => {
    const { listener, events, repo } = makeListener({
      matches: [
        // A MALE model: the only MODEL role is for women.
        { userId: "u1", talentId: "t1", gender: "MALE", categories: ["MODEL"] },
      ],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(events.emitAsync).not.toHaveBeenCalled();
    expect(repo.recordRoleMatchAlerts).not.toHaveBeenCalled();
  });

  it("treats a role without a gender as open to everyone", async () => {
    const { listener, events } = makeListener({
      roles: [{ ...ROLES[0], gender: null as unknown as string }],
      matches: [
        {
          userId: "u1",
          talentId: "t1",
          gender: "FEMALE",
          categories: ["ACTOR"],
        },
      ],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
  });

  it("does not re-alert on re-approval, and records what it sent", async () => {
    const matches = [
      { userId: "u2", talentId: "t2", gender: "MALE", categories: ["ACTOR"] },
    ];
    const first = makeListener({ matches });
    await first.listener.onProjectApproved(PAYLOAD);
    expect(first.events.emitAsync).toHaveBeenCalledTimes(1);
    expect(first.repo.recordRoleMatchAlerts).toHaveBeenCalledWith([
      { roleId: "r-actor", talentId: "t2" },
    ]);

    const again = makeListener({
      matches,
      alreadyAlerted: [{ roleId: "r-actor", talentId: "t2" }],
    });
    await again.listener.onProjectApproved(PAYLOAD);
    expect(again.events.emitAsync).not.toHaveBeenCalled();
  });

  it("alerts about a role added since the last approval only", async () => {
    const newRole = { ...ROLES[0], id: "r-actor-2", title: "Second lead" };
    const { listener, events } = makeListener({
      roles: [ROLES[0], newRole],
      matches: [
        { userId: "u2", talentId: "t2", gender: "MALE", categories: ["ACTOR"] },
      ],
      alreadyAlerted: [{ roleId: "r-actor", talentId: "t2" }],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ roleId: "r-actor-2" }),
    );
  });

  it("passes the deduped category set and the producer to the matcher", async () => {
    const { listener, repo } = makeListener();
    await listener.onProjectApproved(PAYLOAD);
    expect(repo.findMatchingTalentUsers).toHaveBeenCalledWith(
      ["ACTOR", "MODEL"],
      expect.any(Number),
      "p1",
    );
  });

  it("no-ops when the project has no open roles", async () => {
    const { listener, repo, events } = makeListener({ roles: [] });
    await listener.onProjectApproved(PAYLOAD);
    expect(repo.findMatchingTalentUsers).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("swallows repository errors (approval already committed)", async () => {
    const { listener, repo } = makeListener();
    repo.listOpenRolesForProject.mockRejectedValueOnce(new Error("db down"));
    await expect(listener.onProjectApproved(PAYLOAD)).resolves.toBeUndefined();
  });
});
