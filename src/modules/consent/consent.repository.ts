import { Injectable } from "@nestjs/common";
import type { UserConsent } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

/** Keyset position: the last row of the previous page. */
export interface ConsentListKey {
  readonly acceptedAt: Date;
  readonly id: string;
}

@Injectable()
export class ConsentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The user's rows, newest first, `limit + 1` of them so the caller can
   * tell whether another page follows. Keyset on (acceptedAt, id) to match
   * the order (index UserConsent_userId_acceptedAt_id_idx).
   */
  listForUser(
    userId: string,
    limit: number,
    after?: ConsentListKey,
  ): Promise<UserConsent[]> {
    return this.prisma.userConsent.findMany({
      where: {
        userId,
        ...(after
          ? {
              OR: [
                { acceptedAt: { lt: after.acceptedAt } },
                { acceptedAt: after.acceptedAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ acceptedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
  }
}
