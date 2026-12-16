import { NotificationTypeValues } from "@shared";

import {
  coerceLocale,
  renderNotification,
  toRenderTokens,
} from "./notification.templates";

// =============================================================================
// Template rendering — pure functions, easy to unit-test.
// Covers: token substitution, locale fallback, reason variant.
// =============================================================================

describe("renderNotification", () => {
  it("renders the BOOKING_ISSUED template in English with all tokens", () => {
    const result = renderNotification("BOOKING_ISSUED", "en", {
      role: "Lead Actor",
      project: "Cairo Nights",
      producer: "Mizan Studios",
    });
    expect(result.title).toBe("New booking offer");
    expect(result.body).toContain("Lead Actor");
    expect(result.body).toContain("Cairo Nights");
    expect(result.body).toContain("Mizan Studios");
  });

  it("renders the same notification in Arabic", () => {
    const result = renderNotification("BOOKING_ISSUED", "ar", {
      role: "دور البطولة",
      project: "ليالي القاهرة",
      producer: "استوديو ميزان",
    });
    expect(result.title).toBe("عرض حجز جديد");
    expect(result.body).toContain("دور البطولة");
    expect(result.body).toContain("ليالي القاهرة");
    expect(result.body).toContain("استوديو ميزان");
  });

  it("uses the bodyWithReason variant when reason is present (BOOKING_DECLINED)", () => {
    const withReason = renderNotification("BOOKING_DECLINED", "en", {
      role: "Extra",
      talent: "Mario",
      reason: "schedule conflict",
    });
    expect(withReason.body).toContain("schedule conflict");
    const withoutReason = renderNotification("BOOKING_DECLINED", "en", {
      role: "Extra",
      talent: "Mario",
    });
    expect(withoutReason.body).not.toContain("Reason");
    expect(withoutReason.body).not.toContain("schedule");
  });

  it("uses the bodyWithReason variant for BOOKING_CANCELLED with reason", () => {
    const result = renderNotification("BOOKING_CANCELLED", "en", {
      role: "Extra",
      project: "Test",
      producer: "Mizan",
      reason: "budget cut",
    });
    expect(result.body).toContain("budget cut");
  });

  it("replaces missing tokens with empty strings (no leaking placeholders)", () => {
    const result = renderNotification("APPLICATION_SHORTLISTED", "en", {
      role: "Lead",
      // producer/project missing
    });
    // Should NOT contain literal "{producer}" or "{project}"
    expect(result.body).not.toMatch(/\{[a-z]+\}/);
  });
});

describe("coerceLocale", () => {
  it("returns the locale verbatim when supported", () => {
    expect(coerceLocale("en")).toBe("en");
    expect(coerceLocale("ar")).toBe("ar");
  });

  it("falls back to en for unsupported / null / undefined", () => {
    expect(coerceLocale("fr")).toBe("en");
    expect(coerceLocale(null)).toBe("en");
    expect(coerceLocale(undefined)).toBe("en");
    expect(coerceLocale("")).toBe("en");
  });
});

// =============================================================================
// QA 2026-11-02 — locale, gender and moderation coverage.
// =============================================================================

describe("renderNotification — every type, both locales", () => {
  const ALL_TOKENS = {
    role: "R",
    project: "P",
    producer: "Prod",
    talent: "Tal",
    reason: "because",
    days: "2",
    city: "Cairo",
    address: "1 Nile St",
    subjectType: "PROJECT",
    subjectTitle: "Night Shift",
    seatsLeft: "3",
  };

  it.each(
    NotificationTypeValues.flatMap((t) => [
      [t, "en"],
      [t, "ar"],
    ]),
  )(
    "%s/%s renders with no placeholder and no slash-gender wording",
    (type, locale) => {
      const result = renderNotification(
        type as (typeof NotificationTypeValues)[number],
        locale as "en" | "ar",
        ALL_TOKENS,
      );
      expect(result.title.length).toBeGreaterThan(0);
      expect(result.body.length).toBeGreaterThan(0);
      expect(`${result.title} ${result.body}`).not.toMatch(/\{\w+\}/);
      // "قبل/قبلت" style wording reads as a form, not a sentence.
      expect(`${result.title} ${result.body}`).not.toContain("/");
    },
  );
});

describe("VERIFICATION_APPROVED copy", () => {
  it("does not claim a document was deleted", () => {
    const en = renderNotification("VERIFICATION_APPROVED", "en", {});
    const ar = renderNotification("VERIFICATION_APPROVED", "ar", {});
    expect(en.body.toLowerCase()).not.toContain("deleted");
    expect(en.body.toLowerCase()).not.toContain("document");
    expect(ar.body).not.toContain("اتمسحت");
    expect(ar.body).not.toContain("المستند");
  });
});

