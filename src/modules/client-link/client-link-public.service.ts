import { Injectable, Logger } from "@nestjs/common";

import {
  ClientPicksInput,
  NotificationSubjectTypes,
  NotificationTypes,
  clientLinkActionRoute,
} from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import { ValidationError } from "../../common/errors/app-error";
import { R2Service } from "../../infra/media/r2.service";
import { NotificationSender } from "../notification/notification.sender";

import {
  CLIENT_LINK_MAX_SUBMISSIONS,
  CLIENT_LINK_MEDIA_TTL_SECONDS,
  CLIENT_LINK_NOTES_PER_ENTRY,
  CLIENT_LINK_PHOTOS_PER_ENTRY,
  CLIENT_LINK_PIN_DIGITS,
  CLIENT_LINK_PIN_LOCK_MS,
  CLIENT_LINK_PIN_MAX_ATTEMPTS,
  CLIENT_LINK_PICKS_NOTIFY_GAP_MS,
  CLIENT_LINK_SUBMISSION_WINDOW_MS,
  CLIENT_LINK_SUBMISSIONS_PER_HOUR,
  CLIENT_LINK_TAPES_PER_ENTRY,
  CLIENT_LINK_VIEW_DEDUP_MS,
} from "./client-link.constants";
import {
  isEntryVisible,
  isLinkOpen,
  isSafeMediaUrl,
  isTalentMediaKey,
  mediaKeyFromPublicUrl,
  originsOf,
  publicAge,
  publicLocation,
  publicTalentName,
} from "./client-link.eligibility";
import {
  ClientLinkPicksFullError,
  ClientLinkPicksLimitError,
} from "./client-link.errors";
import { pinCookieName } from "./client-link.http";
import type {
  LinkHeader,
  PinPageModel,
  PublicEntry,
  PublicTape,
  SharePageModel,
} from "./client-link.page";
import {
  ClientLinkRepository,
  type ClientLinkPageRow,
} from "./client-link.repository";
import { pinMatches, ClientLinkSigner } from "./client-link.signer";

export type GateOutcome =
  | { readonly kind: "notFound" }
  | { readonly kind: "expired"; readonly company: string };

export type PageOutcome =
  | GateOutcome
  | { readonly kind: "pin"; readonly model: PinPageModel }
  | {
      readonly kind: "share";
      readonly model: SharePageModel;
      readonly mediaOrigins: readonly string[];
    };

export interface PinCookie {
  readonly name: string;
  readonly value: string;
  readonly maxAgeMs: number;
}

export type PinOutcome =
  | GateOutcome
  | { readonly kind: "open"; readonly cookie: PinCookie | null }
  | { readonly kind: "retry"; readonly model: PinPageModel };

export type PicksOutcome =
  | GateOutcome
  | { readonly kind: "needsPin" }
  | { readonly kind: "sent"; readonly submittedAt: Date };

/** Reads a request's PIN cookie for a link id. */
export type CookieReader = (linkId: string) => string | undefined;

type EntryRow = ClientLinkPageRow["entries"][number];
type LatestSubmission = Awaited<
  ReturnType<ClientLinkRepository["latestSubmission"]>
>;

const PIN_RE = new RegExp(`^\\d{${CLIENT_LINK_PIN_DIGITS}}$`);

/**
 * The plain-form picks body (no script): `fav-<entryId>` checkboxes and
 * `comment-<entryId>` fields, one per person the page showed, plus
 * `reviewerName`. Turned into the JSON shape so both paths share one schema.
 */
export function formToPicks(
  body: Record<string, unknown>,
  entryIds: readonly string[],
): unknown {
  const text = (v: unknown): string | undefined =>
    typeof v === "string" ? v : undefined;
  return {
    reviewerName: text(body.reviewerName),
    picks: entryIds.map((entryId) => ({
      entryId,
      favourite: text(body[`fav-${entryId}`]) !== undefined,
      comment: text(body[`comment-${entryId}`]),
    })),
  };
}

