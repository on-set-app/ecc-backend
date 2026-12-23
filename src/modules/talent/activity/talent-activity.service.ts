import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../../../infra/prisma/prisma.service";

// =============================================================================
// TalentProfile.lastActiveAt — "active today" on producer views and the
// default talent order (search, discovery). Until this, nothing wrote it after
// the profile was created, so it was the sign-up date.
//
// Active = any request a signed-in talent makes (TalentActivityInterceptor).
// The app only calls the API while it is open, so this is "used the app".
//
// At most one write per talent per ACTIVITY_WINDOW_MS:
//   * per instance, an in-memory map skips the write inside the window;
//   * across instances, the UPDATE only matches a row older than the window,
//     so a second instance's attempt changes nothing.
// The write is not awaited: the request never waits for it, and a failure is
// logged and dropped (the next window tries again).
// =============================================================================

/** One write per talent per 15 minutes; the coarsest view is "today". */
export const ACTIVITY_WINDOW_MS = 15 * 60_000;

/** Bound on the in-memory map; the oldest entries go first. */
export const ACTIVITY_MAP_MAX = 50_000;

@Injectable()
export class TalentActivityService {
  private readonly log = new Logger(TalentActivityService.name);
  // userId → when this instance last tried to write, in ms. Insertion order
  // is kept oldest first (an entry is re-inserted on each write).
  private readonly lastWrite = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Marks the talent active now, unless this instance already did within the
   * window. Returns the write's promise when it started one (for tests), or
   * null when it skipped. Never throws and never rejects.
   */
  touch(userId: string, now: Date = new Date()): Promise<void> | null {
    const at = now.getTime();
    const last = this.lastWrite.get(userId);
    if (last !== undefined && at - last < ACTIVITY_WINDOW_MS) return null;

    this.lastWrite.delete(userId);
    this.lastWrite.set(userId, at);
    this.trim();

    return this.prisma.talentProfile
      .updateMany({
        where: {
          userId,
          deletedAt: null,
          lastActiveAt: { lt: new Date(at - ACTIVITY_WINDOW_MS) },
        },
        data: { lastActiveAt: now },
      })
      .then(
        () => undefined,
        (err: unknown) => {
          // Forget the attempt so the next request tries again.
          if (this.lastWrite.get(userId) === at) this.lastWrite.delete(userId);
          this.log.warn(
            `lastActiveAt not updated: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      );
  }

  private trim(): void {
    while (this.lastWrite.size > ACTIVITY_MAP_MAX) {
      const oldest = this.lastWrite.keys().next().value;
      if (oldest === undefined) return;
      this.lastWrite.delete(oldest);
    }
  }
}
