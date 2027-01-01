import type { ProducerProfile } from "@prisma/client";

import {
  buildProducerAccountTypeIndex,
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
  type CreateProducerProfileInput,
  type ProducerAccountTypeTaxonomyView,
} from "@shared";

import type { ProducerAccountTypeService } from "../producer-account-type/producer-account-type.service";
import { ProducerAccountTypeValidator } from "../producer-account-type/producer-account-type.validator";

import { ProducerService } from "./producer.service";
import type { ProducerRepository } from "./producer.repository";

// =============================================================================
// Round 4 set 3 — producer sign-up extras through ProducerService: account
// group and type (contract §5.2), contact person, about and social links, and
// what each view shows. The group/companyType/entityType rule itself is
// covered in producer-account.rules.spec.
// =============================================================================

/** The seed plus a live and an archived extra agency type. */
const TYPES: ProducerAccountTypeTaxonomyView = {
  revision: 3,
  groups: PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.map((g) =>
    g.group === "AGENCY"
      ? {
          ...g,
          types: [
            ...g.types,
            {
              id: "t_casting",
              key: "CASTING_AGENCY",
              label: { ar: "وكالة كاستينج", en: "Casting agency" },
              archived: false,
            },
            {
              id: "t_old",
              key: "OLD_AGENCY",
              label: { ar: "وكالة قديمة", en: "Old agency" },
              archived: true,
            },
          ],
        }
      : g,
  ),
};

const NOW = new Date("2026-12-16T09:00:00Z");

