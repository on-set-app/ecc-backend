export const UserRoleValues = ['TALENT', 'PRODUCER', 'ADMIN'] as const;
export type UserRole = (typeof UserRoleValues)[number];
export const Roles = {
  TALENT: 'TALENT',
  PRODUCER: 'PRODUCER',
  ADMIN: 'ADMIN',
} as const satisfies Record<string, UserRole>;

export const GenderValues = ['MALE', 'FEMALE', 'OTHER'] as const;
export type Gender = (typeof GenderValues)[number];

export const VerificationStatusValues = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
export type VerificationStatus = (typeof VerificationStatusValues)[number];

export const VerificationKindValues = [
  'FILM_SYNDICATE',     // Egyptian Film Syndicate license
  'COMMERCIAL_REGISTRY', // Egyptian Commercial Registry number / scan
  'PORTFOLIO_URL',      // IMDb, company website, Behance, etc.
  'REFERENCE',          // Referral by an existing verified producer
] as const;
export type VerificationKind = (typeof VerificationKindValues)[number];

export const ProjectStatusValues = [
  'DRAFT',
  'PENDING_REVIEW',
  'PUBLISHED',
  'CLOSED',
  'REJECTED',
] as const;
export type ProjectStatus = (typeof ProjectStatusValues)[number];

export const ApplicationStatusValues = [
  'SUBMITTED',
  'SHORTLISTED',
  'REJECTED',
  'BOOKED',
  'WITHDRAWN',
] as const;
export type ApplicationStatus = (typeof ApplicationStatusValues)[number];

export const TalentCategoryValues = [
  'ACTOR',
  'MODEL',
  'EXTRA',
  'VOICE_OVER',
  'DANCER',
  'SINGER',
  'PRESENTER',
  'PROMOTER',
] as const;
export type TalentCategory = (typeof TalentCategoryValues)[number];

export const DialectValues = ['EGYPTIAN', 'LEVANTINE', 'KHALEEJI', 'MSA', 'OTHER'] as const;
export type Dialect = (typeof DialectValues)[number];

export const ProjectTypeValues = [
  'FILM',
  'TV',
  'COMMERCIAL',
  'SOCIAL',
  'EVENT',
  'MUSIC_VIDEO',
  'WEB',
] as const;
export type ProjectType = (typeof ProjectTypeValues)[number];

export const PayStatusValues = ['PAID', 'UNPAID', 'DEFERRED'] as const;
export type PayStatus = (typeof PayStatusValues)[number];

export const ProfileVisibilityValues = ['PUBLIC', 'APPLICATIONS_ONLY', 'HIDDEN'] as const;
export type ProfileVisibility = (typeof ProfileVisibilityValues)[number];

export const LocationPrecisionValues = ['CITY', 'GOVERNORATE'] as const;
export type LocationPrecision = (typeof LocationPrecisionValues)[number];

export const MediaKindValues = ['IMAGE', 'VIDEO', 'AUDIO'] as const;
export type MediaKind = (typeof MediaKindValues)[number];

// Social platforms a talent may link on their public profile. Rendered as
// an icon row; order of THIS array is the canonical display order offered
// in the editor. Adding a platform requires: new value here, a host
// allowlist entry in dto/talent.ts, an icon in the mobile social-icons
// file, and the mobile enums mirror.
export const SocialPlatformValues = [
  'INSTAGRAM',
  'TIKTOK',
  'YOUTUBE',
  'FACEBOOK',
  'X',
  'IMDB',
  'WEBSITE',
] as const;
export type SocialPlatform = (typeof SocialPlatformValues)[number];

// --- Sprint 5: Booking aggregate ---------------------------------------------
// State machine documentation lives on the Prisma schema's Booking block;
// the values are mirrored here so the DTO layer + mobile copy stay in sync
// with Prisma. Adding a new status requires:
//   1. add to enum BookingStatus in prisma/schema.prisma
//   2. add to BookingStatusValues here
//   3. mirror in ecc-mobile/src/shared/enums (manual sync)
//   4. update isLegalBookingTransition + handlers in BookingService
export const BookingStatusValues = [
  'ISSUED',
  'ACCEPTED',
  'DECLINED',
  'CANCELLED',
  'COMPLETED',
] as const;
export type BookingStatus = (typeof BookingStatusValues)[number];

