// =============================================================================
// Published location (production round 2, decision 6).
// -----------------------------------------------------------------------------
// Project.city and Project.governorate are nullable because a DRAFT may not
// have picked its location yet (the wizard asks for it on step 2). Every
// reader OUTSIDE the owner/admin ProjectView only ever sees a project that
// passed submit — discovery, applications, bookings, the hub, schedules,
// credits, tape slates, notifications — and:
//
//   - submit refuses a project missing either (PROJECT_LOCATION_REQUIRED);
//   - UpdateProjectInput cannot set either back to null;
//   - PENDING_REVIEW is reached only through submit or a live edit of a
//     project that already went through submit.
//
// So on those paths a null is impossible, and their contracts stay non-null.
// These helpers are the one place the narrowing happens. Should the
// impossible happen anyway (a hand-edited row, a future write path that skips
// submit), the fallback is explicit: the empty string, which every client
// renders as a blank location line, instead of a `null` leaking into a type
// the apps were never told could be null.
// =============================================================================

/** What a public read shows for a location that should exist but does not. */
export const MISSING_PUBLISHED_LOCATION = "";

export interface PublishedLocation {
  readonly city: string;
  readonly governorate: string;
}

/** The city of a project past submit. See the header for the fallback. */
export function publishedCity(city: string | null): string {
  return city ?? MISSING_PUBLISHED_LOCATION;
}

/** The governorate of a project past submit. See the header for the fallback. */
export function publishedGovernorate(governorate: string | null): string {
  return governorate ?? MISSING_PUBLISHED_LOCATION;
}

/** Both halves at once, for mappers that copy the pair. */
export function publishedLocation(project: {
  readonly city: string | null;
  readonly governorate: string | null;
}): PublishedLocation {
  return {
    city: publishedCity(project.city),
    governorate: publishedGovernorate(project.governorate),
  };
}
