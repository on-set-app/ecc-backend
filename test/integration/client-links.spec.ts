// =============================================================================
// ON-SET 2 (R-18/R-19) — client links and the public client page.
// -----------------------------------------------------------------------------
//   /v1/projects/:projectId/client-links   GET, POST   (producer, owner)
//   /v1/client-links/:id                   GET, PATCH  (producer, owner)
//   /p/:token                              GET         (public HTML)
//   /p/:token/pin                          POST        (public)
//   /p/:token/picks                        POST        (public, JSON or form)
//
//   1. create → open page → picks → producer notified → detail shows them.
//   2. PIN: page shows no talent; 5 wrong tries lock; right PIN sets the
//      HttpOnly cookie and opens the page.
//   3. Turned off / expired: the expired page names the company, no data.
//   4. Contact details, DOB and application ids never reach the HTML; a
//      hostile talent name renders inert.
//   5. Withdrawn and blocked entries drop out on the next request.
//   6. Another producer gets 404; talent gets 403; bad signature 404s.
//   7. Every /p response carries the security headers.
// =============================================================================
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const MEDIA_BASE = "https://example.test/media";
const XSS_NAME = "<img src=x onerror=alert(1)>";
const SECRET_EMAIL = "sara.private.inbox@example.com";
const SECRET_PHONE = "+201055512345";
const SECRET_SOCIAL = "https://instagram.com/sara_private_handle";
const SECRET_WEBSITE = "https://nile-private-site.example";
const SECRET_NOTE = "NOTE-8c1d: strongest read of the day";
const DOB = "1995-06-15";

