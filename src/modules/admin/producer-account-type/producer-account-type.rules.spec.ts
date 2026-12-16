import {
  findDuplicateAccountType,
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

describe("findDuplicateAccountType", () => {
  it("finds nothing for a fresh key and fresh labels", () => {
    expect(
      findDuplicateAccountType(
        {
          key: "TALENT_AGENCY",
          label: { ar: "وكالة مواهب", en: "Talent agency" },
        },
        ROWS,
      ),
    ).toBeNull();
  });

  it("clashes on a taken key, archived types included (restore it instead)", () => {
    expect(
      findDuplicateAccountType(
        { key: "CASTING_OFFICE", label: { ar: "جديد", en: "Casting-office" } },
        ROWS,
      ),
    ).toBe("t_old");
  });

  it("clashes on either label of a live type, ignoring case and spacing", () => {
    expect(
      findDuplicateAccountType(
        { key: "ADS", label: { ar: "جديد", en: "  advertising   AGENCY " } },
        ROWS,
      ),
    ).toBe("t_agency");
    expect(
      findDuplicateAccountType(
        { key: "ADS", label: { ar: "وكالة إعلانات", en: "Ads" } },
        ROWS,
      ),
    ).toBe("t_agency");
    // Across languages too: an English label equal to a stored Arabic one.
    expect(
      findDuplicateAccountType(
        { key: "X", label: { ar: "advertising agency", en: "Y" } },
        ROWS,
      ),
    ).toBe("t_agency");
  });

  it("lets an archived type's labels go when the key differs", () => {
    expect(
      findDuplicateAccountType(
        { key: "CASTING", label: { ar: "مكتب كاستينج", en: "Casting" } },
        ROWS,
      ),
    ).toBeNull();
  });

  it("skips the type being edited, and checks labels only without a key", () => {
    expect(
      findDuplicateAccountType(
        { label: { ar: "وكالة إعلانات", en: "Advertising Agency" } },
        ROWS,
        "t_agency",
      ),
    ).toBeNull();
    expect(
      findDuplicateAccountType(
        { label: { ar: "مكتب", en: "Advertising agency" } },
        ROWS,
        "t_old",
      ),
    ).toBe("t_agency");
  });
});