export const BookingStatuses = {
  ISSUED: 'ISSUED',
  ACCEPTED: 'ACCEPTED',
  DECLINED: 'DECLINED',
  CANCELLED: 'CANCELLED',
  COMPLETED: 'COMPLETED',
} as const satisfies Record<string, BookingStatus>;

export function isBookingStatus(value: unknown): value is BookingStatus {
  return typeof value === 'string' && (BookingStatusValues as readonly string[]).includes(value);
}

// --- Sprint 5: Notification module -------------------------------------------
// Each NotificationType string is a stable wire identifier — it ends up in
// the database AND in mobile push payloads later (Sprint 6), so renames are
// breaking changes. The pattern is `<DOMAIN>_<EVENT>` so the type alone
// makes the source aggregate obvious without joining the subjectType column.
export const NotificationTypeValues = [
  'APPLICATION_SHORTLISTED',
  'APPLICATION_REJECTED',
  'APPLICATION_WITHDRAWN',
  'BOOKING_ISSUED',
  'BOOKING_ACCEPTED',
  'BOOKING_DECLINED',
  'BOOKING_CANCELLED',
  'BOOKING_COMPLETED',
  // Sprint 6: messaging — a single row collapses runs of consecutive
  // messages from the same sender. The notification listener handles
  // the dedup logic, but the wire enum is stable.
  'MESSAGE_RECEIVED',
  // Sprint 8: review received — counterparty submitted a rating on a
  // completed booking shared by the recipient.
  'REVIEW_RECEIVED',
  // Sprint 10: producer invited talent to apply to a role.
  'INVITE_RECEIVED',
  // Sprint 10: a newly-published role matches the talent's categories.
  'ROLE_MATCHED',
  // Sprint 11: producer requested a self-tape from an applicant.
  'TAPE_REQUESTED',
  // Sprint 11: talent submitted the requested self-tape.
  'TAPE_SUBMITTED',
  // Sprint 11: talent declined the self-tape request.
  'TAPE_DECLINED',
  // Sprint 11: producer cancelled a pending self-tape request.
  'TAPE_CANCELLED',
] as const;
export type NotificationType = (typeof NotificationTypeValues)[number];

export const NotificationTypes = {
  ApplicationShortlisted: 'APPLICATION_SHORTLISTED',
  ApplicationRejected: 'APPLICATION_REJECTED',
  ApplicationWithdrawn: 'APPLICATION_WITHDRAWN',
  BookingIssued: 'BOOKING_ISSUED',
  BookingAccepted: 'BOOKING_ACCEPTED',
  BookingDeclined: 'BOOKING_DECLINED',
  BookingCancelled: 'BOOKING_CANCELLED',
  BookingCompleted: 'BOOKING_COMPLETED',
  MessageReceived: 'MESSAGE_RECEIVED',
  ReviewReceived: 'REVIEW_RECEIVED',
  InviteReceived: 'INVITE_RECEIVED',
  RoleMatched: 'ROLE_MATCHED',
  TapeRequested: 'TAPE_REQUESTED',
  TapeSubmitted: 'TAPE_SUBMITTED',
  TapeDeclined: 'TAPE_DECLINED',
  TapeCancelled: 'TAPE_CANCELLED',
} as const satisfies Record<string, NotificationType>;

// Subject-type keys for the polymorphic `Notification.subjectType` column.
// Kept narrow to prevent typos at write sites and to enable an exhaustive
// switch over subject kinds when rendering deep-link routes.
export const NotificationSubjectTypeValues = [
  'application',
  'booking',
  'thread',
  'review',
  'invitation',
] as const;
export type NotificationSubjectType = (typeof NotificationSubjectTypeValues)[number];

export const NotificationSubjectTypes = {
  Application: 'application',
  Booking: 'booking',
  Thread: 'thread',
  Review: 'review',
  Invitation: 'invitation',
} as const satisfies Record<string, NotificationSubjectType>;

