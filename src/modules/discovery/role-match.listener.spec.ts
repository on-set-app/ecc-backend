import type { EventEmitter2 } from "@nestjs/event-emitter";

import { Events } from "@shared";

import { GuardianMinors } from "../guardian/guardian-minors";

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
    producer?: Record<string, unknown> | null;
  } = {},
) {
  const repo = {
    findProducerVerification: jest
      .fn()
      .mockResolvedValue(opts.producer === undefined ? null : opts.producer),
    listOpenRolesForProject: jest.fn().mockResolvedValue(opts.roles ?? ROLES),
    findMatchingTalentUsers: jest.fn().mockResolvedValue(opts.matches ?? []),
    findRoleMatchAlerts: jest.fn().mockResolvedValue(opts.alreadyAlerted ?? []),
    recordRoleMatchAlerts: jest.fn().mockResolvedValue(undefined),
  };
  const events = { emitAsync: jest.fn() };
  const listener = new RoleMatchListener(
    repo as unknown as DiscoveryRepository,
    events as unknown as EventEmitter2,
    GuardianMinors.fixed(false),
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

  // UX phase B3a: genders are compared on the list shipped builds know, so
  // a role and a talent both stored OTHER (rows from before the new values)
  // still meet, and so does a talent who has since picked a new value.
  it.each([
    ["OTHER", true],
    ["NON_BINARY", true],
    ["PREFER_NOT_TO_SAY", true],
    ["MALE", false],
  ])(
    "alerts a %s talent to a role stored OTHER: %s",
    async (gender, alerted) => {
      const { listener, events } = makeListener({
        roles: [{ ...ROLES[0], gender: "OTHER" }],
        matches: [
          { userId: "u1", talentId: "t1", gender, categories: ["ACTOR"] },
        ],
      });
      await listener.onProjectApproved(PAYLOAD);
      expect(events.emitAsync).toHaveBeenCalledTimes(alerted ? 1 : 0);
    },
  );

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

  it("passes the deduped matching category set and the producer to the matcher", async () => {
    const { listener, repo } = makeListener();
    await listener.onProjectApproved(PAYLOAD);
    // Round 4 set 3: the MODEL role reaches every modeling kind. The five
    // types: the Actor role also reaches talents still stored as Extra.
    expect(repo.findMatchingTalentUsers).toHaveBeenCalledWith(
      [
        "ACTOR",
        "EXTRA",
        "MODEL",
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "FITNESS_MODEL",
        "PARTS_MODEL",
      ],
      expect.any(Number),
      "p1",
      false,
      false,
    );
  });

  it("asks for every modeling value for a role for one kind (all read as Model)", async () => {
    const { listener, repo } = makeListener({
      roles: [{ ...ROLES[1], category: "FITNESS_MODEL" }],
    });
    await listener.onProjectApproved(PAYLOAD);
    expect(repo.findMatchingTalentUsers).toHaveBeenCalledWith(
      [
        "FITNESS_MODEL",
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "PARTS_MODEL",
        "MODEL",
      ],
      expect.any(Number),
      "p1",
      false,
      false,
    );
  });

  // Round 4 set 3 (§1.2): MODEL means any modeling type both ways.
  it("matches the modeling family by the shared rule", async () => {
    const woman = (talentId: string, categories: string[]) => ({
      userId: `u-${talentId}`,
      talentId,
      gender: "FEMALE",
      categories,
    });
    const anyKind = makeListener({
      matches: [
        woman("fashion", ["FASHION_MODEL"]),
        woman("voice", ["VOICE_OVER"]),
      ],
    });
    await anyKind.listener.onProjectApproved(PAYLOAD);
    expect(anyKind.events.emitAsync).toHaveBeenCalledTimes(1);
    expect(anyKind.events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({
        recipientUserId: "u-fashion",
        roleId: "r-model",
      }),
    );

    const oneKind = makeListener({
      roles: [{ ...ROLES[1], category: "BEAUTY_MODEL" }],
      matches: [woman("legacy", ["MODEL"]), woman("parts", ["PARTS_MODEL"])],
    });
    await oneKind.listener.onProjectApproved(PAYLOAD);
    // The five types: a kind is a detail, so a parts model hears of a beauty
    // role too.
    expect(oneKind.events.emitAsync).toHaveBeenCalledTimes(2);
    for (const recipientUserId of ["u-legacy", "u-parts"]) {
      expect(oneKind.events.emitAsync).toHaveBeenCalledWith(
        Events.RoleMatched,
        expect.objectContaining({ recipientUserId }),
      );
    }
  });

  // The five types: Extra reads as Actor, both ways.
  it("tells an Actor talent of an Extra role and an Extra talent of an Actor role", async () => {
    const man = (talentId: string, categories: string[]) => ({
      userId: `u-${talentId}`,
      talentId,
      gender: "MALE",
      categories,
    });
    const extraRole = makeListener({
      roles: [{ ...ROLES[0], category: "EXTRA" }],
      matches: [man("actor", ["ACTOR"]), man("voice", ["VOICE_OVER"])],
    });
    await extraRole.listener.onProjectApproved(PAYLOAD);
    expect(extraRole.events.emitAsync).toHaveBeenCalledTimes(1);
    expect(extraRole.events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u-actor" }),
    );

    const actorRole = makeListener({
      roles: [{ ...ROLES[0], category: "ACTOR" }],
      matches: [man("extra", ["EXTRA"])],
    });
    await actorRole.listener.onProjectApproved(PAYLOAD);
    expect(actorRole.events.emitAsync).toHaveBeenCalledWith(
      Events.RoleMatched,
      expect.objectContaining({ recipientUserId: "u-extra" }),
    );
  });

  // UX phase B3a: VERIFIED_PRODUCERS talent hears only of a producer whose
  // verification is live.
  it.each([
    ["live", { verified: true, verificationExpiresAt: null }, true],
    [
      "lapsed",
      { verified: true, verificationExpiresAt: new Date("2020-01-01") },
      false,
    ],
    ["never given", { verified: false, verificationExpiresAt: null }, false],
  ])(
    "tells the matcher whether the producer's verification is %s",
    async (_, producer, verified) => {
      const { listener, repo } = makeListener({ producer });
      await listener.onProjectApproved(PAYLOAD);
      expect(repo.findProducerVerification).toHaveBeenCalledWith("p1");
      expect(repo.findMatchingTalentUsers).toHaveBeenCalledWith(
        expect.any(Array),
        expect.any(Number),
        "p1",
        verified,
        false,
      );
    },
  );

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
