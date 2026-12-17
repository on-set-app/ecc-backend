import request from "supertest";

import { RedisService } from "../../src/infra/redis/redis.service";
import { TalentBlockFixtures } from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 3 follow-up — GET /v1/admin/reports?source=DIRECT|BLOCK.
// -----------------------------------------------------------------------------
// One DIRECT report (POST /v1/reports) and one BLOCK report (a block with
// alsoReport), each through its real endpoint; the queue then narrows by
// source, alone and with the other filters, and refuses an unknown value.
// =============================================================================

const PHONE_PREFIX = "+2010778641";

interface QueueItem {
  id: string;
  source: string;
  status: string;
  priority: string;
}

describe("integration — admin report queue source filter (round 4 set 3)", () => {
  let ctx: TestApp;
  let redis: RedisService;
  let seed: TalentBlockFixtures;

  const server = () => ctx.app.getHttpServer();

  beforeAll(async () => {
    ctx = await createTestApp();
    redis = ctx.app.get(RedisService);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await seed.cleanup();
  });

  async function fileBoth() {
    const reporter = await seed.talent();
    const blocker = await seed.talent("Omar Test");
    const producer = await seed.producer();
    const direct = await request(server())
      .post("/v1/reports")
      .set("Authorization", `Bearer ${reporter.token}`)
      .send({
        subjectType: "PRODUCER_PROFILE",
        subjectId: producer.profileId,
        reason: "SPAM",
      });
    expect(direct.status).toBe(201);
    const block = await seed
      .block(blocker, {
        producerId: producer.profileId,
        reason: "HARASSMENT",
        alsoReport: true,
      })
      .expect(200);
    return {
      directId: direct.body.id as string,
      blockId: block.body.reportId as string,
    };
  }

  async function queue(query: string): Promise<QueueItem[]> {
    const res = await request(server())
      .get(`/v1/admin/reports${query}`)
      .set("Authorization", `Bearer ${await seed.adminToken()}`)
      .expect(200);
    return res.body.items as QueueItem[];
  }

  const ids = (items: QueueItem[]) => items.map((i) => i.id);

  it("shows only the reports a block filed with ?source=BLOCK", async () => {
    const { directId, blockId } = await fileBoth();
    const items = await queue("?source=BLOCK&limit=50");
    expect(ids(items)).toContain(blockId);
    expect(ids(items)).not.toContain(directId);
    expect(items.every((i) => i.source === "BLOCK")).toBe(true);
  });

  it("shows only direct reports with ?source=DIRECT", async () => {
    const { directId, blockId } = await fileBoth();
    const items = await queue("?source=DIRECT&limit=50");
    expect(ids(items)).toContain(directId);
    expect(ids(items)).not.toContain(blockId);
    expect(items.every((i) => i.source === "DIRECT")).toBe(true);
  });

  it("shows both without it, as before", async () => {
    const { directId, blockId } = await fileBoth();
    const items = await queue("?limit=50");
    expect(ids(items)).toEqual(expect.arrayContaining([directId, blockId]));
  });

  it("combines with status and priority", async () => {
    const { blockId } = await fileBoth();
    // The HARASSMENT block report is OPEN and HIGH; the direct one NORMAL.
    const high = await queue(
      "?source=BLOCK&status=OPEN&priority=HIGH&limit=50",
    );
    expect(ids(high)).toContain(blockId);
    const normal = await queue("?source=BLOCK&priority=NORMAL&limit=50");
    expect(ids(normal)).not.toContain(blockId);
    const reviewing = await queue("?source=BLOCK&status=REVIEWING&limit=50");
    expect(ids(reviewing)).not.toContain(blockId);
  });

  it("pages within the filter", async () => {
    const { blockId } = await fileBoth();
    const second = await seed.talent("Mona Test");
    const other = await seed.producer("Other Studio");
    const another = await seed
      .block(second, { producerId: other.profileId, alsoReport: true })
      .expect(200);
    const mine = [blockId, another.body.reportId as string];

    const seen: string[] = [];
    let cursor: string | null = null;
    const admin = await seed.adminToken();
    do {
      const res = await request(server())
        .get("/v1/admin/reports")
        .query({ source: "BLOCK", limit: 1, ...(cursor ? { cursor } : {}) })
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
      const items = res.body.items as QueueItem[];
      expect(items.length).toBeLessThanOrEqual(1);
      expect(items.every((i) => i.source === "BLOCK")).toBe(true);
      seen.push(...ids(items));
      cursor = res.body.nextCursor as string | null;
    } while (cursor);
    expect(seen).toEqual(expect.arrayContaining(mine));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("answers 400 VALIDATION_FAILED for an unknown source", async () => {
    const res = await request(server())
      .get("/v1/admin/reports?source=EMAIL")
      .set("Authorization", `Bearer ${await seed.adminToken()}`)
      .expect(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect(res.body.params.issues[0].path).toEqual(["source"]);
  });
  // Round 4 set 3: the admin report link (a talent block's reportId) opens
  // one report directly.
  describe("GET /v1/admin/reports/:id", () => {
    it("returns one report in the queue's row shape", async () => {
      const { directId, blockId } = await fileBoth();
      const admin = await seed.adminToken();
      const [fromQueue] = (await queue("?source=BLOCK&limit=50")).filter(
        (i) => i.id === blockId,
      );

      const res = await request(server())
        .get(`/v1/admin/reports/${blockId}`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
      expect(res.body).toEqual(fromQueue);
      expect(res.body).toMatchObject({
        id: blockId,
        source: "BLOCK",
        blockReason: "HARASSMENT",
      });

      const direct = await request(server())
        .get(`/v1/admin/reports/${directId}`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
      expect(direct.body).toMatchObject({ id: directId, source: "DIRECT" });
    });

    it("is a 404 for an unknown report", async () => {
      await request(server())
        .get("/v1/admin/reports/no-such-report")
        .set("Authorization", `Bearer ${await seed.adminToken()}`)
        .expect(404);
    });

    it("is for admins only", async () => {
      const { blockId } = await fileBoth();
      const talent = await seed.talent("Nour Test");
      await request(server())
        .get(`/v1/admin/reports/${blockId}`)
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(403);
    });
  });
});
