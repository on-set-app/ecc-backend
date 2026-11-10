import {
  esc,
  renderExpiredPage,
  renderMessagePage,
  renderPinPage,
  renderSharePage,
  type PageContext,
  type PublicEntry,
  type SharePageModel,
} from "./client-link.page";
import { resolvePageLang } from "./client-link.page-copy";

// =============================================================================
// The client page renderer (R-19). Primary concern: every value is inert.
// =============================================================================

const XSS = "<img src=x onerror=alert(1)>";
const NONCE = "bm9uY2Utbm9uY2Utbm9uY2U=";

const ctx = (lang: "en" | "ar" = "en"): PageContext => ({
  lang,
  nonce: NONCE,
  basePath: "/p/clxlinkid000000000000000001.AAAAAAAAAAAAAAAAAAAAAA",
});

function entry(overrides: Partial<PublicEntry> = {}): PublicEntry {
  return {
    entryId: "clxentry0000000000000001",
    name: "Sara Mansour",
    age: 29,
    location: "Cairo",
    heightCm: 168,
    photoUrls: ["https://media.example/p1.jpg?X-Amz-Signature=abc&x=1"],
    tapes: [{ videoUrl: "https://media.example/t1.mp4", posterUrl: null }],
    notes: [],
    favourite: false,
    comment: "",
    ...overrides,
  };
}

function model(overrides: Partial<SharePageModel> = {}): SharePageModel {
  return {
    company: "Nile Pictures",
    project: "Crossroads",
    role: "Lead",
    expiresAt: new Date("2026-11-17T10:00:00.000Z"),
    includeTapes: true,
    entries: [entry()],
    reviewerName: "",
    sent: false,
    acceptsPicks: true,
    ...overrides,
  };
}

/** `on…=` attributes on real tags, ignoring the (escaped) quoted values. */
function handlerAttributes(html: string): string[] {
  const unquoted = html.replace(/"[^"]*"/g, '""');
  return unquoted.match(/<[^>]*\son\w+\s*=/gi) ?? [];
}

/** Every `<script` in the page must be our one nonce'd tag. */
function scriptTags(html: string): string[] {
  return html.match(/<script[^>]*>/gi) ?? [];
}

describe("esc", () => {
  it("escapes the HTML-significant characters", () => {
    expect(esc(`<a href="x" onclick='y'>&\``)).toBe(
      "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;",
    );
    expect(esc(null)).toBe("");
    expect(esc(42)).toBe("42");
  });
});

