import { Injectable } from "@nestjs/common";
import { Prisma, type ApplicationNote } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

/** UX phase B6: a note with the company name its author writes under. */
export type ApplicationNoteWithAuthor = ApplicationNote & {
  author: { producerProfile: { companyName: string } | null };
};

const WITH_AUTHOR = {
  author: { select: { producerProfile: { select: { companyName: true } } } },
} as const;

/** Outcome of a capped insert: the new row, or LIMIT when the cap is hit. */
export type CreateNoteResult =
  | { readonly kind: "created"; readonly note: ApplicationNoteWithAuthor }
  | { readonly kind: "limit" };

// =============================================================================
// ApplicationNoteRepository — R-16, the producer's notes on an applicant.
// -----------------------------------------------------------------------------
// Every read and write is scoped by the application. The service has already
// proven the caller may open the application's project (its owner or, since
// UX phase B6, a team member): the notes are the project team's, shared with
// nobody else. The cap stays per author.
// UX phase B6: every read is also scoped by its reader (`visibleTo`). A note
// written before teams existed (teamVisible false) is its author's alone;
// those authors are the projects' owners, the only note writers back then.
// =============================================================================
@Injectable()
export class ApplicationNoteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The notes on one application `readerUserId` may see, newest first. */
  listForApplication(
    applicationId: string,
    readerUserId: string,
  ): Promise<ApplicationNoteWithAuthor[]> {
    return this.prisma.applicationNote.findMany({
      where: { applicationId, ...visibleTo(readerUserId) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: WITH_AUTHOR,
    });
  }

  /** One note on this application `readerUserId` may see, or null. */
  findOne(
    noteId: string,
    applicationId: string,
    readerUserId: string,
  ): Promise<ApplicationNote | null> {
    return this.prisma.applicationNote.findFirst({
      where: { id: noteId, applicationId, ...visibleTo(readerUserId) },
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
        include: WITH_AUTHOR,
      });
      return { kind: "created", note } as const;
    });
  }

  /** Delete one note on this application. False if it is already gone. */
  async delete(noteId: string, applicationId: string): Promise<boolean> {
    const deleted = await this.prisma.applicationNote.deleteMany({
      where: { id: noteId, applicationId },
    });
    return deleted.count > 0;
  }

  /**
   * The count of notes `readerUserId` may see per application, for the
   * producer's applicant list and detail (`ApplicationView.noteCount`). One
   * grouped query for a whole page; applications without notes are absent
   * from the map.
   */
  async countByApplication(
    applicationIds: readonly string[],
    readerUserId: string,
  ): Promise<ReadonlyMap<string, number>> {
    if (applicationIds.length === 0) return new Map();
    const rows = await this.prisma.applicationNote.groupBy({
      by: ["applicationId"],
      where: {
        applicationId: { in: [...applicationIds] },
        ...visibleTo(readerUserId),
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.applicationId, r._count._all]));
  }
}

/** UX phase B6: the team's notes, and the reader's own private ones. */
function visibleTo(readerUserId: string): Prisma.ApplicationNoteWhereInput {
  return { OR: [{ teamVisible: true }, { authorUserId: readerUserId }] };
}
