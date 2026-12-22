import { Prisma } from "@prisma/client";

// =============================================================================
// UX phase B2: inbox search treats common Arabic spelling variants as one
// letter, on both sides of the match:
//   أ إ آ ٱ → ا   (alef with hamza above / below, with madda, wasla)
//   ى → ي         (alef maksura and yeh)
//   ة → ه         (teh marbuta and heh)
// The query is folded in TS (`foldArabic`) and every searched column in SQL
// (`foldArabicSql`), from the same two strings. The message-text trigram
// index is built on exactly `translate("body", FROM, TO)` for USER messages
// (migration 20261221110200_ux_b2_message_body_trgm), so a change here needs
// a new migration for that index; the integration spec checks they agree.
// =============================================================================

/** Letters folded away, in the order of ARABIC_FOLD_TO. */
export const ARABIC_FOLD_FROM = "\u0623\u0625\u0622\u0671\u0649\u0629";
/** What each letter of ARABIC_FOLD_FROM becomes. */
export const ARABIC_FOLD_TO = "\u0627\u0627\u0627\u0627\u064A\u0647";

const FOLD = new Map(
  Array.from(ARABIC_FOLD_FROM, (from, i) => [from, ARABIC_FOLD_TO[i]]),
);

/** The search term as the folded columns read. */
export function foldArabic(text: string): string {
  return Array.from(text, (ch) => FOLD.get(ch) ?? ch).join("");
}

// Fixed constants (never request input), spliced in as SQL literals so the
// expression matches the index expression exactly; a bound parameter would
// not match it in a generic plan.
const FROM_LITERAL = Prisma.raw(`'${ARABIC_FOLD_FROM}'`);
const TO_LITERAL = Prisma.raw(`'${ARABIC_FOLD_TO}'`);

/** `column` folded in SQL, as `foldArabic` folds the term. */
export function foldArabicSql(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(${column}, ${FROM_LITERAL}, ${TO_LITERAL})`;
}