describe("renderSharePage — XSS", () => {
  it("renders a hostile talent name, comment, note, company and titles inert", () => {
    const html = renderSharePage(
      ctx(),
      model({
        company: XSS,
        project: `</title><script>alert(2)</script>`,
        role: `"><svg onload=alert(3)>`,
        reviewerName: `"><script>alert(4)</script>`,
        entries: [
          entry({
            name: XSS,
            location: XSS,
            notes: [`<script>alert(5)</script>`],
            comment: `</textarea><script>alert(6)</script>`,
            favourite: true,
          }),
        ],
      }),
    );
    expect(html).not.toContain(XSS);
    // No tag anywhere carries an event handler once quoted (escaped)
    // attribute values are set aside, and no hostile tag exists at all.
    expect(handlerAttributes(html)).toEqual([]);
    expect(html).not.toMatch(/<svg[^>]*onload/i);
    expect(html).not.toMatch(/<img src=x/i);
    expect(html).not.toContain("</textarea><script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    const scripts = scriptTags(html);
    expect(scripts).toEqual([`<script nonce="${NONCE}">`]);
  });

  it("escapes media URLs and drops non-http(s) ones", () => {
    const html = renderSharePage(
      ctx(),
      model({
        entries: [
          entry({
            photoUrls: [
              "javascript:alert(1)",
              'https://media.example/a.jpg?"onerror=alert(1)',
            ],
            tapes: [{ videoUrl: "data:text/html,x", posterUrl: null }],
          }),
        ],
      }),
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain("a.jpg?&quot;onerror=alert(1)");
  });
});

describe("renderSharePage — content", () => {
  it("shows name, age in years, city, height, photos, tapes and the picks form", () => {
    const html = renderSharePage(ctx(), model());
    expect(html).toContain("Sara Mansour");
    expect(html).toContain("29 years");
    expect(html).toContain("Cairo");
    expect(html).toContain("168 cm");
    expect(html).toContain(
      'src="https://media.example/p1.jpg?X-Amz-Signature=abc&amp;x=1"',
    );
    expect(html).toContain('<video controls playsinline preload="none"');
    expect(html).toContain('name="fav-clxentry0000000000000001"');
    expect(html).toContain('name="comment-clxentry0000000000000001"');
    expect(html).toContain(
      'action="/p/clxlinkid000000000000000001.AAAAAAAAAAAAAAAAAAAAAA/picks?lang=en"',
    );
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain(`<style nonce="${NONCE}">`);
  });

  it("leaves age and height out when absent, and says when there is no tape", () => {
    const html = renderSharePage(
      ctx(),
      model({ entries: [entry({ age: null, heightCm: null, tapes: [] })] }),
    );
    expect(html).not.toContain("years");
    expect(html).not.toContain(" cm");
    expect(html).toContain("No tape yet.");
  });

  it("prefills a previous submission and shows the sent banner", () => {
    const html = renderSharePage(
      ctx(),
      model({
        sent: true,
        reviewerName: "Hany",
        entries: [entry({ favourite: true, comment: "Great read" })],
      }),
    );
    expect(html).toContain('value="1" checked');
    expect(html).toContain(">Great read</textarea>");
    expect(html).toContain('value="Hany"');
    expect(html).toContain("Your picks were sent to Nile Pictures");
  });

  it("renders Arabic right to left with Arabic digits", () => {
    const html = renderSharePage(ctx("ar"), model());
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain("٢٩ سنة");
    expect(html).toContain("أرسل اختياراتي");
  });

  it("drops the send bar and says so once the link is full", () => {
    const html = renderSharePage(ctx(), model({ acceptsPicks: false }));
    expect(html).toContain("This link can&#39;t take more picks.");
    expect(html).not.toContain('id="send"');
    expect(html).not.toContain('name="reviewerName"');
  });

  it("says nobody is on the list when every entry dropped out", () => {
    const html = renderSharePage(ctx(), model({ entries: [] }));
    expect(html).toContain("Nobody is on this shortlist right now.");
    expect(html).not.toContain('id="picks"');
  });
});

describe("state pages carry no talent data", () => {
  it("PIN page: company, project, role and the PIN field only", () => {
    const html = renderPinPage(ctx(), {
      company: "Nile Pictures",
      project: "Crossroads",
      role: "Lead",
      expiresAt: new Date("2026-11-17T10:00:00.000Z"),
      state: { kind: "wrong", triesLeft: 3 },
    });
    expect(html).toContain("Enter the 4-digit PIN from Nile Pictures");
    expect(html).toContain("Crossroads");
    expect(html).toContain("Lead");
    expect(html).toContain("3 tries left");
    expect(html).toContain('name="pin"');
    expect(html).not.toContain('id="picks"');
  });

  it("locked PIN page has no form", () => {
    const html = renderPinPage(ctx(), {
      company: "Nile Pictures",
      project: "Crossroads",
      role: "Lead",
      expiresAt: new Date("2026-11-17T10:00:00.000Z"),
      state: { kind: "locked", until: new Date("2026-11-10T13:00:00.000Z") },
    });
    expect(html).toContain("Too many tries");
    expect(html).not.toContain('name="pin"');
  });

  it("expired page names the company, escaped", () => {
    const html = renderExpiredPage(ctx(), XSS);
    expect(html).toContain("This link has expired");
    expect(html).toContain(
      "Ask &lt;img src=x onerror=alert(1)&gt; for a new one.",
    );
    expect(html).not.toContain(XSS);
  });

  it("not-found page names nobody", () => {
    const html = renderMessagePage(ctx(), "notFound");
    expect(html).toContain("This link doesn't work".replace("'", "&#39;"));
  });
});

describe("resolvePageLang", () => {
  it("prefers ?lang=, then the best Accept-Language, then English", () => {
    expect(resolvePageLang("ar", "en-US")).toBe("ar");
    expect(resolvePageLang("fr", "ar-EG,ar;q=0.9,en;q=0.8")).toBe("ar");
    expect(resolvePageLang(undefined, "en;q=0.5, ar;q=0.9")).toBe("ar");
    expect(resolvePageLang(undefined, "fr-FR, de")).toBe("en");
    expect(resolvePageLang(["ar"], undefined)).toBe("en");
    expect(resolvePageLang(undefined, undefined)).toBe("en");
  });
});
