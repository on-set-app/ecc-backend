import { z } from "zod";

// =============================================================================
// Client links — ON-SET 2 (R-18 producer side, R-19 the public client page).
// -----------------------------------------------------------------------------
// Producer only, must own the project (404 otherwise), all under /v1:
//   GET    /projects/:projectId/client-links   → { items: ClientLinkView[] }
//   POST   /projects/:projectId/client-links   CreateClientLinkInput → view
//   GET    /client-links/:id                   → ClientLinkDetail
//   PATCH  /client-links/:id                   UpdateClientLinkInput → view
//
// The public page lives outside /v1 at /p/<id>.<sig> (HTML, no account).
// =============================================================================

/** The expiry choices (days), for creating and for extending. */
export const CLIENT_LINK_EXPIRY_DAYS = [1, 3, 7, 14] as const;
export type ClientLinkExpiryDays = (typeof CLIENT_LINK_EXPIRY_DAYS)[number];
export const CLIENT_LINK_DEFAULT_EXPIRY_DAYS: ClientLinkExpiryDays = 7;

export const CLIENT_LINK_NAME_MAX = 60;
/** People on one link (409 CLIENT_LINK_ENTRY_LIMIT above it). */
export const CLIENT_LINK_MAX_ENTRIES = 30;
/**
 * The schema's own bound on applicationIds: only there to cap the request
 * size. Anything between CLIENT_LINK_MAX_ENTRIES and this is a 409
 * CLIENT_LINK_ENTRY_LIMIT from the service, which the app shows as copy.
 */
export const CLIENT_LINK_APPLICATION_IDS_HARD_MAX = 200;
/** Links on one project that are on and not expired (409 CLIENT_LINK_LIMIT). */
export const CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT = 20;

/** The client's picks form. */
export const CLIENT_LINK_REVIEWER_NAME_MAX = 60;
export const CLIENT_LINK_COMMENT_MAX = 500;

export const ClientLinkStatusValues = ["ACTIVE", "EXPIRED", "OFF"] as const;
export type ClientLinkStatus = (typeof ClientLinkStatusValues)[number];
export const ClientLinkStatuses = {
  Active: "ACTIVE",
  Expired: "EXPIRED",
  Off: "OFF",
} as const satisfies Record<string, ClientLinkStatus>;

const ExpiryDays = z.union([
  z.literal(1),
  z.literal(3),
  z.literal(7),
  z.literal(14),
]) satisfies z.ZodType<ClientLinkExpiryDays>;

export const CreateClientLinkInput = z.object({
  name: z.string().trim().min(1).max(CLIENT_LINK_NAME_MAX),
  roleId: z.string().min(1).max(64),
  // Ordered: the page shows people in this order.
  applicationIds: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(CLIENT_LINK_APPLICATION_IDS_HARD_MAX),
  includePhotos: z.boolean().default(true),
  /**
   * @deprecated Self-tape removed (simplification); accepted and ignored so
   * builds already on phones that still send it are not refused; field
   * removed next release.
   */
  includeTapes: z.boolean().optional(),
  includeNotes: z.boolean().default(false),
  requirePin: z.boolean().default(false),
  expiresInDays: ExpiryDays.default(CLIENT_LINK_DEFAULT_EXPIRY_DAYS),
});
export type CreateClientLinkInput = z.infer<typeof CreateClientLinkInput>;

export const UpdateClientLinkInput = z
  .object({
    name: z.string().trim().min(1).max(CLIENT_LINK_NAME_MAX).optional(),
    // true = turn off (the link stops working at once); false = turn back on.
    disabled: z.boolean().optional(),
    // Extends from the later of now and the current expiry.
    extendByDays: ExpiryDays.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.name !== undefined ||
      v.disabled !== undefined ||
      v.extendByDays !== undefined,
    { message: "Nothing to update" },
  );
export type UpdateClientLinkInput = z.infer<typeof UpdateClientLinkInput>;

export const ClientLinkView = z.object({
  id: z.string(),
  projectId: z.string(),
  roleId: z.string(),
  roleTitle: z.string(),
  name: z.string(),
  url: z.string().url(),
  status: z.enum(ClientLinkStatusValues),
  expiresAt: z.string().datetime(),
  includePhotos: z.boolean(),
  /**
   * @deprecated Self-tape removed (simplification); always false; field
   * removed next release. Builds already on phones still read it.
   */
  includeTapes: z.literal(false),
  includeNotes: z.boolean(),
  pin: z.string().nullable(),
  entryCount: z.number().int(),
  // How many of those the client page would show right now (the same rule
  // as ClientLinkEntryView.visibleToClient).
  visibleEntryCount: z.number().int(),
  viewCount: z.number().int(),
  lastViewedAt: z.string().datetime().nullable(),
  latestSubmissionAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type ClientLinkView = z.infer<typeof ClientLinkView>;

export const ClientLinkListResult = z.object({
  // Newest first; bounded by the number of links a producer makes per
  // project, so returned whole.
  items: z.array(ClientLinkView),
});
export type ClientLinkListResult = z.infer<typeof ClientLinkListResult>;

export const ClientLinkEntryView = z.object({
  applicationId: z.string(),
  position: z.number().int(),
  talentName: z.string(),
  // The talent's primary photo, the same URL the applicant list shows.
  photoUrl: z.string().nullable(),
  // False when the client page currently leaves this person out (withdrawn,
  // account gone or suspended, blocked this producer, hidden profile, minor).
  visibleToClient: z.boolean(),
});
export type ClientLinkEntryView = z.infer<typeof ClientLinkEntryView>;

export const ClientLinkPickView = z.object({
  applicationId: z.string(),
  talentName: z.string(),
  favourite: z.boolean(),
  comment: z.string().nullable(),
});
export type ClientLinkPickView = z.infer<typeof ClientLinkPickView>;

export const ClientLinkSubmissionView = z.object({
  reviewerName: z.string().nullable(),
  submittedAt: z.string().datetime(),
  // In link order.
  picks: z.array(ClientLinkPickView),
});
export type ClientLinkSubmissionView = z.infer<typeof ClientLinkSubmissionView>;

export const ClientLinkDetail = ClientLinkView.extend({
  entries: z.array(ClientLinkEntryView),
  latestSubmission: ClientLinkSubmissionView.nullable(),
});
export type ClientLinkDetail = z.infer<typeof ClientLinkDetail>;

// --- The public page's picks (POST /p/:token/picks) ------------------------

export const ClientPicksInput = z.object({
  reviewerName: z
    .string()
    .trim()
    .max(CLIENT_LINK_REVIEWER_NAME_MAX)
    .optional()
    .transform((v) => (v ? v : undefined)),
  picks: z
    .array(
      z.object({
        // The opaque per-entry id the page rendered, never an application id.
        entryId: z.string().min(1).max(64),
        favourite: z.boolean(),
        comment: z
          .string()
          .trim()
          .max(CLIENT_LINK_COMMENT_MAX)
          .optional()
          .transform((v) => (v ? v : undefined)),
      }),
    )
    .min(1)
    .max(CLIENT_LINK_MAX_ENTRIES),
});
export type ClientPicksInput = z.infer<typeof ClientPicksInput>;

/** The notification's deep link: the producer's link detail screen. */
export function clientLinkActionRoute(linkId: string): string {
  return `/client-links/${linkId}`;
}
