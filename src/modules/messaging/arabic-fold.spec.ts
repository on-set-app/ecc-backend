import { Prisma } from "@prisma/client";

import {
  ARABIC_FOLD_FROM,
  ARABIC_FOLD_TO,
  foldArabic,
  foldArabicSql,
} from "./arabic-fold";

// =============================================================================
// UX phase B2: the inbox search folds Arabic spelling variants the same way
// in TS (the term) and SQL (the columns). The SQL itself runs for real in
// test/integration/messages-inbox.spec.ts, which also checks the index.
// =============================================================================

describe("foldArabic", () => {
  it.each([
    ["أ", "ا"],
    ["إ", "ا"],
    ["آ", "ا"],
    ["ٱ", "ا"],
    ["ى", "ي"],
    ["ة", "ه"],
  ])("folds %s to %s", (from, to) => {
    expect(foldArabic(from)).toBe(to);
  });

  it("folds both spellings of a word to the same text", () => {
    expect(foldArabic("مدرسة")).toBe(foldArabic("مدرسه"));
    expect(foldArabic("على")).toBe(foldArabic("علي"));
    expect(foldArabic("أحمد")).toBe(foldArabic("احمد"));
    expect(foldArabic("إيمان")).toBe(foldArabic("ايمان"));
    expect(foldArabic("آمال")).toBe(foldArabic("امال"));
  });

  it("leaves the folded letters' targets and other text as they are", () => {
    expect(foldArabic("اية مكتبه")).toBe("ايه مكتبه");
    expect(foldArabic("Cairo Nights 100% _x\\")).toBe("Cairo Nights 100% _x\\");
    expect(foldArabic("😀 نهر")).toBe("😀 نهر");
  });

  it("keeps the length, so the 100-character limit means the same", () => {
    const text = ARABIC_FOLD_FROM.repeat(10);
    expect(foldArabic(text)).toHaveLength(text.length);
  });
});

describe("foldArabicSql", () => {
  it("translates the column with the same two strings, as literals", () => {
    const sql = foldArabicSql(Prisma.sql`m."body"`);
    expect(sql.text).toBe(
      `translate(m."body", '${ARABIC_FOLD_FROM}', '${ARABIC_FOLD_TO}')`,
    );
    expect(sql.values).toEqual([]);
  });

  it("pairs every folded letter with one target", () => {
    expect(Array.from(ARABIC_FOLD_FROM)).toHaveLength(
      Array.from(ARABIC_FOLD_TO).length,
    );
    expect(ARABIC_FOLD_FROM).not.toMatch(/'/);
    expect(ARABIC_FOLD_TO).not.toMatch(/'/);
  });
});
