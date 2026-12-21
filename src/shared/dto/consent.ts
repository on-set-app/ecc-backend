import { z } from "zod";

import {
  CONSENT_KINDS_BY_ACTION,
  CONSENTS_PER_REQUEST_MAX,
  isKnownConsentVersion,
  type ConsentAction,
} from "../constants/consents";
import {
  ConsentContextTypeValues,
  ConsentKindValues,
  type ConsentTickKind,
} from "../enums";
import { ErrorCodes } from "../errors/codes";

import { addCodedIssue } from "./common";

// =============================================================================
// Stored tick boxes (UX phase B5, docs/ux-phase/B5-consents.md).
// -----------------------------------------------------------------------------
// Apply, project submit, send offer and report take an optional `consents`
// list: the ticks the user gave on that screen. Each item names the kind and
// the version of the wording the app showed. The list is checked here, at the
// input boundary, so a bad item is a 400 before anything runs:
//   - a kind that is unknown or not one this action takes: CONSENT_KIND_NOT_ALLOWED
//   - a version the kind never had: CONSENT_VERSION_UNKNOWN
//   - the same kind twice, or a malformed item: VALIDATION_FAILED
// Omitted or empty means nothing is stored (old app builds send nothing).
// =============================================================================

const ConsentTickItem = z.object({
  kind: z.string().trim().min(1).max(64),
  version: z.string().trim().min(1).max(40),
});

/** One validated tick, as the services store it. */
export interface ActionConsent {
  readonly kind: ConsentTickKind;
  readonly version: string;
}

/** The `consents` list one action accepts (see CONSENT_KINDS_BY_ACTION). */
export function actionConsentsInput(action: ConsentAction) {
  const allowed: readonly string[] = CONSENT_KINDS_BY_ACTION[action];
  return z
    .array(ConsentTickItem)
    .max(CONSENTS_PER_REQUEST_MAX)
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((item, i) => {
        if (!allowed.includes(item.kind)) {
          addCodedIssue(
            ctx,
            [i, "kind"],
            ErrorCodes.CONSENT_KIND_NOT_ALLOWED,
            `Not a tick this endpoint takes. Allowed: ${allowed.join(", ")}`,
          );
          return;
        }
        if (
          !isKnownConsentVersion(item.kind as ConsentTickKind, item.version)
        ) {
          addCodedIssue(
            ctx,
            [i, "version"],
            ErrorCodes.CONSENT_VERSION_UNKNOWN,
            `Not a known version of ${item.kind}`,
          );
          return;
        }
        if (seen.has(item.kind)) {
          // Coded so the 400 names the field (consents.<i>.kind).
          addCodedIssue(
            ctx,
            [i, "kind"],
            ErrorCodes.VALIDATION_FAILED,
            `${item.kind} is listed twice`,
          );
        }
        seen.add(item.kind);
      });
    })
    .transform((items): ActionConsent[] =>
      items.map((item) => ({
        kind: item.kind as ConsentTickKind,
        version: item.version,
      })),
    );
}

/** One stored tick or legal acceptance, as `GET /v1/me/consents` lists it. */
export const ConsentView = z.object({
  id: z.string(),
  kind: z.enum(ConsentKindValues),
  version: z.string(),
  locale: z.string(),
  acceptedAt: z.string(),
  // What the tick was given for; null for Terms / Privacy.
  context: z
    .object({ type: z.enum(ConsentContextTypeValues), id: z.string() })
    .nullable(),
});
export type ConsentView = z.infer<typeof ConsentView>;

export const ConsentListResult = z.object({
  items: z.array(ConsentView),
  nextCursor: z.string().nullable(),
});
export type ConsentListResult = z.infer<typeof ConsentListResult>;
