import { PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH } from "@shared";

import {
  changesAccountType,
  findLabelClash,
  isSameOrder,
  newAccountTypeKey,
  type AccountTypeLabelRow,
} from "./producer-account-type.rules";

const T = new Date("2026-12-16T10:00:00.000Z");

const ROWS: AccountTypeLabelRow[] = [
  {
    id: "t_agency",
    key: "ADVERTISING_AGENCY",
    labelAr: "وكالة إعلانات",
    labelEn: "Advertising Agency",
    archivedAt: null,
  },
  {
    id: "t_old",
    key: "CASTING_OFFICE",
    labelAr: "مكتب كاستينج",
    labelEn: "Casting office",
    archivedAt: T,
  },
];

describe("findLabelClash", () => {
  it("finds nothing for fresh labels", () => {
    expect(
      findLabelClash({ ar: "وكالة مواهب", en: "Talent agency" }, ROWS),
    ).toBeNull();
  });

  it("clashes on either label of a live type, ignoring case and spacing", () => {
    expect(
      findLabelClash({ ar: "جديد", en: "  advertising   AGENCY " }, ROWS),
    ).toBe("t_agency");
    expect(findLabelClash({ ar: "وكالة إعلانات", en: "Ads" }, ROWS)).toBe(
      "t_agency",
    );
    // Across languages too: an English label equal to a stored Arabic one.
    expect(findLabelClash({ ar: "advertising agency", en: "Y" }, ROWS)).toBe(
      "t_agency",
    );
  });

  it("lets an archived type's labels go", () => {
    expect(
      findLabelClash({ ar: "مكتب كاستينج", en: "Casting office" }, ROWS),
    ).toBeNull();
  });

  it("skips the type being edited", () => {
    expect(
      findLabelClash(
        { ar: "وكالة إعلانات", en: "Advertising Agency" },
        ROWS,
        "t_agency",
      ),
    ).toBeNull();
    expect(
      findLabelClash({ ar: "مكتب", en: "Advertising agency" }, ROWS, "t_old"),
    ).toBe("t_agency");
  });
});

describe("newAccountTypeKey", () => {
  it("takes the label's key when no type holds it", () => {
    expect(newAccountTypeKey("TALENT_AGENCY", ROWS)).toEqual({
      key: "TALENT_AGENCY",
    });
  });

  it("refuses a key an archived type holds, naming it (restore it instead)", () => {
    expect(newAccountTypeKey("CASTING_OFFICE", ROWS)).toEqual({
      existingTypeId: "t_old",
    });
  });

  it("numbers the key past a live type that holds it: _2, then _3", () => {
    expect(newAccountTypeKey("ADVERTISING_AGENCY", ROWS)).toEqual({
      key: "ADVERTISING_AGENCY_2",
    });
    const withSecond: AccountTypeLabelRow[] = [
      ...ROWS,
      { ...ROWS[0]!, id: "t_agency_2", key: "ADVERTISING_AGENCY_2" },
    ];
    expect(newAccountTypeKey("ADVERTISING_AGENCY", withSecond)).toEqual({
      key: "ADVERTISING_AGENCY_3",
    });
  });

  it("skips a numbered key an archived type holds (keys are permanent)", () => {
    const rows: AccountTypeLabelRow[] = [
      ...ROWS,
      {
        ...ROWS[1]!,
        id: "t_agency_2_old",
        key: "ADVERTISING_AGENCY_2",
      },
    ];
    expect(newAccountTypeKey("ADVERTISING_AGENCY", rows)).toEqual({
      key: "ADVERTISING_AGENCY_3",
    });
  });

  it("keeps a numbered key within the key length limit", () => {
    const long = "A".repeat(PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH);
    const rows: AccountTypeLabelRow[] = [{ ...ROWS[0]!, key: long }];
    const result = newAccountTypeKey(long, rows);
    expect(result).toEqual({
      key: `${"A".repeat(PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH - 2)}_2`,
    });
  });
});

describe("changesAccountType (a no-op PATCH writes nothing)", () => {
  const live = ROWS[0]!;
  const archived = ROWS[1]!;

  it("is false for the same labels and the same archived state", () => {
    expect(
      changesAccountType(live, {
        label: { ar: "وكالة إعلانات", en: "Advertising Agency" },
        archived: false,
      }),
    ).toBe(false);
    expect(changesAccountType(archived, { archived: true })).toBe(false);
  });

  it("is true for a new label in either language", () => {
    expect(
      changesAccountType(live, {
        label: { ar: "وكالة إعلانات", en: "Advertising agency" },
      }),
    ).toBe(true);
    expect(
      changesAccountType(live, {
        label: { ar: "وكالة دعاية", en: "Advertising Agency" },
      }),
    ).toBe(true);
  });

  it("is true for an archive or a restore", () => {
    expect(changesAccountType(live, { archived: true })).toBe(true);
    expect(changesAccountType(archived, { archived: false })).toBe(true);
  });
});

describe("isSameOrder (a reorder to the same order writes nothing)", () => {
  it("compares position by position", () => {
    expect(isSameOrder(["a", "b", "c"], ["a", "b", "c"])).toBe(true);
    expect(isSameOrder(["b", "a", "c"], ["a", "b", "c"])).toBe(false);
    expect(isSameOrder(["a", "b"], ["a", "b", "c"])).toBe(false);
  });
});
