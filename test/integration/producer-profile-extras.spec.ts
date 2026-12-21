// =============================================================================
// UX phase B3b — producer profile fields, end to end:
//   - POST / PATCH /v1/producers/me take country (ISO alpha-2, EG when never
//     sent) and portfolioLinks (up to five https links), and the website is
//     https only (http upgraded); a bad value is 400 VALIDATION_FAILED at its
//     path and writes nothing;
//   - an older build's whole-profile save sends the stored website back: it
//     is kept as it is even when it predates the https rule; a stored
//     website is served only as an http(s) link (otherwise null);
//   - outside Egypt governorate and city are free text (cleaned, at most 80,
//     contact details redacted), in Egypt the governorate is from the list;
//     a move to Egypt needs one; an older build's save of a profile abroad
//     sends the stored place back and it is kept;
//   - a portfolio link, or a new website, that gives out a phone number
//     (WhatsApp, Viber, a Telegram number link, a number in the link) is
//     400 at its path; a stored website sent back unchanged is kept;
//   - what each audience sees: the owner (GET /v1/producers/me) gets the
//     account phone read-only, talents and the public (GET /v1/producers/:id,
//     GET /v1/public/producers/:id) get country and links and never the
//     phone, contact person or job title; admins get country and links on
//     the user detail's producer block;
//   - auth: no token 401, a talent 403.
// =============================================================================
import request from "supertest";