describe("producer business verification (round 4 set 2)", () => {
  it("does not call a producer verified when one document of several is approved", () => {
    const en = renderNotification("VERIFICATION_APPROVED", "en", {
      incomplete: "1",
    });
    const ar = renderNotification("VERIFICATION_APPROVED", "ar", {
      incomplete: "1",
    });
    expect(en).toEqual({
      title: "Verification partly approved",
      body: "One part of your verification was approved. Your account shows as verified once everything required is approved.",
    });
    expect(ar).toEqual({
      title: "تم قبول جزء من التوثيق",
      body: "وافقنا على جزء من طلب التوثيق. حسابك هيظهر بعلامة التوثيق أول ما كل المطلوب يتقبل.",
    });
    expect(en.body.toLowerCase()).not.toContain("document");
    expect(ar.body).not.toContain("المستند");
  });

  it("talks about the renewal when a verified producer's document is approved", () => {
    const tokens = { incomplete: "1", renewal: "1" };
    expect(renderNotification("VERIFICATION_APPROVED", "en", tokens)).toEqual({
      title: "Renewal document approved",
      body: "One of your renewal documents was approved. Your verification renews once everything required is approved.",
    });
    const ar = renderNotification("VERIFICATION_APPROVED", "ar", tokens);
    expect(ar).toEqual({
      title: "تم قبول مستند للتجديد",
      body: "وافقنا على مستند من مستندات التجديد. توثيق حسابك هيتجدد أول ما كل المطلوب يتقبل.",
    });
    // Never "shows as verified once…" to someone already verified.
    expect(
      renderNotification("VERIFICATION_APPROVED", "en", tokens).body,
    ).not.toContain("shows as verified");
    expect(ar.body).not.toContain("هيظهر بعلامة التوثيق");
    expect(`${ar.title} ${ar.body}`).not.toContain("/");
    // {renewal} alone (no {incomplete}) is the plain approval.
    expect(
      renderNotification("VERIFICATION_APPROVED", "en", { renewal: "1" }).title,
    ).toBe("Verification approved");
  });

  it("keeps {renewal} when narrowing stored params", () => {
    expect(toRenderTokens({ incomplete: "1", renewal: "1" })).toEqual({
      incomplete: "1",
      renewal: "1",
    });
  });

  it("counts the days to expiry, with a singular for the last day", () => {
    expect(
      renderNotification("PRODUCER_VERIFICATION_EXPIRING", "en", {
        days: "30",
      }),
    ).toEqual({
      title: "Verification expires soon",
      body: "Your business verification expires in 30 days. Renew it to keep publishing new projects.",
    });
    expect(
      renderNotification("PRODUCER_VERIFICATION_EXPIRING", "en", { days: "1" })
        .body,
    ).toBe(
      "Your business verification expires within a day. Renew it to keep publishing new projects.",
    );
    expect(
      renderNotification("PRODUCER_VERIFICATION_EXPIRING", "ar", { days: "7" }),
    ).toEqual({
      title: "توثيق حسابك قرّب يخلص",
      body: "توثيق حسابك هينتهي بعد 7 يوم. جدّده عشان تقدر تنشر مشاريع جديدة.",
    });
  });

  it("says live projects stay up when the approval expires", () => {
    expect(
      renderNotification("PRODUCER_VERIFICATION_EXPIRED", "en", {}),
    ).toEqual({
      title: "Verification expired",
      body: "Your business verification has expired. Live projects stay up; renew it to publish new ones.",
    });
    expect(
      renderNotification("PRODUCER_VERIFICATION_EXPIRED", "ar", {}),
    ).toEqual({
      title: "توثيق حسابك خلص",
      body: "توثيق حسابك انتهى. مشاريعك المنشورة هتفضل ظاهرة، بس لازم تجدّده عشان تنشر مشاريع جديدة.",
    });
  });
});

describe("moderation outcome templates", () => {
  it("names the hidden subject with a localized noun and its title", () => {
    const en = renderNotification("CONTENT_HIDDEN", "en", {
      subjectType: "PROJECT",
      subjectTitle: "Night Shift",
    });
    expect(en.body).toContain("project");
    expect(en.body).toContain("Night Shift");
    const ar = renderNotification("CONTENT_HIDDEN", "ar", {
      subjectType: "PROJECT",
      subjectTitle: "Night Shift",
    });
    expect(ar.body).toContain("مشروعك");
    expect(ar.body).toContain("Night Shift");
  });

  it("drops the quotes when the subject has no title", () => {
    const en = renderNotification("CONTENT_RESTORED", "en", {
      subjectType: "MESSAGE",
    });
    expect(en.body).toContain("message");
    expect(en.body).not.toContain("“");
    expect(en.body).not.toContain("  ");
  });

  it("includes the reason on PROJECT_REJECTED and MODERATION_WARNING", () => {
    expect(
      renderNotification("PROJECT_REJECTED", "en", {
        project: "Night Shift",
        reason: "Missing pay details",
      }).body,
    ).toContain("Missing pay details");
    expect(
      renderNotification("MODERATION_WARNING", "ar", { reason: "لغة مسيئة" })
        .body,
    ).toContain("لغة مسيئة");
  });

  it("REPORT_RESOLVED never names the subject", () => {
    const en = renderNotification("REPORT_RESOLVED", "en", {
      subjectTitle: "Secret Name",
    });
    expect(en.body).not.toContain("Secret Name");
  });
});

