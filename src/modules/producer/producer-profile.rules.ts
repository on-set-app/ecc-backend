import type { ProducerProfile } from "@prisma/client";

import {
  DEFAULT_COUNTRY_CODE,
  EgyptGovernorates,
  PRODUCER_PLACE_MAX_LENGTH,
} from "@shared";

import {
  linkRevealsPhone,
  redactContactDetails,
} from "../../common/anti-leakage/anti-leakage";
import { ValidationError } from "../../common/errors/app-error";

// =============================================================================
// UX phase B3b — the producer profile rules that need the stored row or the
// contact filter, so they run in ProducerService rather than in the shared
// request schemas. Each refusal is the pipe's 400 VALIDATION_FAILED shape,
// with the field (or list item) as the issue path.
//
// Place. The country decides what governorate and city are: the one sent,
// else the stored one (EG on create).
//   - EG: governorate is an EgyptGovernorates key, city is as before.
//     Moving a profile to EG needs a governorate from that list, sent or
//     already stored.
//   - Any other country: both are free text. Control, bidi and invisible
//     characters are stripped, the rest trimmed, 1..80 characters, and
//     contact details redacted as in `about`. A value equal to the stored
//     one is left as it is: older builds know no country and send the stored
//     governorate and city back on every save.
//
// Links. A portfolio link, or a new website, that gives out a phone number
// is refused (linkRevealsPhone). A stored website sent back unchanged is not
// checked again (ProducerService.websiteField).
// =============================================================================

type PlaceField = "governorate" | "city";

const EGYPT = DEFAULT_COUNTRY_CODE;

function refuse(path: (string | number)[], message: string): never {
  const issues = [{ code: "custom", path, message }];
  throw new ValidationError("Request validation failed", message, { issues });
}

function isEgyptGovernorate(value: string): boolean {
  return (EgyptGovernorates as readonly string[]).includes(value);
}

/** Outside Egypt: free text, cleaned, bounded and redacted. */
function freeTextPlace(field: PlaceField, value: string): string {
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  if (cleaned.length === 0) refuse([field], `${field} is required`);
  if (cleaned.length > PRODUCER_PLACE_MAX_LENGTH) {
    refuse(
      [field],
      `${field} must be at most ${PRODUCER_PLACE_MAX_LENGTH} characters`,
    );
  }
  return redactContactDetails(cleaned);
}

/**
 * The governorate and city a create (`current` null) or an update writes.
 * Keys left out are not written.
 */
export function producerPlaceFields(
  input: { country?: string; governorate?: string; city?: string },
  current: Pick<ProducerProfile, "country" | "governorate" | "city"> | null,
): { governorate?: string; city?: string } {
  const country = input.country ?? current?.country ?? EGYPT;
  if (country === EGYPT) {
    if (input.governorate !== undefined) {
      if (!isEgyptGovernorate(input.governorate)) {
        refuse(["governorate"], "governorate must be an Egyptian governorate");
      }
    } else if (
      current &&
      current.country !== EGYPT &&
      !isEgyptGovernorate(current.governorate)
    ) {
      refuse(["governorate"], "send an Egyptian governorate with country EG");
    }
    return {
      ...(input.governorate !== undefined && {
        governorate: input.governorate,
      }),
      ...(input.city !== undefined && { city: input.city }),
    };
  }
  const place: { governorate?: string; city?: string } = {};
  for (const field of ["governorate", "city"] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (current && value.trim() === current[field].trim()) continue;
    place[field] = freeTextPlace(field, value);
  }
  return place;
}

/** 400 at `path` when the link gives out a phone number. */
export function assertLinkKeepsPhoneHidden(
  link: string,
  path: (string | number)[],
): void {
  if (linkRevealsPhone(link)) {
    refuse(
      path,
      "Links cannot give out a phone number (WhatsApp, Viber, a Telegram number link, or a number in the link)",
    );
  }
}

/** Every portfolio link, each at `portfolioLinks.<i>`. */
export function assertPortfolioKeepsPhoneHidden(
  links: readonly string[] | null | undefined,
): void {
  (links ?? []).forEach((link, index) =>
    assertLinkKeepsPhoneHidden(link, ["portfolioLinks", index]),
  );
}
