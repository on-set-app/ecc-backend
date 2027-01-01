import type { ProducerProfile } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import { ProducerProfileExistsError } from "../../common/errors/domain-errors";

import { ProducerLogoKeyInvalidError } from "../../common/errors/domain-errors";

import {
  buildProducerAccountTypeIndex,
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
} from "@shared";

import type { ProducerAccountTypeService } from "../producer-account-type/producer-account-type.service";
import { ProducerAccountTypeValidator } from "../producer-account-type/producer-account-type.validator";

import { ProducerService } from "./producer.service";
import type { ProducerRepository } from "./producer.repository";

// Round 4 set 3: the seeded account types (each group's default).
const accountTypes = new ProducerAccountTypeValidator({
  index: async () =>
    buildProducerAccountTypeIndex(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED),
} as unknown as ProducerAccountTypeService);

type RepoMock = {
  findByUserId: jest.Mock;
  findById: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  findTrustFacts: jest.Mock;
  findAccountPhone: jest.Mock;
};

function makeRepo(): RepoMock {
  return {
    findByUserId: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    // ON-SET Phase 6 trust card inputs. Default to "nothing checked, nothing
    // published" so existing assertions read the honest empty state.
    findTrustFacts: jest.fn().mockResolvedValue({
      referenceNumber: null,
      verifiedAt: null,
      projectsCount: 0,
    }),
    findAccountPhone: jest.fn().mockResolvedValue(null),
  };
}

function baseProfile(
  overrides: Partial<ProducerProfile> = {},
): ProducerProfile {
  const now = new Date("2026-04-18T00:00:00Z");
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "p1",
    userId: "u1",
    companyName: "Acme",
    companyType: "studio",
    entityType: "COMPANY",
    verifiedAt: null,
    verificationExpiresAt: null,
    verifiedEntityType: null,
    verificationReminder30SentAt: null,
    verificationReminder7SentAt: null,
    city: "Cairo",
    governorate: "Cairo",
    website: null,
    logoUrl: null,
    foundedYear: null,
    verified: false,
    firstProjectApprovedAt: null,
    canSearchTalent: false,
    applicantsSeenAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    // ON-SET Phase 6: paid-on-time attestation cache
    paidOnTimeCount: 0,
    paidAttestationCount: 0,
    // Round 4 set 3: account type and sign-up extras.
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    contactName: null,
    jobTitle: null,
    about: null,
    socialLinks: [],
    country: "EG",
    portfolioLinks: [],
    ...overrides,
  };
}

/**
 * R2 and config stubs. The logo path is the only thing that touches either,
 * so everything else gets a presign that would fail loudly if called.
 */
function makeR2Stub(): ConstructorParameters<typeof ProducerService>[1] {
  return {
    createPresignedPut: jest.fn(async ({ key }: { key: string }) => ({
      key,
      uploadUrl: `https://upload.example/${key}`,
      publicUrl: `https://cdn.example/${key}`,
      expiresAt: new Date("2026-08-08T12:00:00Z"),
      headers: {},
    })),
    publicUrlFor: jest.fn((key: string) => `https://cdn.example/${key}`),
  } as unknown as ConstructorParameters<typeof ProducerService>[1];
}

function makePlanConfigStub(
  producerProMonthlyEgp: number | null = null,
): ConstructorParameters<typeof ProducerService>[2] {
  return {
    plans: { producerProMonthlyEgp },
  } as unknown as ConstructorParameters<typeof ProducerService>[2];
}

type VerificationStub = { recompute: jest.Mock };

function makeVerificationStub(): VerificationStub {
  return { recompute: jest.fn().mockResolvedValue("NONE") };
}

// Round 4 set 2: the entityType bookkeeping. Fresh per test so a test can
// assert on it.
let verificationStub: VerificationStub;
let verification: ConstructorParameters<typeof ProducerService>[3];
beforeEach(() => {
  verificationStub = makeVerificationStub();
  verification = verificationStub as unknown as ConstructorParameters<
    typeof ProducerService
  >[3];
});