function groupBy<T>(
  rows: readonly T[],
  key: (row: T) => string,
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

// =============================================================================
// ClientLinkPublicService — the unauthenticated client page (R-19).
// -----------------------------------------------------------------------------
// Order of every request, never skipped:
//   1. signature (constant time, before any DB read) → else NOT FOUND
//   2. link on, unexpired, project and producer standing → else EXPIRED
//      (names the company, carries no talent data)
//   3. PIN, when set, proven by the HttpOnly cookie → else the PIN page
//   4. per entry, re-checked now: application live, talent account standing,
//      no block, not hidden, not a minor → else silently left out
// Media leave only as presigned GETs that expire in 30 minutes.
// =============================================================================
@Injectable()
export class ClientLinkPublicService {
  private readonly logger = new Logger(ClientLinkPublicService.name);

  constructor(
    private readonly links: ClientLinkRepository,
    private readonly signer: ClientLinkSigner,
    private readonly r2: R2Service,
    private readonly notifications: NotificationSender,
  ) {}

  async page(
    token: string,
    readCookie: CookieReader,
    sent: boolean,
  ): Promise<PageOutcome> {
    const now = new Date();
    const gate = await this.open(token, now);
    if ("kind" in gate) return gate;
    const { link } = gate;
    if (!this.pinProven(link, readCookie)) {
      const locked = link.pinLockedUntil && link.pinLockedUntil > now;
      return {
        kind: "pin",
        model: {
          ...this.header(link),
          state: locked
            ? { kind: "locked", until: link.pinLockedUntil as Date }
            : { kind: "ask" },
        },
      };
    }
    const [latest, submissions] = await Promise.all([
      this.links.latestSubmission(link.id),
      this.links.countSubmissions(link.id),
    ]);
    const entries = await this.publicEntries(link, latest);
    await this.links.recordView(link.id, now, CLIENT_LINK_VIEW_DEDUP_MS);
    const media = entries.flatMap((e) => [
      ...e.photoUrls,
      ...e.tapes.flatMap((t) => [
        t.videoUrl,
        ...(t.posterUrl ? [t.posterUrl] : []),
      ]),
    ]);
    return {
      kind: "share",
      model: {
        ...this.header(link),
        includeTapes: link.includeTapes,
        entries,
        reviewerName: latest?.reviewerName ?? "",
        sent,
        acceptsPicks: submissions < CLIENT_LINK_MAX_SUBMISSIONS,
      },
      mediaOrigins: originsOf(media),
    };
  }

  async submitPin(token: string, typed: unknown): Promise<PinOutcome> {
    const now = new Date();
    const gate = await this.open(token, now);
    if ("kind" in gate) return gate;
    const { link } = gate;
    if (!link.pin) return { kind: "open", cookie: null };
    const header = this.header(link);
    const pin = typeof typed === "string" ? typed.trim() : "";
    // A malformed entry (wrong length, letters) is a typo, not a guess: it is
    // not counted, because no PIN of that shape exists to be found.
    if (!PIN_RE.test(pin)) {
      const locked = link.pinLockedUntil && link.pinLockedUntil > now;
      return {
        kind: "retry",
        model: {
          ...header,
          state: locked
            ? { kind: "locked", until: link.pinLockedUntil as Date }
            : {
                kind: "wrong",
                triesLeft: CLIENT_LINK_PIN_MAX_ATTEMPTS - link.pinAttempts,
              },
        },
      };
    }
    // Lock check, comparison and count happen together on the locked row.
    const decision = await this.links.decidePin(
      link.id,
      now,
      {
        maxAttempts: CLIENT_LINK_PIN_MAX_ATTEMPTS,
        lockMs: CLIENT_LINK_PIN_LOCK_MS,
      },
      (stored) => pinMatches(stored, pin),
    );
    switch (decision.kind) {
      case "noPin":
        return { kind: "open", cookie: null };
      case "ok":
        return {
          kind: "open",
          cookie: {
            name: pinCookieName(link.id),
            value: this.signer.pinCookie(link.id, decision.pin),
            maxAgeMs: Math.max(0, link.expiresAt.getTime() - now.getTime()),
          },
        };
      case "locked":
        return {
          kind: "retry",
          model: {
            ...header,
            state: { kind: "locked", until: decision.until },
          },
        };
      case "wrong":
        return {
          kind: "retry",
          model: {
            ...header,
            state: {
              kind: "wrong",
              triesLeft: CLIENT_LINK_PIN_MAX_ATTEMPTS - decision.attempts,
            },
          },
        };
    }
  }

  async submitPicks(
    token: string,
    readCookie: CookieReader,
    body: unknown,
    isJson: boolean,
  ): Promise<PicksOutcome> {
    const now = new Date();
    const gate = await this.open(token, now);
    if ("kind" in gate) return gate;
    const { link } = gate;
    if (!this.pinProven(link, readCookie)) return { kind: "needsPin" };

    const producerId = link.project.producerId;
    const visible = link.entries.filter((e) =>
      isEntryVisible(e.application, producerId),
    );
    const raw =
      isJson || typeof body !== "object" || body === null
        ? body
        : formToPicks(
            body as Record<string, unknown>,
            visible.map((e) => e.id),
          );
    const parsed = ClientPicksInput.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError(
        "Picks are not valid",
        parsed.error.issues[0]?.message,
      );
    }
    const known = new Set(link.entries.map((e) => e.id));
    const ids = parsed.data.picks.map((p) => p.entryId);
    if (new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      throw new ValidationError(
        "Picks are not valid",
        "Unknown or repeated person",
      );
    }
    // Someone who dropped out since the page loaded is skipped, not an error.
    const visibleIds = new Set(visible.map((e) => e.id));
    const picks = parsed.data.picks
      .filter((p) => visibleIds.has(p.entryId))
      .map((p) => ({
        entryId: p.entryId,
        favourite: p.favourite,
        comment: p.comment ?? null,
      }));
    if (picks.length === 0) {
      throw new ValidationError("Picks are not valid", "Nobody left to pick");
    }

    const result = await this.links.createSubmissionCapped(
      link.id,
      parsed.data.reviewerName ?? null,
      picks,
      now,
      {
        perWindow: CLIENT_LINK_SUBMISSIONS_PER_HOUR,
        windowMs: CLIENT_LINK_SUBMISSION_WINDOW_MS,
        total: CLIENT_LINK_MAX_SUBMISSIONS,
        notifyGapMs: CLIENT_LINK_PICKS_NOTIFY_GAP_MS,
      },
    );
    if (result.kind === "full") {
      throw new ClientLinkPicksFullError(
        "Link is full",
        "This link cannot take more picks.",
      );
    }
    if (result.kind === "limit") {
      throw new ClientLinkPicksLimitError(
        "Too many submissions",
        "This link already took the most picks it accepts in an hour.",
      );
    }
    const favourites = picks.filter((p) => p.favourite).length;
    this.logger.log(
      `Client picks on link ${link.id}: ${picks.length} people, ${favourites} favourites`,
    );
    // Inside the notify window the picks land silently: the producer reads
    // the latest on the link. NotificationSender never throws.
    if (!result.value.notify) {
      return { kind: "sent", submittedAt: result.value.createdAt };
    }
    await this.notifications.send({
      type: NotificationTypes.ClientPicksReceived,
      recipientUserId: link.ownerUserId,
      tokens: { role: link.role.title, count: String(favourites) },
      subjectType: NotificationSubjectTypes.ClientLink,
      subjectId: link.id,
      actionRoute: clientLinkActionRoute(link.id),
    });
    return { kind: "sent", submittedAt: result.value.createdAt };
  }

  // --- internals -------------------------------------------------------------

  private async open(
    token: string,
    now: Date,
  ): Promise<GateOutcome | { readonly link: ClientLinkPageRow }> {
    const linkId = this.signer.verify(token);
    if (!linkId) return { kind: "notFound" };
    const link = await this.links.findForPage(linkId);
    if (!link) return { kind: "notFound" };
    if (!isLinkOpen(link, now)) {
      return { kind: "expired", company: link.project.producer.companyName };
    }
    return { link };
  }

  private pinProven(
    link: ClientLinkPageRow,
    readCookie: CookieReader,
  ): boolean {
    if (!link.pin) return true;
    return this.signer.verifyPinCookie(link.id, link.pin, readCookie(link.id));
  }

  private header(link: ClientLinkPageRow): LinkHeader {
    return {
      company: link.project.producer.companyName,
      project: link.project.title,
      role: link.role.title,
      expiresAt: link.expiresAt,
    };
  }

  private async publicEntries(
    link: ClientLinkPageRow,
    latest: LatestSubmission,
  ): Promise<PublicEntry[]> {
    const visible = link.entries.filter((e) =>
      isEntryVisible(e.application, link.project.producerId),
    );
    const applicationIds = visible.map((e) => e.application.id);
    const [photos, tapes, notes] = await Promise.all([
      link.includePhotos
        ? this.photosFor(visible)
        : new Map<string, string[]>(),
      link.includeTapes
        ? this.tapesFor(visible)
        : new Map<string, PublicTape[]>(),
      link.includeNotes
        ? this.notesFor(applicationIds, link.ownerUserId)
        : new Map<string, string[]>(),
    ]);
    const prior = new Map((latest?.picks ?? []).map((p) => [p.entryId, p]));
    return visible.map((entry) => {
      const { talent } = entry.application;
      const pick = prior.get(entry.id);
      return {
        entryId: entry.id,
        name: publicTalentName(talent),
        age: publicAge(talent),
        location: publicLocation(talent),
        heightCm: talent.heightCm,
        photoUrls: photos.get(entry.application.id) ?? [],
        tapes: tapes.get(entry.application.id) ?? [],
        notes: notes.get(entry.application.id) ?? [],
        favourite: pick?.favourite ?? false,
        comment: pick?.comment ?? "",
      };
    });
  }

  /** The application's own chosen photos, in its order, re-signed. */
  private async photosFor(
    entries: readonly EntryRow[],
  ): Promise<Map<string, string[]>> {
    const wanted = entries.map((e) => ({
      applicationId: e.application.id,
      talentId: e.application.talent.id,
      ids: e.application.selectedMediaIds,
    }));
    const rows = await this.links.findPhotos(wanted.flatMap((w) => w.ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const base = this.r2.publicUrlFor("");
    const out = new Map<string, string[]>();
    for (const w of wanted) {
      const keys = w.ids
        .map((id) => byId.get(id))
        // A media id from another talent is never shown on this person.
        .filter(
          (r): r is NonNullable<typeof r> => !!r && r.talentId === w.talentId,
        )
        .map((r) => mediaKeyFromPublicUrl(r.url, base))
        // Defence in depth: only keys under this talent's own media prefix.
        .filter(
          (k): k is string => k !== null && isTalentMediaKey(k, w.talentId),
        )
        .slice(0, CLIENT_LINK_PHOTOS_PER_ENTRY);
      const urls = await Promise.all(keys.map((key) => this.sign(key)));
      out.set(w.applicationId, urls.filter(isSafeMediaUrl));
    }
    return out;
  }

  /**
   * Submitted tapes, re-signed. A tape is used only when it belongs to the
   * entry's talent and its keys sit under that talent's own media prefix;
   * a poster outside it is dropped, a video outside it drops the tape.
   */
  private async tapesFor(
    entries: readonly EntryRow[],
  ): Promise<Map<string, PublicTape[]>> {
    const talentOf = new Map(
      entries.map((e) => [e.application.id, e.application.talent.id]),
    );
    const rows = await this.links.findTapes([...talentOf.keys()]);
    const usable = rows.filter((t) => {
      const talentId = talentOf.get(t.applicationId);
      return (
        !!talentId &&
        t.talentId === talentId &&
        !!t.videoKey &&
        isTalentMediaKey(t.videoKey, talentId)
      );
    });
    const out = new Map<string, PublicTape[]>();
    for (const [applicationId, list] of groupBy(
      usable,
      (r) => r.applicationId,
    )) {
      const tapes = await Promise.all(
        list.slice(0, CLIENT_LINK_TAPES_PER_ENTRY).map(async (t) => ({
          videoUrl: await this.sign(t.videoKey as string),
          posterUrl:
            t.thumbKey && isTalentMediaKey(t.thumbKey, t.talentId)
              ? await this.sign(t.thumbKey)
              : null,
        })),
      );
      out.set(applicationId, tapes);
    }
    return out;
  }

  /** The owner's newest notes, with any contact detail they typed redacted. */
  private async notesFor(
    applicationIds: readonly string[],
    ownerUserId: string,
  ): Promise<Map<string, string[]>> {
    const rows = await this.links.findOwnerNotes(applicationIds, ownerUserId);
    const out = new Map<string, string[]>();
    for (const [applicationId, list] of groupBy(rows, (r) => r.applicationId)) {
      out.set(
        applicationId,
        list
          .slice(0, CLIENT_LINK_NOTES_PER_ENTRY)
          .map((n) => redactContactDetails(n.body)),
      );
    }
    return out;
  }

  private sign(key: string): Promise<string> {
    return this.r2.createPresignedGet({
      key,
      ttlSeconds: CLIENT_LINK_MEDIA_TTL_SECONDS,
    });
  }
}