import { AdminUserDetail, ProducerOwnView, ProducerPublicView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { resetProducerAccountTypes } from "../helpers/producer-account-types";
import { clearPeople } from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PHONE_PREFIX = "+2010955";

const BODY = {
  companyName: "Nile Ads",
  accountGroup: "AGENCY",
  city: "Cairo",
  governorate: "Cairo",
  contactName: "Casting lead",
  jobTitle: "Managing director",
};

describe("integration — producer profile extras (UX phase B3b)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetProducerAccountTypes(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    await resetProducerAccountTypes(prisma);
  });

  const http = () => request(ctx.app.getHttpServer());

  async function signIn(role: "PRODUCER" | "ADMIN" | "TALENT") {
    seq += 1;
    const phone = `${PHONE_PREFIX}${String(seq).padStart(5, "0")}`;
    const user = await prisma.user.create({
      data: { phone, role, roleConfirmedAt: new Date(), locale: "ar" },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, phone, auth: `Bearer ${pair.accessToken}` };
  }

  async function createProducer(body: Record<string, unknown> = BODY) {
    const producer = await signIn("PRODUCER");
    const res = await http()
      .post("/v1/producers/me")
      .set("Authorization", producer.auth)
      .send(body);
    return { ...producer, res };
  }

  const patchMe = (auth: string, body: Record<string, unknown>) =>
    http().patch("/v1/producers/me").set("Authorization", auth).send(body);
  const getMe = (auth: string) =>
    http().get("/v1/producers/me").set("Authorization", auth).expect(200);

  const issuePaths = (res: request.Response): string[] =>
    (res.body.params.issues as { path: (string | number)[] }[]).map((i) =>
      i.path.join("."),
    );

  describe("write", () => {
    it("defaults the country to EG and the links to []", async () => {
      const { res } = await createProducer();
      expect(res.status).toBe(201);
      expect(ProducerOwnView.parse(res.body)).toMatchObject({
        country: "EG",
        portfolioLinks: [],
        website: null,
      });
    });

    it("stores country, website and links on create, normalised", async () => {
      const { res } = await createProducer({
        ...BODY,
        country: "sa",
        website: "http://nileads.example/",
        portfolioLinks: [
          "https://vimeo.com/nileads/reel",
          " http://behance.net/nileads ",
          "https://vimeo.com/nileads/reel",
        ],
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        country: "SA",
        website: "https://nileads.example/",
        portfolioLinks: [
          "https://vimeo.com/nileads/reel",
          "https://behance.net/nileads",
        ],
      });
    });

    it("updates what a PATCH sends, keeps the rest, and clears with null", async () => {
      const { auth } = await createProducer({
        ...BODY,
        country: "AE",
        website: "https://nileads.example",
        portfolioLinks: ["https://vimeo.com/a"],
      });

      await patchMe(auth, { about: "We cast ads." }).expect(200);
      expect((await getMe(auth)).body).toMatchObject({
        country: "AE",
        website: "https://nileads.example",
        portfolioLinks: ["https://vimeo.com/a"],
      });

      const replaced = await patchMe(auth, {
        country: "eg",
        portfolioLinks: ["https://vimeo.com/b", "https://vimeo.com/c"],
      }).expect(200);
      expect(replaced.body).toMatchObject({
        country: "EG",
        portfolioLinks: ["https://vimeo.com/b", "https://vimeo.com/c"],
      });

      const cleared = await patchMe(auth, {
        website: null,
        portfolioLinks: null,
      }).expect(200);
      expect(cleared.body).toMatchObject({ website: null, portfolioLinks: [] });
    });

    it.each([
      ["website", "javascript:alert(1)", "website"],
      ["website", "ftp://nileads.example", "website"],
      ["website", `https://example.com/${"a".repeat(300)}`, "website"],
      ["country", "EGY", "country"],
      ["country", "XX", "country"],
      ["country", null, "country"],
      [
        "portfolioLinks",
        Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`),
        "portfolioLinks",
      ],
      [
        "portfolioLinks",
        ["https://example.com/ok", "mailto:a@example.com"],
        "portfolioLinks.1",
      ],
    ])(
      "refuses %s = %j with 400 and writes nothing",
      async (key, value, path) => {
        const { auth } = await createProducer();
        const before = (await getMe(auth)).body;
        const res = await patchMe(auth, { [key]: value }).expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
        expect(issuePaths(res)).toEqual([path]);
        const after = (await getMe(auth)).body;
        expect(after).toMatchObject({
          country: before.country,
          website: before.website,
          portfolioLinks: before.portfolioLinks,
        });
      },
    );

    it.each([
      ["an http link", "http://nileads.example/old", true],
      [
        "a link over the limit",
        `https://nileads.example/${"a".repeat(320)}`,
        true,
      ],
      ["another scheme", "ftp://files.nileads.example", false],
      ["a script link", "javascript:alert(1)", false],
    ])(
      "takes an older build's whole-profile save with %s stored as the website",
      async (_label, stored, served) => {
        const {
          auth,
          userId,
          res: created,
        } = await createProducer({
          ...BODY,
          country: "AE",
          portfolioLinks: ["https://vimeo.com/a"],
        });
        // A website the old any-URL rule took, before the https rule.
        await prisma.producerProfile.update({
          where: { userId },
          data: { website: stored },
        });
        // Served only as an http(s) link; anything else reads as null.
        const shown = served ? stored : null;
        const own = (await getMe(auth)).body;
        expect(own.website).toBe(shown);
        const pub = await http()
          .get(`/v1/public/producers/${created.body.id}`)
          .expect(200);
        expect(pub.body.website).toBe(shown);

        // The edit screen's body: every field it knows, read back as it is
        // (the website only when it is not empty).
        const res = await patchMe(auth, {
          companyName: own.companyName,
          governorate: own.governorate,
          city: own.city,
          ...(own.website ? { website: own.website } : {}),
          foundedYear: null,
          accountGroup: own.accountGroup,
          contactName: own.contactName,
          jobTitle: own.jobTitle,
          about: "Edited on an older build.",
          socialLinks: own.socialLinks,
        }).expect(200);
        expect(ProducerOwnView.parse(res.body)).toMatchObject({
          website: shown,
          country: "AE",
          portfolioLinks: ["https://vimeo.com/a"],
          about: "Edited on an older build.",
        });
        // Kept as stored either way.
        expect(
          (
            await prisma.producerProfile.findUniqueOrThrow({
              where: { userId },
            })
          ).website,
        ).toBe(stored);

        // A new value is held to the https rule.
        await patchMe(auth, { website: "http://nileads.example/new" }).expect(
          200,
        );
        expect((await getMe(auth)).body.website).toBe(
          "https://nileads.example/new",
        );
      },
    );

    it("never takes the phone from the producer endpoints", async () => {
      const { auth, phone } = await createProducer();
      await patchMe(auth, { phone: "+201099999998" }).expect(200);
      expect((await getMe(auth)).body.phone).toBe(phone);
    });
  });

  describe("place outside Egypt", () => {
    const ABROAD = {
      ...BODY,
      country: "AE",
      governorate: " Dubai\u202E ",
      city: "Al Barsha, call 01012345678",
    };

    const row = (userId: string) =>
      prisma.producerProfile.findUniqueOrThrow({
        where: { userId },
        select: { country: true, governorate: true, city: true },
      });

    it("refuses a governorate off the list in Egypt, on create and update", async () => {
      const failed = await createProducer({ ...BODY, governorate: "Dubai" });
      expect(failed.res.status).toBe(400);
      expect(failed.res.body.code).toBe("VALIDATION_FAILED");
      expect(issuePaths(failed.res)).toEqual(["governorate"]);
      expect(
        await prisma.producerProfile.count({
          where: { userId: failed.userId },
        }),
      ).toBe(0);

      const { auth, userId } = await createProducer();
      const res = await patchMe(auth, { governorate: "Dubai" }).expect(400);
      expect(issuePaths(res)).toEqual(["governorate"]);
      expect((await row(userId)).governorate).toBe("Cairo");
    });

    it("takes free text abroad, cleaned and redacted, and every view carries it as stored", async () => {
      const { res, userId, auth } = await createProducer(ABROAD);
      expect(res.status).toBe(201);
      const stored = {
        country: "AE",
        governorate: "Dubai",
        city: "Al Barsha, call [hidden]",
      };
      expect(await row(userId)).toEqual(stored);
      expect((await getMe(auth)).body).toMatchObject(stored);

      const publicView = await http()
        .get(`/v1/producers/${res.body.id}`)
        .expect(200);
      expect(publicView.body.governorate).toBe("Dubai");
      const profile = await http()
        .get(`/v1/public/producers/${res.body.id}`)
        .expect(200);
      expect(profile.body).toMatchObject({
        governorate: "Dubai",
        city: "Al Barsha, call [hidden]",
      });
    });

    it.each([
      ["governorate", "x".repeat(81)],
      ["governorate", "\u200B\u2066\u2069"],
      ["city", "y".repeat(81)],
    ])("refuses %s = %j abroad and writes nothing", async (field, value) => {
      const { auth, userId } = await createProducer(ABROAD);
      const before = await row(userId);
      const res = await patchMe(auth, { [field]: value }).expect(400);
      expect(issuePaths(res)).toEqual([field]);
      expect(await row(userId)).toEqual(before);
    });

    it("moves to Egypt only with a governorate from the list", async () => {
      const { auth, userId } = await createProducer(ABROAD);
      const refused = await patchMe(auth, { country: "EG" }).expect(400);
      expect(issuePaths(refused)).toEqual(["governorate"]);
      const offList = await patchMe(auth, {
        country: "EG",
        governorate: "Dubai",
      }).expect(400);
      expect(issuePaths(offList)).toEqual(["governorate"]);
      expect((await row(userId)).country).toBe("AE");

      await patchMe(auth, {
        country: "EG",
        governorate: "Giza",
        city: "Dokki",
      }).expect(200);
      expect(await row(userId)).toEqual({
        country: "EG",
        governorate: "Giza",
        city: "Dokki",
      });
    });

    it("moves abroad keeping the Egyptian place, then takes free text", async () => {
      const { auth, userId } = await createProducer();
      await patchMe(auth, { country: "SA" }).expect(200);
      expect(await row(userId)).toEqual({
        country: "SA",
        governorate: "Cairo",
        city: "Cairo",
      });
      await patchMe(auth, { governorate: "Riyadh Province" }).expect(200);
      expect((await row(userId)).governorate).toBe("Riyadh Province");
    });

    it("takes an older build's whole-profile save of a profile abroad", async () => {
      const { auth, userId } = await createProducer(ABROAD);
      // A value the rules would refuse today still goes back unchanged.
      const long = "Emirate of Dubai, ".repeat(5).trim();
      await prisma.producerProfile.update({
        where: { userId },
        data: { governorate: long },
      });
      const own = (await getMe(auth)).body;
      // The edit screen's body: no country, the place as read.
      const res = await patchMe(auth, {
        companyName: own.companyName,
        governorate: own.governorate,
        city: own.city,
        foundedYear: null,
        accountGroup: own.accountGroup,
        contactName: own.contactName,
        jobTitle: own.jobTitle,
        about: "Edited on an older build.",
        socialLinks: own.socialLinks,
      }).expect(200);
      expect(res.body).toMatchObject({
        country: "AE",
        governorate: long,
        city: "Al Barsha, call [hidden]",
        about: "Edited on an older build.",
      });
      expect(await row(userId)).toEqual({
        country: "AE",
        governorate: long,
        city: "Al Barsha, call [hidden]",
      });
    });
  });

  describe("links that give out a phone number", () => {
    it.each([
      ["a WhatsApp chat link", "https://wa.me/201012345678"],
      ["a WhatsApp subdomain", "https://api.whatsapp.com/send?phone=2010"],
      ["a Telegram number link", "https://t.me/+201012345678"],
      ["a Viber link", "https://invite.viber.com/?g2=AQBxyz"],
      ["a number in the path", "https://nileads.example/call/01012345678"],
      ["a number in the query", "https://nileads.example/?tel=%2B447911123456"],
    ])("refuses %s as a portfolio link", async (_, link) => {
      const created = await createProducer({
        ...BODY,
        portfolioLinks: [link],
      });
      expect(created.res.status).toBe(400);
      expect(issuePaths(created.res)).toEqual(["portfolioLinks.0"]);

      const { auth } = await createProducer();
      const res = await patchMe(auth, {
        portfolioLinks: ["https://vimeo.com/1012345678", link],
      }).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(issuePaths(res)).toEqual(["portfolioLinks.1"]);
      expect(res.body.detail).toMatch(/phone number/);
      expect((await getMe(auth)).body.portfolioLinks).toEqual([]);
    });

    it("takes ordinary portfolio links, numeric video ids included", async () => {
      const links = [
        "https://vimeo.com/1012345678",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.tiktok.com/@nileads/video/7312345678901234567",
      ];
      const { res } = await createProducer({ ...BODY, portfolioLinks: links });
      expect(res.status).toBe(201);
      expect(res.body.portfolioLinks).toEqual(links);
    });

    it("refuses a new website that gives out a number, and keeps a stored one sent back", async () => {
      const created = await createProducer({
        ...BODY,
        website: "https://wa.me/201012345678",
      });
      expect(created.res.status).toBe(400);
      expect(issuePaths(created.res)).toEqual(["website"]);

      const { auth, userId } = await createProducer();
      const res = await patchMe(auth, {
        website: "https://nileads.example/?tel=01012345678",
      }).expect(400);
      expect(issuePaths(res)).toEqual(["website"]);

      // Stored before this rule: an older build sends it back unchanged.
      await prisma.producerProfile.update({
        where: { userId },
        data: { website: "https://wa.me/201012345678" },
      });
      await patchMe(auth, {
        website: "https://wa.me/201012345678",
        about: "Saved again.",
      }).expect(200);
      expect(
        (await prisma.producerProfile.findUniqueOrThrow({ where: { userId } }))
          .website,
      ).toBe("https://wa.me/201012345678");
    });
  });

  describe("read", () => {
    async function filledProducer() {
      const created = await createProducer({
        ...BODY,
        country: "JO",
        website: "https://nileads.example",
        portfolioLinks: ["https://vimeo.com/nileads"],
      });
      expect(created.res.status).toBe(201);
      return { ...created, producerId: created.res.body.id as string };
    }

    it("gives the owner the account phone, and follows PUT /v1/me/phone", async () => {
      const { auth, phone } = await filledProducer();
      expect((await getMe(auth)).body).toMatchObject({
        phone,
        country: "JO",
        portfolioLinks: ["https://vimeo.com/nileads"],
        contactName: "Casting lead",
      });
      const put = await http()
        .put("/v1/me/phone")
        .set("Authorization", auth)
        .send({ phone: "01012345678" })
        .expect(200);
      expect((await getMe(auth)).body.phone).toBe(put.body.phone);
    });

    it("answers null for an account without a phone", async () => {
      const { auth, userId } = await filledProducer();
      await prisma.user.update({
        where: { id: userId },
        data: { phone: null },
      });
      expect((await getMe(auth)).body.phone).toBeNull();
    });

    it.each([
      ["the public", null],
      ["a talent", "TALENT"],
      ["another producer", "PRODUCER"],
    ] as const)(
      "gives %s country and links, never the phone or the contact person",
      async (_, role) => {
        const { producerId, phone } = await filledProducer();
        const viewer = role ? (await signIn(role)).auth : null;
        for (const path of [
          `/v1/producers/${producerId}`,
          `/v1/public/producers/${producerId}`,
        ]) {
          const req = http().get(path);
          if (viewer) req.set("Authorization", viewer);
          const res = await req.expect(200);
          expect(ProducerPublicView.parse(res.body)).toMatchObject({
            country: "JO",
            portfolioLinks: ["https://vimeo.com/nileads"],
            website: "https://nileads.example",
          });
          for (const key of ["phone", "contactName", "jobTitle"]) {
            expect(res.body).not.toHaveProperty(key);
          }
          expect(JSON.stringify(res.body)).not.toContain(phone.slice(-8));
        }
      },
    );

    it("gives admins country and links on the producer block", async () => {
      const { userId } = await filledProducer();
      const admin = await signIn("ADMIN");
      const res = await http()
        .get(`/v1/admin/users/${userId}`)
        .set("Authorization", admin.auth)
        .expect(200);
      const detail = AdminUserDetail.parse(res.body);
      expect(detail.producerProfile).toMatchObject({
        country: "JO",
        portfolioLinks: ["https://vimeo.com/nileads"],
        contactName: "Casting lead",
      });
    });
  });

  describe("auth", () => {
    it("answers 401 without a token and 403 for a talent", async () => {
      await http().get("/v1/producers/me").expect(401);
      await http()
        .patch("/v1/producers/me")
        .send({ country: "EG" })
        .expect(401);
      const talent = await signIn("TALENT");
      await http()
        .patch("/v1/producers/me")
        .set("Authorization", talent.auth)
        .send({ country: "EG" })
        .expect(403);
      await http()
        .get("/v1/producers/me")
        .set("Authorization", talent.auth)
        .expect(403);
    });
  });
});