describe("ProducerService", () => {
  it("creates a producer profile", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async ({ data }) => ({ id: "p1", ...data }));
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    await svc.createForUser("u1", {
      companyName: "Acme",
      companyType: "studio",
      city: "Cairo",
      governorate: "Cairo",
    });

    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it("rejects duplicate creation", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );
    await expect(
      svc.createForUser("u1", {
        companyName: "Acme",
        companyType: "studio",
        city: "Cairo",
        governorate: "Cairo",
      }),
    ).rejects.toBeInstanceOf(ProducerProfileExistsError);
  });

  it("updates only provided fields", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      id,
      ...data,
    }));
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    const updated = await svc.updateOwn("u1", {
      website: "https://example.com",
    });

    expect(repo.update).toHaveBeenCalledWith("p1", {
      website: "https://example.com",
    });
    expect(updated.website).toBe("https://example.com");
  });

  describe("entityType (round 4 set 2)", () => {
    function svcWith(repo: RepoMock): ProducerService {
      return new ProducerService(
        repo as unknown as ProducerRepository,
        makeR2Stub(),
        makePlanConfigStub(),
        verification,
        accountTypes,
      );
    }

    function updatingRepo(current: ProducerProfile): RepoMock {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(current);
      repo.update.mockImplementation(async (id, data) => ({
        ...current,
        id,
        ...data,
      }));
      return repo;
    }

    it.each([
      ["freelance", "INDIVIDUAL"],
      ["studio", "COMPANY"],
      ["brand", "COMPANY"],
      ["agency", "COMPANY"],
    ] as const)(
      "derives it from companyType %s on create (%s)",
      async (companyType, entityType) => {
        const repo = makeRepo();
        repo.findByUserId.mockResolvedValue(null);
        repo.create.mockImplementation(async ({ data }) => data);
        await svcWith(repo).createForUser("u1", {
          companyName: "Acme",
          companyType,
          city: "Cairo",
          governorate: "Cairo",
        });
        expect(repo.create.mock.calls[0][0].entityType).toBe(entityType);
      },
    );

    it("accepts an entityType that matches the account group on create", async () => {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(null);
      repo.create.mockImplementation(async ({ data }) => data);
      await svcWith(repo).createForUser("u1", {
        companyName: "Mona Adel",
        companyType: "freelance",
        city: "Cairo",
        governorate: "Cairo",
        entityType: "INDIVIDUAL",
      });
      expect(repo.create.mock.calls[0][0].entityType).toBe("INDIVIDUAL");
    });

    it.each([
      ["studio", "INDIVIDUAL"],
      ["brand", "INDIVIDUAL"],
      ["agency", "INDIVIDUAL"],
      ["freelance", "COMPANY"],
    ] as const)(
      "refuses companyType %s with entityType %s on create (owner Q2)",
      async (companyType, entityType) => {
        const repo = makeRepo();
        repo.findByUserId.mockResolvedValue(null);
        await expect(
          svcWith(repo).createForUser("u1", {
            companyName: "Acme",
            companyType,
            city: "Cairo",
            governorate: "Cairo",
            entityType,
          }),
        ).rejects.toMatchObject({
          code: "VALIDATION_FAILED",
          message: expect.stringContaining(
            `entityType ${entityType} does not match companyType "${companyType}"`,
          ),
        });
        expect(repo.create).not.toHaveBeenCalled();
      },
    );

    it("follows a companyType change that does not send entityType, and recomputes", async () => {
      const repo = updatingRepo(baseProfile());
      await svcWith(repo).updateOwn("u1", { companyType: "freelance" });
      // Round 4 set 3: the group moves with it, and the type resets to the
      // new group's default.
      expect(repo.update).toHaveBeenCalledWith("p1", {
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountType: { connect: { key: "PRODUCER" } },
        companyType: "freelance",
      });
      expect(verificationStub.recompute).toHaveBeenCalledWith(
        "u1",
        "ENTITY_TYPE_CHANGED",
      );
    });

    it("refuses an entityType that does not match the new or current companyType", async () => {
      const changing = updatingRepo(baseProfile());
      await expect(
        svcWith(changing).updateOwn("u1", {
          companyType: "freelance",
          entityType: "COMPANY",
        }),
      ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      // A production company cannot switch to verifying on a personal ID.
      const studio = updatingRepo(baseProfile());
      await expect(
        svcWith(studio).updateOwn("u1", { entityType: "INDIVIDUAL" }),
      ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      expect(changing.update).not.toHaveBeenCalled();
      expect(studio.update).not.toHaveBeenCalled();
      expect(verificationStub.recompute).not.toHaveBeenCalled();
    });

    it("recomputes on a change that sends both, matching", async () => {
      const repo = updatingRepo(baseProfile());
      await svcWith(repo).updateOwn("u1", {
        companyType: "freelance",
        entityType: "INDIVIDUAL",
      });
      expect(repo.update).toHaveBeenCalledWith("p1", {
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountType: { connect: { key: "PRODUCER" } },
        companyType: "freelance",
      });
      expect(verificationStub.recompute).toHaveBeenCalledTimes(1);
    });

    it("leaves entityType alone when companyType is re-sent unchanged, or not sent", async () => {
      const repo = updatingRepo(
        baseProfile({
          companyType: "freelance",
          entityType: "INDIVIDUAL",
          accountGroup: "INDEPENDENT",
          accountTypeKey: "PRODUCER",
        }),
      );
      await svcWith(repo).updateOwn("u1", { companyType: "freelance" });
      await svcWith(repo).updateOwn("u1", { city: "Giza" });
      expect(repo.update).toHaveBeenNthCalledWith(1, "p1", {
        companyType: "freelance",
      });
      expect(repo.update).toHaveBeenNthCalledWith(2, "p1", { city: "Giza" });
      expect(verificationStub.recompute).not.toHaveBeenCalled();
    });

    // Round 4 set 3: such a row has a group (the migration gave it one), and
    // the group decides entityType like everywhere else.
    it("lets the stored group decide for a companyType outside the four groups", async () => {
      const legacy = updatingRepo(baseProfile({ companyType: "production" }));
      await expect(
        svcWith(legacy).updateOwn("u1", { entityType: "INDIVIDUAL" }),
      ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      expect(legacy.update).not.toHaveBeenCalled();

      await svcWith(legacy).updateOwn("u1", { accountGroup: "INDEPENDENT" });
      expect(legacy.update).toHaveBeenCalledWith("p1", {
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountType: { connect: { key: "PRODUCER" } },
        companyType: "freelance",
      });
      expect(verificationStub.recompute).toHaveBeenCalledTimes(1);
    });

    it("records the approved type of an approval the previous build granted", async () => {
      const verifiedAt = new Date("2026-12-12T08:00:00Z");
      const repo = updatingRepo(
        baseProfile({ verified: true, verifiedAt, verifiedEntityType: null }),
      );
      await svcWith(repo).updateOwn("u1", { companyType: "freelance" });
      expect(repo.update).toHaveBeenCalledWith("p1", {
        entityType: "INDIVIDUAL",
        verifiedEntityType: "COMPANY",
        accountGroup: "INDEPENDENT",
        accountType: { connect: { key: "PRODUCER" } },
        companyType: "freelance",
      });
      // Already recorded: left as it is.
      const recorded = updatingRepo(
        baseProfile({ verified: true, verifiedEntityType: "COMPANY" }),
      );
      await svcWith(recorded).updateOwn("u1", { companyType: "freelance" });
      expect(recorded.update).toHaveBeenCalledWith("p1", {
        entityType: "INDIVIDUAL",
        accountGroup: "INDEPENDENT",
        accountType: { connect: { key: "PRODUCER" } },
        companyType: "freelance",
      });
    });

    it("puts entityType on the owner's view only", async () => {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(
        baseProfile({ entityType: "INDIVIDUAL" }),
      );
      repo.findById.mockResolvedValue(
        baseProfile({ entityType: "INDIVIDUAL" }),
      );
      const svc = svcWith(repo);
      expect((await svc.getOwnPublicView("u1")).entityType).toBe("INDIVIDUAL");
      expect(await svc.getPublicView("p1")).not.toHaveProperty("entityType");
    });
  });

  it("throws NotFound when updating without a profile", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );
    await expect(
      svc.updateOwn("u1", { companyName: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("returns public view without email/city", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ website: "https://a.test" }));
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );
    const view = await svc.getPublicView("p1");
    expect(view).toMatchObject({
      id: "p1",
      companyName: "Acme",
      governorate: "Cairo",
      verified: false,
      website: "https://a.test",
    });
    expect(view).not.toHaveProperty("city");
  });

  it("gives the owner the SAME trust facts the public read shows", async () => {
    // Regression guard: /producers/me used the bare mapper and reported
    // projectsCount 0 with null licence details, while the public route
    // reported the real ones — the same DTO telling two different stories.
    const repo = makeRepo();
    const checked = new Date("2026-06-12T00:00:00Z");
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.findById.mockResolvedValue(baseProfile());
    repo.findTrustFacts.mockResolvedValue({
      referenceNumber: "4471",
      verifiedAt: checked,
      projectsCount: 7,
    });
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    const own = await svc.getOwnPublicView("u1");
    const pub = await svc.getPublicView("p1");

    expect(own.referenceNumber).toBe("4471");
    expect(own.projectsCount).toBe(7);
    expect(own.verifiedAt).toBe(checked.toISOString());
    // The owner view is a strict SUPERSET of the public one — same story,
    // plus the two fields only the owner's own screen needs. Byte equality
    // stopped being the right assertion when `city` moved onto it.
    expect(own).toMatchObject(pub);
    expect(own.city).toBe("Cairo");
    expect(own.memberSince).toBe(baseProfile().createdAt.toISOString());
  });

  it("does not leak the owner-only fields onto the public read", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    const pub = await svc.getPublicView("p1");

    expect(pub).not.toHaveProperty("city");
    expect(pub).not.toHaveProperty("memberSince");
  });

  it("mints a logo key under this producer, and hands back no public URL", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    const view = await svc.createLogoUploadUrl("u1", {
      contentType: "image/png",
      sizeBytes: 2048,
    });

    expect(view.key).toMatch(/^producer\/p1\/logo\/[^/]+\.png$/);
    expect(view).not.toHaveProperty("publicUrl");
  });

  it("refuses a logo key minted for another producer", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    await expect(
      svc.updateOwn("u1", { logoKey: "producer/p-other/logo/x.png" }),
    ).rejects.toBeInstanceOf(ProducerLogoKeyInvalidError);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("stores the logo as a server-built URL, and clears it on null", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );

    await svc.updateOwn("u1", { logoKey: "producer/p1/logo/x.png" });
    expect(repo.update).toHaveBeenCalledWith("p1", {
      logoUrl: "https://cdn.example/producer/p1/logo/x.png",
    });

    await svc.updateOwn("u1", { logoKey: null });
    expect(repo.update).toHaveBeenLastCalledWith("p1", { logoUrl: null });
  });

  it("reports no plan price until a deployment configures one", () => {
    // A price is a promise. Rendering a placeholder as settled is how a
    // figure nobody approved ends up quoted back at you.
    const repo = makeRepo();
    const unset = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(null),
      verification,
      accountTypes,
    );
    expect(unset.planPreview().priceEgpPerMonth).toBeNull();

    const configured = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(900),
      verification,
      accountTypes,
    );
    expect(configured.planPreview().priceEgpPerMonth).toBe(900);
  });

  describe("getPublicProfile (Credits/Productions refactor)", () => {
    it("returns rich profile with city + memberSince", async () => {
      const repo = makeRepo();
      const created = new Date("2024-06-01T00:00:00Z");
      repo.findById.mockResolvedValue(baseProfile({ createdAt: created }));
      const svc = new ProducerService(
        repo as unknown as ProducerRepository,
        makeR2Stub(),
        makePlanConfigStub(),
        verification,
        accountTypes,
      );

      const profile = await svc.getPublicProfile("p1");

      expect(profile).toMatchObject({
        id: "p1",
        companyName: "Acme",
        city: "Cairo",
        memberSince: created.toISOString(),
      });
    });

    it("throws NotFound for a non-existent producer", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(null);
      const svc = new ProducerService(
        repo as unknown as ProducerRepository,
        makeR2Stub(),
        makePlanConfigStub(),
        verification,
        accountTypes,
      );
      await expect(svc.getPublicProfile("p1")).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });

    it("throws NotFound for a soft-deleted producer (do not surface deleted profiles)", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ deletedAt: new Date("2026-01-01T00:00:00Z") }),
      );
      const svc = new ProducerService(
        repo as unknown as ProducerRepository,
        makeR2Stub(),
        makePlanConfigStub(),
        verification,
        accountTypes,
      );
      await expect(svc.getPublicProfile("p1")).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  });
});

// QA 2026-11-02: companyName is public (cards, threads, notifications) and
// was never redacted.
describe("ProducerService — companyName redaction", () => {
  it("redacts contact details on create and update", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValueOnce(null);
    repo.create.mockResolvedValue(baseProfile());
    const svc = new ProducerService(
      repo as unknown as ProducerRepository,
      makeR2Stub(),
      makePlanConfigStub(),
      verification,
      accountTypes,
    );
    await svc.createForUser("u1", {
      companyName: "Acme 01012345678",
      companyType: "studio",
      city: "Cairo",
      governorate: "Cairo",
    });
    expect(repo.create.mock.calls[0][0]).toMatchObject({
      companyName: "Acme [hidden]",
    });

    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockResolvedValue(baseProfile());
    await svc.updateOwn("u1", { companyName: "Acme insta: acme_eg" });
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      companyName: "Acme insta: [hidden]",
    });
  });
});