describe("integration — client links (R-18/R-19)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await prisma.clientLinkPick.deleteMany();
    await prisma.clientLinkSubmission.deleteMany();
    await prisma.clientLinkEntry.deleteMany();
    await prisma.clientLink.deleteMany();
    await prisma.applicationNote.deleteMany();
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.tapeRequest.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.application.deleteMany();
    await prisma.mediaAsset.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const bearer = (token: string) => `Bearer ${token}`;
  const nextPhone = () => `+2010${String(10_000_000 + ++phoneSeq)}`;

  async function admin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "ADMIN" }))
      .accessToken;
  }

  interface Producer {
    token: string;
    userId: string;
    producerId: string;
    projectId: string;
    roleId: string;
  }

  async function producer(
    company: string,
    adminToken: string,
  ): Promise<Producer> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        email: `${company.replace(/\W/g, "").toLowerCase()}@studio.example`,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: company,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        website: SECRET_WEBSITE,
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", bearer(token))
      .send({
        title: "Crossroads",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        // Round 4 (G): submit requires an apply deadline.
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", bearer(token))
      .send({
        title: "Lead sister",
        headcount: 1,
        gender: "FEMALE",
        ageMin: 20,
        ageMax: 40,
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 50000,
        description: "A meaty lead role with several primary scenes.",
      })
      .expect(201);
    await http()
      .post(`/v1/projects/${project.body.id}/submit`)
      .set("Authorization", bearer(token))
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${project.body.id}/approve`)
      .set("Authorization", bearer(adminToken))
      .expect(200);
    return {
      token,
      userId: user.id,
      producerId: profile.id,
      projectId: project.body.id as string,
      roleId: role.body.id as string,
    };
  }

  interface Talent {
    token: string;
    talentId: string;
    applicationId: string;
  }

  async function applicant(name: string, roleId: string): Promise<Talent> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        email: `${phoneSeq}.${SECRET_EMAIL}`,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: name,
        dob: new Date(`${DOB}T00:00:00.000Z`),
        gender: "FEMALE",
        city: "Zamalek",
        governorate: "Cairo",
        heightCm: 168,
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        socialLinks: [{ platform: "INSTAGRAM", url: SECRET_SOCIAL }],
        guardianPhone: SECRET_PHONE,
        bio: `Reach me at ${SECRET_EMAIL} or ${SECRET_PHONE}`,
      },
    });
    const photo = await prisma.mediaAsset.create({
      data: {
        talentId: talent.id,
        kind: "IMAGE",
        url: `${MEDIA_BASE}/talent/${talent.id}/image/headshot.jpg`,
        isPrimary: true,
        mimeType: "image/jpeg",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    const res = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", bearer(token))
      .send({
        selectedMediaIds: [photo.id],
        note: `Cover note, call ${SECRET_PHONE}`,
      })
      .expect(201);
    return { token, talentId: talent.id, applicationId: res.body.id as string };
  }

  async function submittedTape(p: Producer, t: Talent): Promise<void> {
    await prisma.tapeRequest.create({
      data: {
        applicationId: t.applicationId,
        talentId: t.talentId,
        producerId: p.producerId,
        instructions: "Scene 12",
        status: "SUBMITTED",
        submittedAt: new Date(),
        videoKey: `talent/${t.talentId}/tape/take.mp4`,
        thumbKey: `talent/${t.talentId}/thumb/take.jpg`,
      },
    });
  }

  async function createLink(
    p: Producer,
    applicationIds: string[],
    extra: Record<string, unknown> = {},
  ) {
    const res = await http()
      .post(`/v1/projects/${p.projectId}/client-links`)
      .set("Authorization", bearer(p.token))
      .send({
        name: "Director cut",
        roleId: p.roleId,
        applicationIds,
        ...extra,
      })
      .expect(201);
    return res.body as {
      id: string;
      url: string;
      pin: string | null;
      status: string;
      entryCount: number;
    };
  }

  /** `/p/<token>` from the absolute URL the API returns. */
  const pathOf = (url: string) => new URL(url).pathname;

  function expectSecurityHeaders(res: request.Response): void {
    expect(res.headers["content-security-policy"]).toContain(
      "default-src 'none'",
    );
    expect(res.headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(res.headers["content-security-policy"]).toContain("base-uri 'none'");
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  }

  it("create → page → picks → producer notified → detail shows the picks", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const nour = await applicant("Nour Hassan", p.roleId);
    await submittedTape(p, sara);

    const link = await createLink(p, [nour.applicationId, sara.applicationId]);
    expect(link).toMatchObject({ status: "ACTIVE", pin: null, entryCount: 2 });
    expect(link.url).toMatch(
      /^http:\/\/localhost:\d+\/p\/[a-z0-9]+\.[A-Za-z0-9_-]{22}$/,
    );

    const listed = await http()
      .get(`/v1/projects/${p.projectId}/client-links`)
      .set("Authorization", bearer(p.token))
      .expect(200);
    expect(listed.body.items.map((l: { id: string }) => l.id)).toEqual([
      link.id,
    ]);
    expect(listed.body.items[0].roleTitle).toBe("Lead sister");

    const page = await http().get(pathOf(link.url)).expect(200);
    expectSecurityHeaders(page);
    expect(page.headers["content-type"]).toContain("text/html");
    const html = page.text;
    // Link order: Nour first.
    expect(html.indexOf("Nour Hassan")).toBeLessThan(
      html.indexOf("Sara Mansour"),
    );
    expect(html).toContain("Nile Pictures");
    expect(html).toContain("Crossroads");
    expect(html).toContain("Zamalek");
    expect(html).toContain("168 cm");
    expect(html).toMatch(
      /<video [^>]*src="https:\/\/[^"]*take\.mp4[^"]*X-Amz-Signature/,
    );
    expect(html).toMatch(
      /<img src="https:\/\/[^"]*headshot\.jpg[^"]*X-Amz-Signature/,
    );
    // CSP names the presigned media origin and the response's nonce.
    const csp = page.headers["content-security-policy"] as string;
    const imgOrigin = new URL(
      /<img src="([^"]+)"/.exec(html)![1].replace(/&amp;/g, "&"),
    ).origin;
    expect(csp).toContain(`img-src ${imgOrigin}`);
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1];
    expect(html).toContain(`<script nonce="${nonce}">`);

    const row = await prisma.clientLink.findUniqueOrThrow({
      where: { id: link.id },
    });
    expect(row.viewCount).toBe(1);
    expect(row.lastViewedAt).not.toBeNull();
    // A reload inside 30 s is the same view.
    await http().get(pathOf(link.url)).expect(200);
    expect(
      (await prisma.clientLink.findUniqueOrThrow({ where: { id: link.id } }))
        .viewCount,
    ).toBe(1);

    const entries = await prisma.clientLinkEntry.findMany({
      where: { linkId: link.id },
      orderBy: { position: "asc" },
    });
    const sent = await http()
      .post(`${pathOf(link.url)}/picks`)
      .set("Accept", "application/json")
      .send({
        reviewerName: "Hany",
        picks: [
          {
            entryId: entries[0].id,
            favourite: true,
            comment: "Loved the warmth",
          },
          { entryId: entries[1].id, favourite: false },
        ],
      })
      .expect(200);
    expectSecurityHeaders(sent);
    expect(sent.body.ok).toBe(true);

    const notes = await prisma.notification.findMany({
      where: { userId: p.userId, type: "CLIENT_PICKS_RECEIVED" },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      subjectType: "client_link",
      subjectId: link.id,
      actionRoute: `/client-links/${link.id}`,
      body: "Your client sent picks for Lead sister: 1 favourite.",
    });

    const detail = await http()
      .get(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(p.token))
      .expect(200);
    expect(
      detail.body.entries.map(
        (e: { applicationId: string }) => e.applicationId,
      ),
    ).toEqual([nour.applicationId, sara.applicationId]);
    expect(detail.body.entries[0]).toMatchObject({
      talentName: "Nour Hassan",
      visibleToClient: true,
    });
    expect(detail.body.latestSubmission).toMatchObject({
      reviewerName: "Hany",
      picks: [
        {
          applicationId: nour.applicationId,
          favourite: true,
          comment: "Loved the warmth",
        },
        { applicationId: sara.applicationId, favourite: false, comment: null },
      ],
    });
    expect(detail.body.latestSubmissionAt).not.toBeNull();

    // No-script form path: a plain post, then a redirect back with ?sent=1,
    // and the revisit is prefilled from the latest submission.
    const form = await http()
      .post(`${pathOf(link.url)}/picks?lang=en`)
      .type("form")
      .send({ reviewerName: "Hany", [`fav-${entries[1].id}`]: "1" })
      .expect(303);
    expect(form.headers.location).toBe(`${pathOf(link.url)}?lang=en&sent=1`);
    const revisit = await http().get(form.headers.location).expect(200);
    expect(revisit.text).toContain("Your picks were sent to Nile Pictures");
    expect(revisit.text).toContain(
      `name="fav-${entries[1].id}" value="1" checked`,
    );
    // The resend inside 10 minutes landed (prefilled above) but did not push
    // a second notification.
    expect(
      await prisma.notification.count({
        where: { userId: p.userId, type: "CLIENT_PICKS_RECEIVED" },
      }),
    ).toBe(1);
    expect(await prisma.clientLinkSubmission.count()).toBe(2);
    // Ten minutes later, the next one notifies again.
    await prisma.clientLink.update({
      where: { id: link.id },
      data: { picksNotifiedAt: new Date(Date.now() - 10 * 60_000 - 1000) },
    });
    await http()
      .post(`${pathOf(link.url)}/picks`)
      .send({ picks: [{ entryId: entries[0].id, favourite: true }] })
      .expect(200);
    expect(
      await prisma.notification.count({
        where: { userId: p.userId, type: "CLIENT_PICKS_RECEIVED" },
      }),
    ).toBe(2);
  });

  it("never puts contact details, DOB, ids or notes (unless included) in the HTML; hostile names are inert", async () => {
    const p = await producer("Nile Pictures", await admin());
    const evil = await applicant(XSS_NAME, p.roleId);
    await http()
      .post(`/v1/applications/${evil.applicationId}/notes`)
      .set("Authorization", bearer(p.token))
      .send({ body: SECRET_NOTE })
      .expect(201);

    const plain = await createLink(p, [evil.applicationId]);
    const html = (await http().get(pathOf(plain.url)).expect(200)).text;
    for (const secret of [
      SECRET_EMAIL,
      SECRET_PHONE,
      SECRET_PHONE.slice(1),
      SECRET_SOCIAL,
      "sara_private_handle",
      SECRET_WEBSITE,
      DOB,
      "Cover note",
      SECRET_NOTE,
      evil.applicationId,
    ]) {
      expect(html).not.toContain(secret);
    }
    expect(html).not.toContain(XSS_NAME);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const withNotes = await createLink(p, [evil.applicationId], {
      includeNotes: true,
    });
    const notesHtml = (await http().get(pathOf(withNotes.url)).expect(200))
      .text;
    expect(notesHtml).toContain(SECRET_NOTE);
    expect(notesHtml).not.toContain(SECRET_EMAIL);
  });

  it("PIN: no talent before the PIN, 5 wrong tries lock for an hour, the right PIN opens it", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId], {
      requirePin: true,
    });
    expect(link.pin).toMatch(/^\d{4}$/);
    const path = pathOf(link.url);
    const wrong = link.pin === "0000" ? "1111" : "0000";

    const gate = await http().get(path).expect(200);
    expectSecurityHeaders(gate);
    expect(gate.text).toContain("Enter the 4-digit PIN from Nile Pictures");
    expect(gate.text).toContain("Crossroads");
    expect(gate.text).toContain("Lead sister");
    expect(gate.text).not.toContain("Sara Mansour");
    expect(gate.text).not.toContain("headshot");

    for (let tries = 1; tries <= 4; tries += 1) {
      const res = await http()
        .post(`${path}/pin`)
        .type("form")
        .send({ pin: wrong })
        .expect(200);
      expect(res.text).toContain(
        tries === 4 ? "1 try left" : `${5 - tries} tries left`,
      );
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
    const locked = await http()
      .post(`${path}/pin`)
      .type("form")
      .send({ pin: wrong })
      .expect(200);
    expect(locked.text).toContain("Too many tries");
    // Locked: even the right PIN is refused, and the GET shows the lock.
    const stillLocked = await http()
      .post(`${path}/pin`)
      .type("form")
      .send({ pin: link.pin })
      .expect(200);
    expect(stillLocked.text).toContain("Too many tries");
    expect(stillLocked.headers["set-cookie"]).toBeUndefined();
    const row = await prisma.clientLink.findUniqueOrThrow({
      where: { id: link.id },
    });
    expect(row.pinLockedUntil!.getTime()).toBeGreaterThan(
      Date.now() + 59 * 60_000,
    );

    // An hour later.
    await prisma.clientLink.update({
      where: { id: link.id },
      data: { pinLockedUntil: new Date(Date.now() - 1000) },
    });
    const ok = await http()
      .post(`${path}/pin?lang=en`)
      .type("form")
      .send({ pin: link.pin })
      .expect(303);
    expect(ok.headers.location).toBe(`${path}?lang=en`);
    const cookie = (ok.headers["set-cookie"] as unknown as string[])[0];
    expect(cookie).toMatch(new RegExp(`^cl_${link.id}=`));
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/p/");
    expect(cookie).toMatch(/Max-Age=\d+/);
    const reset = await prisma.clientLink.findUniqueOrThrow({
      where: { id: link.id },
    });
    expect(reset).toMatchObject({ pinAttempts: 0, pinLockedUntil: null });

    const opened = await http()
      .get(path)
      .set("Cookie", cookie.split(";")[0])
      .expect(200);
    expect(opened.text).toContain("Sara Mansour");

    // Picks need the cookie too.
    const entry = await prisma.clientLinkEntry.findFirstOrThrow({
      where: { linkId: link.id },
    });
    await http()
      .post(`${path}/picks`)
      .send({ picks: [{ entryId: entry.id, favourite: true }] })
      .expect(403);
    await http()
      .post(`${path}/picks`)
      .set("Cookie", cookie.split(";")[0])
      .send({ picks: [{ entryId: entry.id, favourite: true }] })
      .expect(200);
  });

  it("turned off or expired: the expired page names the company and shows no data; on again with Undo / extend", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId]);
    const path = pathOf(link.url);
    const entry = await prisma.clientLinkEntry.findFirstOrThrow({
      where: { linkId: link.id },
    });

    const off = await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(p.token))
      .send({ disabled: true })
      .expect(200);
    expect(off.body.status).toBe("OFF");

    const gone = await http().get(path).expect(410);
    expectSecurityHeaders(gone);
    expect(gone.text).toContain("This link has expired");
    expect(gone.text).toContain("Ask Nile Pictures for a new one.");
    expect(gone.text).not.toContain("Sara Mansour");
    expect(gone.text).not.toContain("Crossroads");
    expect(gone.text).not.toContain("<img");
    await http()
      .post(`${path}/picks`)
      .send({ picks: [{ entryId: entry.id, favourite: true }] })
      .expect(410);
    expect(await prisma.clientLinkSubmission.count()).toBe(0);

    // Undo = turn back on: works at once.
    const on = await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(p.token))
      .send({ disabled: false })
      .expect(200);
    expect(on.body.status).toBe("ACTIVE");
    await http().get(path).expect(200);

    // Expired ten days ago: no data; extending counts from now and revives it.
    await prisma.clientLink.update({
      where: { id: link.id },
      data: { expiresAt: new Date(Date.now() - 10 * 86_400_000) },
    });
    const expired = await http().get(path).expect(410);
    expect(expired.text).not.toContain("Sara Mansour");
    const extended = await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(p.token))
      .send({ extendByDays: 7, disabled: false })
      .expect(200);
    expect(extended.body.status).toBe("ACTIVE");
    expect(new Date(extended.body.expiresAt).getTime()).toBeGreaterThan(
      Date.now() + 6 * 86_400_000,
    );
    await http().get(path).expect(200);
  });

  it("withdrawn and blocked entries drop out on the next request", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const nour = await applicant("Nour Hassan", p.roleId);
    const mona = await applicant("Mona Adel", p.roleId);
    const teen = await applicant("Lina Teen", p.roleId);
    const link = await createLink(p, [
      sara.applicationId,
      nour.applicationId,
      mona.applicationId,
      teen.applicationId,
    ]);
    const path = pathOf(link.url);

    let html = (await http().get(path).expect(200)).text;
    expect(html).toContain("Sara Mansour");
    expect(html).toContain("Nour Hassan");

    await prisma.application.update({
      where: { id: sara.applicationId },
      data: { status: "WITHDRAWN" },
    });
    await prisma.talentProfile.update({
      where: { id: nour.talentId },
      data: { blockedProducers: { push: p.producerId } },
    });
    // Flag unset, but the date of birth says 16: still a minor.
    await prisma.talentProfile.update({
      where: { id: teen.talentId },
      data: {
        isMinor: false,
        dob: new Date(Date.UTC(new Date().getUTCFullYear() - 16, 0, 1)),
      },
    });
    html = (await http().get(path).expect(200)).text;
    expect(html).not.toContain("Sara Mansour");
    expect(html).not.toContain("Nour Hassan");
    expect(html).not.toContain("Lina Teen");
    expect(html).toContain("Mona Adel");

    const listed = await http()
      .get(`/v1/projects/${p.projectId}/client-links`)
      .set("Authorization", bearer(p.token))
      .expect(200);
    expect(listed.body.items[0]).toMatchObject({
      entryCount: 4,
      visibleEntryCount: 1,
    });

    const detail = await http()
      .get(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(p.token))
      .expect(200);
    expect(
      detail.body.entries.map(
        (e: { visibleToClient: boolean }) => e.visibleToClient,
      ),
    ).toEqual([false, false, true, false]);

    // A pick for someone who dropped out is skipped, not stored.
    const entries = await prisma.clientLinkEntry.findMany({
      where: { linkId: link.id },
      orderBy: { position: "asc" },
    });
    await http()
      .post(`${path}/picks`)
      .send({
        picks: [
          { entryId: entries[0].id, favourite: true },
          { entryId: entries[2].id, favourite: true },
        ],
      })
      .expect(200);
    const stored = await prisma.clientLinkPick.findMany();
    expect(stored.map((s) => s.entryId)).toEqual([entries[2].id]);
  });

  it("is the owner's only: 404 for another producer, 403 for talent; validation and caps", async () => {
    const adminToken = await admin();
    const mine = await producer("Nile Pictures", adminToken);
    const theirs = await producer("Other Films", adminToken);
    const sara = await applicant("Sara Mansour", mine.roleId);
    const other = await applicant("Omar Said", theirs.roleId);
    const link = await createLink(mine, [sara.applicationId]);

    await http()
      .get(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(theirs.token))
      .expect(404);
    await http()
      .post(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(theirs.token))
      .send({
        name: "x",
        roleId: mine.roleId,
        applicationIds: [sara.applicationId],
      })
      .expect(404);
    await http()
      .get(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(theirs.token))
      .expect(404);
    await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(theirs.token))
      .send({ disabled: true })
      .expect(404);
    await http()
      .get(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(sara.token))
      .expect(403);

    // Someone else's applicant cannot be put on my link.
    const foreign = await http()
      .post(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(mine.token))
      .send({
        name: "x",
        roleId: mine.roleId,
        applicationIds: [other.applicationId],
      })
      .expect(400);
    expect(foreign.body.code).toBe("CLIENT_LINK_APPLICATIONS_INVALID");

    const tooMany = await http()
      .post(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(mine.token))
      .send({
        name: "x",
        roleId: mine.roleId,
        applicationIds: Array.from({ length: 31 }, (_, i) => `app${i}`),
      })
      .expect(409);
    expect(tooMany.body.code).toBe("CLIENT_LINK_ENTRY_LIMIT");

    await http()
      .post(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(mine.token))
      .send({
        name: "x",
        roleId: mine.roleId,
        applicationIds: [sara.applicationId],
        expiresInDays: 5,
      })
      .expect(400);

    // 20 active links per project; turning one off frees a slot.
    for (let i = 0; i < 19; i += 1)
      await createLink(mine, [sara.applicationId]);
    const capped = await http()
      .post(`/v1/projects/${mine.projectId}/client-links`)
      .set("Authorization", bearer(mine.token))
      .send({
        name: "x",
        roleId: mine.roleId,
        applicationIds: [sara.applicationId],
      })
      .expect(409);
    expect(capped.body.code).toBe("CLIENT_LINK_LIMIT");
    await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(mine.token))
      .send({ disabled: true })
      .expect(200);
    const replacement = await createLink(mine, [sara.applicationId]);
    const reactivate = await http()
      .patch(`/v1/client-links/${link.id}`)
      .set("Authorization", bearer(mine.token))
      .send({ disabled: false })
      .expect(409);
    expect(reactivate.body.code).toBe("CLIENT_LINK_LIMIT");
    expect(replacement.status).toBe("ACTIVE");
  });

  it("PIN race: 20 parallel wrong tries lock exactly once, and the right PIN is then refused", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId], {
      requirePin: true,
    });
    const path = pathOf(link.url);
    const wrong = link.pin === "0000" ? "1111" : "0000";
    // One listening server for the burst (supertest would otherwise open an
    // ephemeral listener per request, which drops sockets at this volume).
    const server = ctx.app.getHttpServer() as Server;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const post = (pin: string) =>
      request(base).post(`${path}/pin`).type("form").send({ pin });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => post(wrong)),
    );
    // Serialised on the row: tries 1-4 report tries left, the 5th locks, and
    // every other one sees the lock. Without the row lock more than four
    // would slip through as "tries left".
    const triesLeft = results.filter((r) => /(tries|try) left/.test(r.text));
    const locked = results.filter((r) => r.text.includes("Too many tries"));
    expect(triesLeft).toHaveLength(4);
    expect(locked).toHaveLength(16);
    const right = await post(link.pin as string).expect(200);
    expect(right.text).toContain("Too many tries");
    expect(right.headers["set-cookie"]).toBeUndefined();

    // Mixed burst on a fresh lock window: the right PIN either wins before
    // the fifth wrong one (and gets the cookie) or is refused; never both
    // "locked" in the database and a cookie for a try that came after it.
    await prisma.clientLink.update({
      where: { id: link.id },
      data: { pinLockedUntil: null, pinAttempts: 0 },
    });
    const burst = await Promise.all([
      ...Array.from({ length: 20 }, () => post(wrong)),
      post(link.pin as string),
    ]);
    const answer = burst[20];
    if (answer.status === 303) {
      expect(answer.headers["set-cookie"]).toBeDefined();
    } else {
      expect(answer.text).toContain("Too many tries");
    }
    const row = await prisma.clientLink.findUniqueOrThrow({
      where: { id: link.id },
    });
    expect(row.pinLockedUntil).not.toBeNull();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("caps /p bodies at 128 KiB and answers parser errors as the page does", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId]);
    const path = pathOf(link.url);

    const big = await http()
      .post(`${path}/picks`)
      .type("form")
      .send(`reviewerName=${"x".repeat(129 * 1024)}`)
      .expect(413);
    expectSecurityHeaders(big);
    expect(big.headers["content-type"]).toContain("text/html");
    expect(big.text).not.toContain("urn:onset:error");

    const bigJson = await http()
      .post(`${path}/picks`)
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ reviewerName: "x".repeat(129 * 1024), picks: [] }))
      .expect(413);
    expect(bigJson.body).toEqual({ code: "VALIDATION_FAILED" });

    const malformed = await http()
      .post(`${path}/picks`)
      .set("Content-Type", "application/json")
      .send("{not json")
      .expect(400);
    expectSecurityHeaders(malformed);
    expect(malformed.body).toEqual({ code: "VALIDATION_FAILED" });
    expect(await prisma.clientLinkSubmission.count()).toBe(0);
  });

  it("takes at most 50 submissions per link, then says so", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId]);
    const path = pathOf(link.url);
    const entry = await prisma.clientLinkEntry.findFirstOrThrow({
      where: { linkId: link.id },
    });
    // 50 older submissions (outside the hourly window).
    const old = new Date(Date.now() - 2 * 3_600_000);
    for (let i = 0; i < 50; i += 1) {
      await prisma.clientLinkSubmission.create({
        data: {
          linkId: link.id,
          createdAt: old,
          picks: { create: [{ entryId: entry.id, favourite: false }] },
        },
      });
    }
    const full = await http()
      .post(`${path}/picks`)
      .send({ picks: [{ entryId: entry.id, favourite: true }] })
      .expect(409);
    expect(full.body).toEqual({ code: "CLIENT_LINK_PICKS_FULL" });
    const formFull = await http()
      .post(`${path}/picks`)
      .type("form")
      .send({ [`fav-${entry.id}`]: "1" })
      .expect(409);
    expect(formFull.text).toContain("This link can&#39;t take more picks");
    const page = await http().get(path).expect(200);
    expect(page.text).toContain("This link can&#39;t take more picks.");
    expect(page.text).not.toContain('id="send"');
    expect(await prisma.clientLinkSubmission.count()).toBe(50);
    expect(
      await prisma.notification.count({
        where: { type: "CLIENT_PICKS_RECEIVED" },
      }),
    ).toBe(0);
  });

  it("a bad or tampered token is a generic 404 page with the headers, and names nobody", async () => {
    const p = await producer("Nile Pictures", await admin());
    const sara = await applicant("Sara Mansour", p.roleId);
    const link = await createLink(p, [sara.applicationId]);
    const [id, sig] = pathOf(link.url).slice(3).split(".");
    const tampered = `/p/${id}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;

    // Same 16 bytes, another spelling (the spare low bits of the last char).
    const b64 =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = b64.indexOf(sig[21]);
    const nonCanonical = `/p/${id}.${sig.slice(0, 21)}${b64[last ^ 1]}`;
    for (const path of [
      nonCanonical,
      tampered,
      `/p/${id}`,
      "/p/not-a-link",
      `/p/${"a".repeat(25)}.${sig}`,
    ]) {
      const res = await http().get(path).expect(404);
      expectSecurityHeaders(res);
      expect(res.text).toContain("This link doesn&#39;t work");
      expect(res.text).not.toContain("Nile Pictures");
      expect(res.text).not.toContain("Sara Mansour");
    }
    await http()
      .post(`${tampered}/picks`)
      .send({ picks: [{ entryId: "x", favourite: true }] })
      .expect(404);
    const row = await prisma.clientLink.findUniqueOrThrow({
      where: { id: link.id },
    });
    expect(row.viewCount).toBe(0);

    // Arabic, right to left, from Accept-Language.
    const ar = await http()
      .get(pathOf(link.url))
      .set("Accept-Language", "ar-EG,ar;q=0.9")
      .expect(200);
    expect(ar.text).toContain('<html lang="ar" dir="rtl">');
  });
});
