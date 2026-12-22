import type { TalentProfile } from "@prisma/client";

import { currentConsentVersion, type GuardianSetupInput } from "@shared";

import {
  GuardianAccountRequiredError,
  GuardianSetupRequiredError,
  TalentProfileExistsError,
} from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import { GuardianSetupService } from "./guardian-setup.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// UX phase B7: guardian setup. The route's guard checks the switch; the
// service checks the account and keeps the setup once-only.
// =============================================================================

const INPUT: GuardianSetupInput = {
  guardianName: "Guardian Example",
  displayName: "Child Example",
  dob: "2016-03-01T00:00:00.000Z",
  gender: "FEMALE",
  governorate: "Cairo",
  consents: [
    {
      kind: "GUARDIAN_CONSENT",
      version: currentConsentVersion("GUARDIAN_CONSENT"),
    },
  ],
};

const GUARDIAN = { role: "TALENT", accountType: "KID_TALENT" };
const ADULT = { role: "TALENT", accountType: "ADULT_TALENT" };

function storedProfile(overrides: Partial<TalentProfile> = {}): TalentProfile {
  return {
    id: "tp-1",
    userId: "u1",
    displayName: INPUT.displayName,
    guardianName: INPUT.guardianName,
    dob: new Date(INPUT.dob),
    gender: INPUT.gender,
    governorate: INPUT.governorate,
    guardianSetupAt: new Date("2026-12-21T10:00:00.000Z"),
    ...overrides,
  } as TalentProfile;
}

function makeService(
  account: Record<string, unknown> = GUARDIAN,
  guardianMinors = true,
) {
  const prisma = {
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue(account) },
  };
  const repo = {
    createGuardianManaged: jest
      .fn()
      .mockResolvedValue({ profile: storedProfile(), created: true }),
    findByUserId: jest.fn().mockResolvedValue(null),
  };
  const service = new GuardianSetupService(
    prisma as unknown as PrismaService,
    repo as unknown as TalentRepository,
    GuardianMinors.fixed(guardianMinors),
  );
  return { service, prisma, repo };
}

describe("UX phase B7: GuardianSetupService.setup", () => {
  it("makes the child profile: minor, guardian-managed, consent pending, with the tick", async () => {
    const { service, repo } = makeService();

    const result = await service.setup("u1", INPUT);

    expect(result.created).toBe(true);
    const [userId, data, consents] = repo.createGuardianManaged.mock.calls[0];
    expect(userId).toBe("u1");
    expect(data).toMatchObject({
      displayName: INPUT.displayName,
      guardianName: INPUT.guardianName,
      dob: new Date(INPUT.dob),
      gender: "FEMALE",
      governorate: "Cairo",
      city: "",
      categories: [],
      isMinor: true,
      guardianConsentStatus: "PENDING",
      guardianSetupAt: expect.any(Date),
    });
    expect(consents).toEqual({ userId: "u1", items: INPUT.consents });
  });

  it("an account that is not a guardian account is GUARDIAN_ACCOUNT_REQUIRED", async () => {
    const { service, repo } = makeService(ADULT);

    await expect(service.setup("u1", INPUT)).rejects.toBeInstanceOf(
      GuardianAccountRequiredError,
    );
    expect(repo.createGuardianManaged).not.toHaveBeenCalled();
  });

  // B7 review, finding 5: the onset backfill typed a legacy minor's own
  // account KID_TALENT; with its own profile (guardianSetupAt null) it is not
  // a guardian account. Before, it reached setup and got 409.
  it("a legacy minor's own KID_TALENT account is GUARDIAN_ACCOUNT_REQUIRED", async () => {
    const { service, repo, prisma } = makeService({
      ...GUARDIAN,
      talentProfile: { guardianSetupAt: null },
    });

    await expect(service.setup("u1", INPUT)).rejects.toBeInstanceOf(
      GuardianAccountRequiredError,
    );
    expect(repo.createGuardianManaged).not.toHaveBeenCalled();
    expect(prisma.user.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: {
        role: true,
        accountType: true,
        talentProfile: { select: { guardianSetupAt: true } },
      },
    });
  });

  it("the same setup again answers the profile it made", async () => {
    const { service, repo } = makeService();
    repo.createGuardianManaged.mockResolvedValue({
      profile: storedProfile(),
      created: false,
    });

    const result = await service.setup("u1", INPUT);

    expect(result.created).toBe(false);
    expect(result.profile.id).toBe("tp-1");
  });

  it.each([
    ["another child", { displayName: "Another Child" }],
    ["another date of birth", { dob: new Date("2015-01-01T00:00:00.000Z") }],
    ["a profile not made by setup", { guardianSetupAt: null }],
  ])(
    "a different existing profile (%s) is TALENT_PROFILE_EXISTS",
    async (_label, overrides) => {
      const { service, repo } = makeService();
      repo.createGuardianManaged.mockResolvedValue({
        profile: storedProfile(overrides as Partial<TalentProfile>),
        created: false,
      });

      await expect(service.setup("u1", INPUT)).rejects.toBeInstanceOf(
        TalentProfileExistsError,
      );
    },
  );
});

describe("UX phase B7: GuardianSetupService.assertNotPendingGuardian", () => {
  it("switch on: a guardian account without a profile must use guardian setup", async () => {
    const { service } = makeService();
    await expect(service.assertNotPendingGuardian("u1")).rejects.toBeInstanceOf(
      GuardianSetupRequiredError,
    );
  });

  it("switch on: passes once the profile exists, and for other accounts", async () => {
    const withProfile = makeService();
    withProfile.repo.findByUserId.mockResolvedValue(storedProfile());
    await expect(
      withProfile.service.assertNotPendingGuardian("u1"),
    ).resolves.toBeUndefined();

    const adult = makeService(ADULT);
    await expect(
      adult.service.assertNotPendingGuardian("u1"),
    ).resolves.toBeUndefined();
  });

  it("switch off: reads nothing and passes, as before", async () => {
    const { service, prisma } = makeService(GUARDIAN, false);
    await expect(
      service.assertNotPendingGuardian("u1"),
    ).resolves.toBeUndefined();
    expect(prisma.user.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});
