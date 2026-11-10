import { Injectable } from "@nestjs/common";
import { Prisma, type ApplicationNote } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

/** Outcome of a capped insert: the new row, or LIMIT when the cap is hit. */
export type CreateNoteResult =
  | { readonly kind: "created"; readonly note: ApplicationNote }
  | { readonly kind: "limit" };

// =============================================================================
// ApplicationNoteRepository — R-16, the producer's private notes.
// -----------------------------------------------------------------------------
// Every read and write is scoped by BOTH the application and the author. The
// service has already proven the author owns the application's project; the
// author predicate is the second lock, so a note can only ever be read back
// by the person who wrote it.
// =============================================================================
@Injectable()
export class ApplicationNoteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The author's notes on one application, newest first. */
  listForAuthor(
    applicationId: string,
    authorUserId: string,
  ): Promise<ApplicationNote[]> {
    return this.prisma.applicationNote.findMany({
      where: { applicationId, authorUserId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  /**
   * Insert unless the author already keeps `max` notes on the application.
   *
   * The application row is locked first so two concurrent posts cannot both
   * read 99 and both insert: the second waits, then counts 100.
   */
  createCapped(
    applicationId: string,
    authorUserId: string,
    body: string,
    max: number,
  ): Promise<CreateNoteResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Application" WHERE "id" = ${applicationId} FOR UPDATE`,
      );
      const count = await tx.applicationNote.count({
        where: { applicationId, authorUserId },
      });
      if (count >= max) return { kind: "limit" } as const;
      const note = await tx.applicationNote.create({
        data: { applicationId, authorUserId, body },
      });
      return { kind: "created", note } as const;
    });
  }

  /** Delete one of the author's notes on this application. False if none. */
  async deleteForAuthor(
    noteId: string,
    applicationId: string,
    authorUserId: string,
  ): Promise<boolean> {
    const deleted = await this.prisma.applicationNote.deleteMany({
      where: { id: noteId, applicationId, authorUserId },
    });
    return deleted.count > 0;
  }

  /**
   * The author's note count per application, for the producer's applicant
   * list and detail (`ApplicationView.noteCount`). One grouped query for a
   * whole page; applications without notes are absent from the map.
   */
  async countByApplication(
    applicationIds: readonly string[],
    authorUserId: string,
  ): Promise<ReadonlyMap<string, number>> {
    if (applicationIds.length === 0) return new Map();
    const rows = await this.prisma.applicationNote.groupBy({
      by: ["applicationId"],
      where: { applicationId: { in: [...applicationIds] }, authorUserId },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.applicationId, r._count._all]));
  }
}
