import { MetricsCache } from "./metrics-cache";
import { MetricsCacheListener } from "./metrics-cache.listener";

const subject = { subjectType: "project", subjectId: "p1" };

async function warm(cache: MetricsCache): Promise<jest.Mock> {
  const compute = jest.fn().mockResolvedValue("counts");
  await cache.getOrCompute("queues", compute);
  await cache.getOrCompute("activity:30", compute);
  return compute;
}

async function recomputes(cache: MetricsCache, compute: jest.Mock) {
  compute.mockClear();
  await cache.getOrCompute("queues", compute);
  await cache.getOrCompute("activity:30", compute);
  return compute.mock.calls.length;
}

describe("MetricsCacheListener", () => {
  it.each([
    "admin.project_approve",
    "admin.verification_reject",
    "report.dismiss",
    "admin.booking_attention_resolve",
    "report.reviewing",
  ])("clears queues and activity on %s", async (action) => {
    const cache = new MetricsCache();
    const compute = await warm(cache);

    new MetricsCacheListener(cache).onAuditLogged({ action, ...subject });

    expect(await recomputes(cache, compute)).toBe(2);
  });

  it.each([
    "admin.login",
    "admin.user_viewed",
    "admin.verification_document_read",
  ])("keeps the cache on %s (not a queue change)", async (action) => {
    const cache = new MetricsCache();
    const compute = await warm(cache);

    new MetricsCacheListener(cache).onAuditLogged({ action, ...subject });

    expect(await recomputes(cache, compute)).toBe(0);
  });
});
