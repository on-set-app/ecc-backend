import type { EventEmitter2 } from "@nestjs/event-emitter";

import { Events } from "@shared";

import type { DiscoveryRepository } from "./discovery.repository";
import { RoleMatchListener } from "./role-match.listener";

// =============================================================================
// RoleMatchListener spec — one alert per talent per project, relevant-role
// deep link, empty no-ops, swallowed errors.
// =============================================================================

const ROLES = [
  {
    id: "r-actor",
    title: "Lead",
    category: "ACTOR",
    project: {
      id: "proj1",
      title: "Cairo Nights",
      producer: { companyName: "Mizan" },
    },
  },
  {
    id: "r-model",
    title: "Face",
    category: "MODEL",
    project: {
      id: "proj1",
      title: "Cairo Nights",
      producer: { companyName: "Mizan" },
    },
  },
];

function makeListener(
  opts: {
    roles?: typeof ROLES;
    matches?: Array<{ userId: string; categories: string[] }>;
  } = {},
) {
  const repo = {
    listOpenRolesForProject: jest.fn().mockResolvedValue(opts.roles ?? ROLES),
    findMatchingTalentUsers: jest.fn().mockResolvedValue(opts.matches ?? []),
  };
  const events = { emit: jest.fn() };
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
        { userId: "u1", categories: ["MODEL"] },
        { userId: "u2", categories: ["ACTOR", "MODEL"] },
      ],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(events.emit).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u1", roleId: "r-model" }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u2", roleId: "r-actor" }),
    );
  });

  it("passes the deduped category set to the matcher", async () => {
    const { listener, repo } = makeListener();
    await listener.onProjectApproved(PAYLOAD);
    expect(repo.findMatchingTalentUsers).toHaveBeenCalledWith(
      ["ACTOR", "MODEL"],
      expect.any(Number),
    );
  });

  it("no-ops when the project has no open roles", async () => {
    const { listener, repo, events } = makeListener({ roles: [] });
    await listener.onProjectApproved(PAYLOAD);
    expect(repo.findMatchingTalentUsers).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("swallows repository errors (approval already committed)", async () => {
    const { listener, repo } = makeListener();
    repo.listOpenRolesForProject.mockRejectedValueOnce(new Error("db down"));
    await expect(listener.onProjectApproved(PAYLOAD)).resolves.toBeUndefined();
  });
});