describe("reason redaction", () => {
  it("hides contact details inside a free-text reason", () => {
    const result = renderNotification("BOOKING_DECLINED", "en", {
      role: "Extra",
      talent: "Mario",
      reason: "call me on 01012345678 instead",
    });
    expect(result.body).not.toContain("01012345678");
    expect(result.body).toContain("[hidden]");
  });
});

describe("SAVED_SEARCH_MATCH (ON-SET 2, T-05)", () => {
  it("names the search and the count, in both locales", () => {
    const en = renderNotification("SAVED_SEARCH_MATCH", "en", {
      count: "3",
      search: "Actor · Cairo",
    });
    expect(en.title).toBe("New roles for “Actor · Cairo”");
    expect(en.body).toBe("3 new roles match your saved search.");

    const ar = renderNotification("SAVED_SEARCH_MATCH", "ar", {
      count: "3",
      search: "ممثل · القاهرة",
    });
    expect(ar.title).toContain("«ممثل · القاهرة»");
    expect(ar.body).toContain("3");
  });

  it("uses the singular variant for exactly one role", () => {
    const en = renderNotification("SAVED_SEARCH_MATCH", "en", {
      count: "1",
      search: "Voice",
    });
    expect(en.title).toBe("New role for “Voice”");
    expect(en.body).toBe("A new role matches your saved search.");
    const ar = renderNotification("SAVED_SEARCH_MATCH", "ar", {
      count: "1",
      search: "صوت",
    });
    expect(ar.title).toBe("دور جديد لبحث «صوت»");
  });

  it("re-renders from stored params (count and search are render tokens)", () => {
    const tokens = toRenderTokens({ count: "2", search: "Extra", junk: 1 });
    expect(tokens).toEqual({ count: "2", search: "Extra" });
  });
});

describe("CLIENT_PICKS_RECEIVED (ON-SET 2, R-18)", () => {
  it("names the role and the favourites count, in both locales", () => {
    const en = renderNotification("CLIENT_PICKS_RECEIVED", "en", {
      role: "Lead",
      count: "2",
    });
    expect(en.title).toBe("Your client sent picks");
    expect(en.body).toBe("Your client sent picks for Lead: 2 favourites.");
    const ar = renderNotification("CLIENT_PICKS_RECEIVED", "ar", {
      role: "البطولة",
      count: "2",
    });
    expect(ar.body).toContain("البطولة");
    expect(ar.body).toContain("2");
  });

  it("uses the singular for one favourite", () => {
    const en = renderNotification("CLIENT_PICKS_RECEIVED", "en", {
      role: "Lead",
      count: "1",
    });
    expect(en.body).toBe("Your client sent picks for Lead: 1 favourite.");
  });
});

describe("REFERRAL_SEAT_EARNED (talent referral program)", () => {
  it("says how many invites are left, with a singular for one", () => {
    expect(
      renderNotification("REFERRAL_SEAT_EARNED", "en", { seatsLeft: "3" }),
    ).toEqual({
      title: "You earned an invite",
      body: "A friend you invited got verified. You have 3 invites left.",
    });
    expect(
      renderNotification("REFERRAL_SEAT_EARNED", "en", { seatsLeft: "1" }).body,
    ).toBe("A friend you invited got verified. You have 1 invite left.");
  });

  it("has Egyptian Arabic copy with the count after a colon", () => {
    expect(
      renderNotification("REFERRAL_SEAT_EARNED", "ar", { seatsLeft: "4" }),
    ).toEqual({
      title: "عندك دعوة زيادة",
      body: "حد من اللي دعيتهم اتوثّق حسابه. الدعوات الباقية: 4",
    });
  });

  it("keeps {seatsLeft} when narrowing stored params", () => {
    expect(toRenderTokens({ seatsLeft: "2" })).toEqual({ seatsLeft: "2" });
  });
});

// Round 4 set 3: the producer's neutral notice (SET3-BACKEND-ANSWERS Part 4).
describe("TALENT_UNAVAILABLE template", () => {
  const tokens = { talent: "Sara Test", project: "Cairo Nights" };

  it("names the talent and the project, in both locales", () => {
    expect(renderNotification("TALENT_UNAVAILABLE", "en", tokens)).toEqual({
      title: "Availability update",
      body: "Sara Test is no longer available for Cairo Nights.",
    });
    expect(renderNotification("TALENT_UNAVAILABLE", "ar", tokens)).toEqual({
      title: "تحديث بخصوص مشروعك",
      body: "Sara Test مبقاش متاح لـCairo Nights.",
    });
  });

  it("never says blocked and never gives a reason", () => {
    for (const locale of ["en", "ar"] as const) {
      const { title, body } = renderNotification("TALENT_UNAVAILABLE", locale, {
        ...tokens,
        reason: "harassment",
      });
      expect(`${title} ${body}`).not.toMatch(/block|harassment|حظر|بلوك/i);
    }
  });
});