function profile(overrides: Partial<ProducerProfile> = {}): ProducerProfile {
  return {
    id: "p1",
    userId: "u1",
    companyName: "Nile Films",
    companyType: "agency",
    city: "Cairo",
    governorate: "Cairo",
    website: null,
    logoUrl: null,
    foundedYear: null,
    verified: false,
    firstProjectApprovedAt: null,
    canSearchTalent: false,
    applicantsSeenAt: null,
    entityType: "COMPANY",
    verifiedAt: null,
    verificationExpiresAt: null,
    verifiedEntityType: null,
    verificationReminder30SentAt: null,
    verificationReminder7SentAt: null,
    accountGroup: "AGENCY",
    accountTypeKey: "CASTING_AGENCY",
    contactName: "Mona Adel",
    jobTitle: "Casting director",
    about: null,
    socialLinks: [],
    country: "EG",
    portfolioLinks: [],
    ratingAvg: null,
    ratingCount: 0,
    paidOnTimeCount: 0,
    paidAttestationCount: 0,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function setup(current: ProducerProfile | null = profile()) {
  const repo = {
    findByUserId: jest.fn().mockResolvedValue(current),
    findById: jest.fn().mockResolvedValue(current),
    create: jest.fn(async (data: Record<string, unknown>) => data),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => ({
      ...current,
      ...data,
    })),
    findTrustFacts: jest.fn().mockResolvedValue({
      referenceNumber: null,
      verifiedAt: null,
      projectsCount: 0,
    }),
    findAccountPhone: jest.fn().mockResolvedValue("+201000000000"),
  };
  const recompute = jest.fn().mockResolvedValue("NONE");
  const service = new ProducerService(
    repo as unknown as ProducerRepository,
    {} as ConstructorParameters<typeof ProducerService>[1],
    {} as ConstructorParameters<typeof ProducerService>[2],
    { recompute } as unknown as ConstructorParameters<
      typeof ProducerService
    >[3],
    new ProducerAccountTypeValidator({
      index: async () => buildProducerAccountTypeIndex(TYPES),
    } as unknown as ProducerAccountTypeService),
  );
  const created = () => repo.create.mock.calls[0][0];
  const updated = () => repo.update.mock.calls[0][1];
  return { repo, service, recompute, created, updated };
}

const BASE = { companyName: "Nile Films", city: "Cairo", governorate: "Cairo" };
const create = (input: Record<string, unknown>) =>
  ({ ...BASE, ...input }) as CreateProducerProfileInput;

describe("ProducerService — account group and type on create", () => {
  it("takes accountGroup alone: companyType and entityType follow, default type", async () => {
    const { service, created } = setup(null);
    await service.createForUser("u1", create({ accountGroup: "INDEPENDENT" }));
    expect(created()).toMatchObject({
      companyType: "freelance",
      entityType: "INDIVIDUAL",
      accountGroup: "INDEPENDENT",
      accountType: { connect: { key: "PRODUCER" } },
    });
  });

  it("derives the group and default type from a set-2 companyType", async () => {
    const { service, created } = setup(null);
    await service.createForUser("u1", create({ companyType: "studio" }));
    expect(created()).toMatchObject({
      companyType: "studio",
      entityType: "COMPANY",
      accountGroup: "PRODUCTION_COMPANY",
      accountType: { connect: { key: "MEDIA_PRODUCTION_HOUSE" } },
    });
  });

  it("stores a live type of the group", async () => {
    const { service, created } = setup(null);
    await service.createForUser(
      "u1",
      create({ accountGroup: "AGENCY", accountTypeKey: "CASTING_AGENCY" }),
    );
    expect(created()).toMatchObject({
      accountGroup: "AGENCY",
      accountType: { connect: { key: "CASTING_AGENCY" } },
    });
  });

  it.each([
    ["unknown", "AGENCY", "NOPE"],
    ["archived", "AGENCY", "OLD_AGENCY"],
    ["in another group", "BRAND", "CASTING_AGENCY"],
  ])(
    "refuses a type that is %s with PRODUCER_ACCOUNT_TYPE_INVALID",
    async (_label, accountGroup, accountTypeKey) => {
      const { service, repo } = setup(null);
      await expect(
        service.createForUser("u1", create({ accountGroup, accountTypeKey })),
      ).rejects.toMatchObject({
        code: "PRODUCER_ACCOUNT_TYPE_INVALID",
        status: 400,
        params: { accountTypeKey, accountGroup },
      });
      expect(repo.create).not.toHaveBeenCalled();
    },
  );

  it("refuses a companyType that disagrees with accountGroup", async () => {
    const { service, repo } = setup(null);
    await expect(
      service.createForUser(
        "u1",
        create({ companyType: "studio", accountGroup: "BRAND" }),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      params: { field: "companyType" },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("stores the contact person for an organisation", async () => {
    const { service, created } = setup(null);
    await service.createForUser(
      "u1",
      create({ accountGroup: "BRAND", contactName: "Mona", jobTitle: "CEO" }),
    );
    expect(created()).toMatchObject({ contactName: "Mona", jobTitle: "CEO" });
  });

  it.each(["contactName", "jobTitle"])(
    "refuses %s for an INDIVIDUAL, naming the field",
    async (field) => {
      const { service, repo } = setup(null);
      await expect(
        service.createForUser(
          "u1",
          create({ accountGroup: "INDEPENDENT", [field]: "Mona" }),
        ),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        params: { field, issues: [expect.objectContaining({ path: [field] })] },
      });
      expect(repo.create).not.toHaveBeenCalled();
    },
  );

  it("redacts contact details in about and stores the social links", async () => {
    const { service, created } = setup(null);
    const socialLinks = [
      { platform: "LINKEDIN", url: "https://linkedin.com/company/nile" },
    ];
    await service.createForUser(
      "u1",
      create({
        accountGroup: "AGENCY",
        about: "Call us on 01012345678 for castings",
        socialLinks,
      }),
    );
    expect(created().about).not.toContain("01012345678");
    expect(created().socialLinks).toEqual(socialLinks);
  });

  it("stores an empty about as none", async () => {
    const { service, created } = setup(null);
    await service.createForUser(
      "u1",
      create({ accountGroup: "AGENCY", about: "" }),
    );
    expect(created().about).toBeNull();
  });
});

describe("ProducerService — account group and type on update", () => {
  it("changes the type within the group, and touches nothing else", async () => {
    const { service, updated, recompute } = setup();
    await service.updateOwn("u1", { accountTypeKey: "ADVERTISING_AGENCY" });
    expect(updated()).toEqual({
      accountType: { connect: { key: "ADVERTISING_AGENCY" } },
    });
    expect(recompute).not.toHaveBeenCalled();
  });

  it("refuses a newly picked archived type, keeps the stored one re-sent", async () => {
    const fresh = setup();
    await expect(
      fresh.service.updateOwn("u1", { accountTypeKey: "OLD_AGENCY" }),
    ).rejects.toMatchObject({ code: "PRODUCER_ACCOUNT_TYPE_INVALID" });

    const archivedHolder = setup(profile({ accountTypeKey: "OLD_AGENCY" }));
    await archivedHolder.service.updateOwn("u1", {
      accountGroup: "AGENCY",
      accountTypeKey: "OLD_AGENCY",
      city: "Giza",
    });
    expect(archivedHolder.updated()).toEqual({
      companyType: "agency",
      city: "Giza",
    });
  });

  it("keeps the stored type when the group is re-sent without one", async () => {
    const { service, updated } = setup();
    await service.updateOwn("u1", { accountGroup: "AGENCY" });
    expect(updated()).toEqual({ companyType: "agency" });
  });

  it("moves to another organisation group: default type and companyType follow, entityType stays COMPANY", async () => {
    const { service, updated, recompute } = setup();
    await service.updateOwn("u1", { accountGroup: "BRAND" });
    expect(updated()).toEqual({
      accountGroup: "BRAND",
      accountType: { connect: { key: "BRAND" } },
      companyType: "brand",
    });
    expect(recompute).not.toHaveBeenCalled();
  });

  it("refuses a type outside the group it moves to", async () => {
    const { service, repo } = setup();
    await expect(
      service.updateOwn("u1", {
        accountGroup: "BRAND",
        accountTypeKey: "CASTING_AGENCY",
      }),
    ).rejects.toMatchObject({
      code: "PRODUCER_ACCOUNT_TYPE_INVALID",
      params: { accountTypeKey: "CASTING_AGENCY", accountGroup: "BRAND" },
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("clears the contact person when the account becomes INDIVIDUAL", async () => {
    const { service, updated, recompute } = setup();
    await service.updateOwn("u1", { accountGroup: "INDEPENDENT" });
    expect(updated()).toEqual({
      entityType: "INDIVIDUAL",
      accountGroup: "INDEPENDENT",
      accountType: { connect: { key: "PRODUCER" } },
      companyType: "freelance",
      contactName: null,
      jobTitle: null,
    });
    expect(recompute).toHaveBeenCalledWith("u1", "ENTITY_TYPE_CHANGED");
  });

  it("refuses a contact person for an INDIVIDUAL account", async () => {
    const independent = profile({
      companyType: "freelance",
      entityType: "INDIVIDUAL",
      accountGroup: "INDEPENDENT",
      accountTypeKey: "PRODUCER",
      contactName: null,
      jobTitle: null,
    });
    const { service, repo } = setup(independent);
    await expect(
      service.updateOwn("u1", { contactName: "Mona" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      params: { field: "contactName" },
    });
    expect(repo.update).not.toHaveBeenCalled();
    // null is fine (nothing to clear).
    await service.updateOwn("u1", { contactName: null, city: "Giza" });
    expect(repo.update).toHaveBeenCalledWith("p1", { city: "Giza" });
  });

  describe("a verified row set 2 left with entityType out of step with its group", () => {
    // normaliseEntityTypes skips verified rows, so these exist. The group's
    // entity type decides the contact fields — when they are checked and
    // when they are kept — so a value either saves or is a 400.
    it("saves a contact person on a studio still verified as INDIVIDUAL", async () => {
      const studio = profile({
        companyType: "studio",
        entityType: "INDIVIDUAL",
        verified: true,
        verifiedEntityType: "INDIVIDUAL",
        accountGroup: "PRODUCTION_COMPANY",
        accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
        contactName: null,
        jobTitle: null,
      });
      const { service, updated, recompute } = setup(studio);

      await service.updateOwn("u1", { contactName: "Mona", jobTitle: "CEO" });

      expect(updated()).toEqual({ contactName: "Mona", jobTitle: "CEO" });
      expect(recompute).not.toHaveBeenCalled();
    });

    it("refuses, and clears, a contact person on a freelancer still verified as COMPANY", async () => {
      const freelancer = profile({
        companyType: "freelance",
        entityType: "COMPANY",
        verified: true,
        verifiedEntityType: "COMPANY",
        accountGroup: "INDEPENDENT",
        accountTypeKey: "PRODUCER",
      });
      const { service, repo } = setup(freelancer);

      await expect(
        service.updateOwn("u1", { contactName: "Karim" }),
      ).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        params: { field: "contactName" },
      });
      expect(repo.update).not.toHaveBeenCalled();

      await service.updateOwn("u1", { city: "Giza" });
      expect(repo.update).toHaveBeenCalledWith("p1", {
        city: "Giza",
        contactName: null,
        jobTitle: null,
      });
    });
  });

  it("sets and clears the contact person, about and links of an organisation", async () => {
    const { service, updated } = setup(profile({ about: "Old" }));
    await service.updateOwn("u1", {
      contactName: "Karim",
      jobTitle: null,
      about: null,
      socialLinks: [],
    });
    expect(updated()).toEqual({
      contactName: "Karim",
      jobTitle: null,
      about: null,
      socialLinks: [],
    });
  });

  it("fills in group and type on a row an older revision wrote", async () => {
    const { service, updated } = setup(
      profile({ accountGroup: null, accountTypeKey: null }),
    );
    await service.updateOwn("u1", { city: "Giza" });
    expect(updated()).toEqual({
      accountGroup: "AGENCY",
      accountType: { connect: { key: "ADVERTISING_AGENCY" } },
      city: "Giza",
    });
  });
});

describe("ProducerService — views (round 4 set 3)", () => {
  const stored = profile({
    about: "We cast commercials.",
    socialLinks: [{ platform: "INSTAGRAM", url: "https://instagram.com/nile" }],
  });

  it("shows group, type, about and links publicly, the contact person only to the owner", async () => {
    const { service } = setup(stored);
    const pub = await service.getPublicView("p1");
    expect(pub).toMatchObject({
      companyType: "agency",
      accountGroup: "AGENCY",
      accountTypeKey: "CASTING_AGENCY",
      about: "We cast commercials.",
      socialLinks: [
        { platform: "INSTAGRAM", url: "https://instagram.com/nile" },
      ],
    });
    expect(pub).not.toHaveProperty("contactName");
    expect(pub).not.toHaveProperty("jobTitle");

    const own = await service.getOwnPublicView("u1");
    expect(own).toMatchObject({
      accountGroup: "AGENCY",
      contactName: "Mona Adel",
      jobTitle: "Casting director",
      entityType: "COMPANY",
    });

    const rich = await service.getPublicProfile("p1");
    expect(rich).not.toHaveProperty("contactName");
    expect(rich.accountTypeKey).toBe("CASTING_AGENCY");
  });

  it("derives group and type for a row an older revision wrote, and drops bad links", async () => {
    const { service } = setup(
      profile({
        accountGroup: null,
        accountTypeKey: null,
        companyType: "freelance",
        entityType: "INDIVIDUAL",
        socialLinks: "not-an-array",
      }),
    );
    expect(await service.getPublicView("p1")).toMatchObject({
      accountGroup: "INDEPENDENT",
      accountTypeKey: "PRODUCER",
      socialLinks: [],
    });
  });
});

// =============================================================================
// UX phase B3b — country, portfolio links and the owner's phone.
// =============================================================================
describe("ProducerService — country, portfolio links, phone (UX phase B3b)", () => {
  it("stores the country (EG when omitted) and the portfolio links on create", async () => {
    const first = setup(null);
    await first.service.createForUser("u1", create({ accountGroup: "AGENCY" }));
    expect(first.created()).toMatchObject({ country: "EG" });
    expect(first.created()).not.toHaveProperty("portfolioLinks");

    const second = setup(null);
    await second.service.createForUser(
      "u1",
      create({
        accountGroup: "AGENCY",
        country: "SA",
        portfolioLinks: ["https://vimeo.com/nile"],
      }),
    );
    expect(second.created()).toMatchObject({
      country: "SA",
      portfolioLinks: ["https://vimeo.com/nile"],
    });
  });

  it("writes only what an update sends; a null list stores []", async () => {
    const untouched = setup();
    await untouched.service.updateOwn("u1", { about: "We cast." });
    expect(untouched.updated()).not.toHaveProperty("country");
    expect(untouched.updated()).not.toHaveProperty("portfolioLinks");

    const replaced = setup();
    await replaced.service.updateOwn("u1", {
      country: "AE",
      portfolioLinks: ["https://behance.net/nile"],
    });
    expect(replaced.updated()).toMatchObject({
      country: "AE",
      portfolioLinks: ["https://behance.net/nile"],
    });

    const cleared = setup();
    await cleared.service.updateOwn("u1", { portfolioLinks: null });
    expect(cleared.updated()).toMatchObject({ portfolioLinks: [] });
  });

  it("keeps a website sent back unchanged as stored, and holds a new one to https", async () => {
    // Older builds send the stored website back on every save.
    for (const stored of [
      "http://nilefilms.example",
      "ftp://nilefilms.example",
      `https://example.com/${"a".repeat(400)}`,
    ]) {
      const same = setup(profile({ website: stored }));
      await same.service.updateOwn("u1", {
        website: ` ${stored} `,
        about: "x",
      });
      expect(same.updated()).not.toHaveProperty("website");
    }

    const upgraded = setup(profile({ website: "http://old.example" }));
    await upgraded.service.updateOwn("u1", { website: "http://new.example" });
    expect(upgraded.updated()).toMatchObject({
      website: "https://new.example",
    });

    const refused = setup(profile({ website: "https://old.example" }));
    await expect(
      refused.service.updateOwn("u1", { website: "ftp://new.example" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      params: { issues: [expect.objectContaining({ path: ["website"] })] },
    });
    expect(refused.repo.update).not.toHaveBeenCalled();

    const cleared = setup(profile({ website: "http://old.example" }));
    await cleared.service.updateOwn("u1", { website: null });
    expect(cleared.updated()).toMatchObject({ website: null });
  });

  it("shows country and links to everyone, the phone to the owner only", async () => {
    const { service, repo } = setup(
      profile({ country: "JO", portfolioLinks: ["https://vimeo.com/nile"] }),
    );
    const own = await service.getOwnPublicView("u1");
    expect(own).toMatchObject({
      country: "JO",
      portfolioLinks: ["https://vimeo.com/nile"],
      phone: "+201000000000",
    });
    expect(repo.findAccountPhone).toHaveBeenCalledWith("u1");

    for (const view of [
      await service.getPublicView("p1"),
      await service.getPublicProfile("p1"),
    ]) {
      expect(view).toMatchObject({
        country: "JO",
        portfolioLinks: ["https://vimeo.com/nile"],
      });
      expect(view).not.toHaveProperty("phone");
    }
  });

  it("reads a soft-deleted producer as missing on GET /v1/producers/:id", async () => {
    const { service } = setup(profile({ deletedAt: new Date() }));
    await expect(service.getPublicView("p1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("answers a null phone when the account has none", async () => {
    const { service, repo } = setup();
    repo.findAccountPhone.mockResolvedValue(null);
    expect((await service.getOwnPublicView("u1")).phone).toBeNull();
  });
});
