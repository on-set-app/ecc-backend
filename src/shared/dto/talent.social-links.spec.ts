import {
  SOCIAL_LINKS_MAX,
  SOCIAL_PLATFORM_HOSTS,
  SocialLinksInput,
  SocialPlatformValues,
} from "@shared";

// =============================================================================
// Social links (talent; producers reuse the rules). Round 4 set 3 adds
// LINKEDIN, host linkedin.com — additive, so every stored row still parses.
// =============================================================================

describe("SocialLinksInput", () => {
  it("offers LINKEDIN before the catch-all WEBSITE", () => {
    expect(SocialPlatformValues).toEqual([
      "INSTAGRAM",
      "TIKTOK",
      "YOUTUBE",
      "FACEBOOK",
      "X",
      "IMDB",
      "LINKEDIN",
      "WEBSITE",
    ]);
    expect(SOCIAL_LINKS_MAX).toBe(SocialPlatformValues.length);
    expect(SOCIAL_PLATFORM_HOSTS.LINKEDIN).toEqual(["linkedin.com"]);
  });

  it.each([
    "https://linkedin.com/in/salma",
    "https://www.linkedin.com/in/salma",
    "https://eg.linkedin.com/in/salma",
  ])("accepts a LinkedIn profile at %s", (url) => {
    expect(SocialLinksInput.safeParse([{ platform: "LINKEDIN", url }])).toEqual(
      { success: true, data: [{ platform: "LINKEDIN", url }] },
    );
  });

  it.each([
    "https://linkedin.evil.com/in/salma",
    "https://notlinkedin.com/in/salma",
    "http://linkedin.com/in/salma",
  ])("refuses %s for LINKEDIN", (url) => {
    expect(
      SocialLinksInput.safeParse([{ platform: "LINKEDIN", url }]).success,
    ).toBe(false);
  });

  it("refuses a second LINKEDIN link", () => {
    const result = SocialLinksInput.safeParse([
      { platform: "LINKEDIN", url: "https://linkedin.com/in/a" },
      { platform: "LINKEDIN", url: "https://linkedin.com/in/b" },
    ]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual([1, "platform"]);
  });

  it("still takes every older platform, WEBSITE on any https host", () => {
    expect(
      SocialLinksInput.safeParse([
        { platform: "INSTAGRAM", url: "https://instagram.com/salma" },
        { platform: "WEBSITE", url: "https://salma.example" },
      ]).success,
    ).toBe(true);
  });
});