// --- Sprint 6: Messaging module ----------------------------------------------
// MessageKind separates user-typed text from system-narrated booking events.
// Mirror this in mobile shared/enums after every change.
export const MessageKindValues = ['USER', 'SYSTEM'] as const;
export type MessageKind = (typeof MessageKindValues)[number];

export const MessageKinds = {
  User: 'USER',
  System: 'SYSTEM',
} as const satisfies Record<string, MessageKind>;

// Thread is a derived "open vs closed" state read off the closedAt column;
// kept as named string union so the mobile UI can switch on it without
// importing Date types into the wire model.
export const ThreadStateValues = ['OPEN', 'CLOSED'] as const;
export type ThreadState = (typeof ThreadStateValues)[number];

// Anti-leakage classifier — what kind of disallowed content was detected
// in a USER message body. Drives the sanitization label shown to the
// sender ("we removed a phone number / email / external link").
export const LeakageKindValues = ['PHONE', 'EMAIL', 'URL'] as const;
export type LeakageKind = (typeof LeakageKindValues)[number];

// --- Sprint 7: Push notifications --------------------------------------------
// Mirror Prisma's DevicePlatform enum exactly. Used by both the wire DTO
// for token registration and the PushService when filtering tokens.
export const DevicePlatformValues = ['IOS', 'ANDROID', 'WEB'] as const;
export type DevicePlatform = (typeof DevicePlatformValues)[number];

export const DevicePlatforms = {
  IOS: 'IOS',
  ANDROID: 'ANDROID',
  WEB: 'WEB',
} as const satisfies Record<string, DevicePlatform>;

// Expo Go vs standalone (EAS) build. Different APNs/FCM credentials are
// used per build type; PushService chunks fan-out per buildType to
// avoid silent delivery failures.
export const DeviceBuildTypeValues = ['EXPO_GO', 'STANDALONE'] as const;
export type DeviceBuildType = (typeof DeviceBuildTypeValues)[number];

export const DeviceBuildTypes = {
  ExpoGo: 'EXPO_GO',
  Standalone: 'STANDALONE',
} as const satisfies Record<string, DeviceBuildType>;

// --- Sprint 8: Reviews + reputation ----------------------------------------
// Direction tells you which side authored the review and which is its
// subject. PRODUCER_RATES_TALENT → producer authored, talent is subject;
// TALENT_RATES_PRODUCER → talent authored, producer is subject. Both
// sides can review independently after a booking COMPLETES.
export const RatingDirectionValues = [
  'PRODUCER_RATES_TALENT',
  'TALENT_RATES_PRODUCER',
] as const;
export type RatingDirection = (typeof RatingDirectionValues)[number];

export const RatingDirections = {
  ProducerRatesTalent: 'PRODUCER_RATES_TALENT',
  TalentRatesProducer: 'TALENT_RATES_PRODUCER',
} as const satisfies Record<string, RatingDirection>;

// --- Sprint 10: Invite-to-apply ----------------------------------------------
export const InvitationStatusValues = ['PENDING', 'ACCEPTED', 'DECLINED'] as const;
export type InvitationStatus = (typeof InvitationStatusValues)[number];

export const InvitationStatuses = {
  Pending: 'PENDING',
  Accepted: 'ACCEPTED',
  Declined: 'DECLINED',
} as const satisfies Record<string, InvitationStatus>;

// --- Sprint 11: Self-tape requests --------------------------------------------
// Mirror Prisma's TapeRequestStatus enum exactly. State machine:
//   REQUESTED ──submit──▶ SUBMITTED   (talent uploaded + submitted the tape)
//   REQUESTED ──decline─▶ DECLINED    (talent opted out, optional reason)
//   REQUESTED ──cancel──▶ CANCELLED   (producer withdrew the request)
// SUBMITTED / DECLINED / CANCELLED are terminal.
export const TapeRequestStatusValues = [
  'REQUESTED',
  'SUBMITTED',
  'DECLINED',
  'CANCELLED',
] as const;
export type TapeRequestStatus = (typeof TapeRequestStatusValues)[number];

export const TapeRequestStatuses = {
  Requested: 'REQUESTED',
  Submitted: 'SUBMITTED',
  Declined: 'DECLINED',
  Cancelled: 'CANCELLED',
} as const satisfies Record<string, TapeRequestStatus>;
