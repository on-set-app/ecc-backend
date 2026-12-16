import type { ProducerProfile } from "@prisma/client";

import { ValidationError } from "../../common/errors/app-error";

import {
  accountGroupOf,
  accountTypeKeyOf,
  planProducerAccount,
  type StoredProducerAccount,
} from "./producer-account.rules";

function stored(
  overrides: Partial<StoredProducerAccount> = {},
): StoredProducerAccount {
  return {
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    companyType: "studio",
    entityType: "COMPANY",
    ...overrides,
  } satisfies Pick<
    ProducerProfile,
    "accountGroup" | "accountTypeKey" | "companyType" | "entityType"
  >;
}

function issuePathOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    return (err as ValidationError).params.field;
  }
  throw new Error("expected a ValidationError");
}

describe("accountGroupOf / accountTypeKeyOf (stored rows)", () => {
  it("reads the stored group and type", () => {
    const row = stored({
      accountGroup: "AGENCY",
      companyType: "agency",
      accountTypeKey: "CASTING_AGENCY",
    });
    expect(accountGroupOf(row)).toBe("AGENCY");
    expect(accountTypeKeyOf(row)).toBe("CASTING_AGENCY");
  });

  it("derives both from companyType on a row an older revision wrote (nulls)", () => {
    const row = stored({
      accountGroup: null,
      accountTypeKey: null,
      companyType: "freelance",
      entityType: "INDIVIDUAL",
    });
    expect(accountGroupOf(row)).toBe("INDEPENDENT");
    expect(accountTypeKeyOf(row)).toBe("PRODUCER");
  });

  it("follows a companyType an older revision changed after the migration", () => {
    const row = stored({ companyType: "brand" });
    expect(accountGroupOf(row)).toBe("BRAND");
    expect(accountTypeKeyOf(row)).toBe("BRAND");
  });

  it("keeps the stored group for a companyType outside the four, else goes by entityType", () => {
    expect(
      accountGroupOf(
        stored({ companyType: "production_house", accountGroup: "AGENCY" }),
      ),
    ).toBe("AGENCY");
    expect(
      accountGroupOf(
        stored({
          companyType: "production_house",
          accountGroup: null,
          entityType: "INDIVIDUAL",
        }),
      ),
    ).toBe("INDEPENDENT");
    expect(
      accountGroupOf(
        stored({ companyType: "production_house", accountGroup: null }),
      ),
    ).toBe("PRODUCTION_COMPANY");
  });
});

describe("planProducerAccount — create", () => {
  it.each([
    [{ accountGroup: "AGENCY" }, "AGENCY", "COMPANY"],
    [{ companyType: "freelance" }, "INDEPENDENT", "INDIVIDUAL"],
    [{ companyType: "brand", accountGroup: "BRAND" }, "BRAND", "COMPANY"],
    [
      { accountGroup: "INDEPENDENT", entityType: "INDIVIDUAL" },
      "INDEPENDENT",
      "INDIVIDUAL",
    ],
  ] as const)("%o → %s / %s", (input, group, entityType) => {
    expect(planProducerAccount(input, null)).toEqual({
      group,
      entityType,
      groupSent: true,
    });
  });

  it("refuses a companyType that disagrees with accountGroup (path companyType)", () => {
    expect(
      issuePathOf(() =>
        planProducerAccount(
          { companyType: "studio", accountGroup: "AGENCY" },
          null,
        ),
      ),
    ).toBe("companyType");
  });

  it("refuses an entityType that disagrees with the group (path entityType)", () => {
    expect(
      issuePathOf(() =>
        planProducerAccount(
          { accountGroup: "BRAND", entityType: "INDIVIDUAL" },
          null,
        ),
      ),
    ).toBe("entityType");
    expect(() =>
      planProducerAccount(
        { companyType: "freelance", entityType: "COMPANY" },
        null,
      ),
    ).toThrow(/entityType COMPANY does not match companyType "freelance"/);
  });

  it("names the field the client sent in the entityType message", () => {
    expect(() =>
      planProducerAccount(
        { accountGroup: "BRAND", entityType: "INDIVIDUAL" },
        null,
      ),
    ).toThrow(/^entityType INDIVIDUAL does not match accountGroup BRAND /);
    expect(() =>
      planProducerAccount(
        {
          accountGroup: "BRAND",
          companyType: "brand",
          entityType: "INDIVIDUAL",
        },
        null,
      ),
    ).toThrow(/does not match accountGroup BRAND /);
    expect(() =>
      planProducerAccount({ entityType: "INDIVIDUAL" }, stored()),
    ).toThrow(
      /^entityType INDIVIDUAL does not match the account's group PRODUCTION_COMPANY /,
    );
  });

  it("refuses neither group nor companyType", () => {
    expect(issuePathOf(() => planProducerAccount({}, null))).toBe(
      "accountGroup",
    );
  });

  it.each(["contactName", "jobTitle"] as const)(
    "refuses %s for an INDIVIDUAL account, naming the field",
    (field) => {
      expect(
        issuePathOf(() =>
          planProducerAccount(
            { accountGroup: "INDEPENDENT", [field]: "Mona" },
            null,
          ),
        ),
      ).toBe(field);
    },
  );

  it("takes contact fields for an organisation, and null for an individual", () => {
    expect(
      planProducerAccount(
        { accountGroup: "AGENCY", contactName: "Mona", jobTitle: "CEO" },
        null,
      ).group,
    ).toBe("AGENCY");
    expect(
      planProducerAccount(
        { accountGroup: "INDEPENDENT", contactName: null, jobTitle: null },
        null,
      ).group,
    ).toBe("INDEPENDENT");
  });
});

describe("planProducerAccount — update", () => {
  it("keeps the stored group when nothing group-related is sent", () => {
    expect(planProducerAccount({}, stored())).toEqual({
      group: "PRODUCTION_COMPANY",
      entityType: "COMPANY",
      groupSent: false,
    });
  });

  it("moves to the group a set-2 companyType names", () => {
    expect(planProducerAccount({ companyType: "agency" }, stored()).group).toBe(
      "AGENCY",
    );
  });

  it("checks a lone entityType against the stored group", () => {
    expect(
      issuePathOf(() =>
        planProducerAccount({ entityType: "INDIVIDUAL" }, stored()),
      ),
    ).toBe("entityType");
    expect(planProducerAccount({ entityType: "COMPANY" }, stored())).toEqual({
      group: "PRODUCTION_COMPANY",
      entityType: "COMPANY",
      groupSent: true,
    });
  });

  it("checks contact fields against the group the account ends up in", () => {
    const independent = stored({
      accountGroup: "INDEPENDENT",
      accountTypeKey: "PRODUCER",
      companyType: "freelance",
      entityType: "INDIVIDUAL",
    });
    expect(
      issuePathOf(() => planProducerAccount({ jobTitle: "CEO" }, independent)),
    ).toBe("jobTitle");
    expect(
      planProducerAccount(
        { accountGroup: "AGENCY", jobTitle: "CEO" },
        independent,
      ).group,
    ).toBe("AGENCY");
    expect(
      issuePathOf(() =>
        planProducerAccount(
          { companyType: "freelance", contactName: "Mona" },
          stored(),
        ),
      ),
    ).toBe("contactName");
  });
});
