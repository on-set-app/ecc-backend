import {
  buildProducerAccountTypeIndex,
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
  type ProducerAccountTypeTaxonomyView,
} from "@shared";

import { ProducerAccountTypeInvalidError } from "../../common/errors/domain-errors";

import { resolveAccountTypeKey } from "./producer-account-type.validator";

const VIEW: ProducerAccountTypeTaxonomyView = {
  revision: 5,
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
              label: { ar: "قديمة", en: "Old agency" },
              archived: true,
            },
          ],
        }
      : g,
  ),
};
const INDEX = buildProducerAccountTypeIndex(VIEW);

describe("resolveAccountTypeKey", () => {
  it("takes a live key of the group", () => {
    expect(resolveAccountTypeKey(INDEX, "AGENCY", "CASTING_AGENCY", null)).toBe(
      "CASTING_AGENCY",
    );
  });

  it.each([
    ["an unknown key", "NOPE", "AGENCY"],
    ["an archived key", "OLD_AGENCY", "AGENCY"],
    ["a key of another group", "CASTING_AGENCY", "BRAND"],
  ] as const)(
    "refuses %s with the key and group in params",
    (_l, key, group) => {
      let thrown: unknown;
      try {
        resolveAccountTypeKey(INDEX, group, key, null);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ProducerAccountTypeInvalidError);
      expect(thrown).toMatchObject({
        code: "PRODUCER_ACCOUNT_TYPE_INVALID",
        status: 400,
        params: { accountTypeKey: key, accountGroup: group },
      });
    },
  );

  it("lets an update re-send the stored key after it was archived", () => {
    expect(
      resolveAccountTypeKey(INDEX, "AGENCY", "OLD_AGENCY", "OLD_AGENCY"),
    ).toBe("OLD_AGENCY");
  });

  it("keeps the stored key when none is sent and it is in the group", () => {
    expect(
      resolveAccountTypeKey(INDEX, "AGENCY", undefined, "OLD_AGENCY"),
    ).toBe("OLD_AGENCY");
  });

  it("falls back to the group's default otherwise (create, or a group change)", () => {
    expect(resolveAccountTypeKey(INDEX, "INDEPENDENT", undefined, null)).toBe(
      "PRODUCER",
    );
    expect(
      resolveAccountTypeKey(INDEX, "BRAND", undefined, "CASTING_AGENCY"),
    ).toBe("BRAND");
  });
});
