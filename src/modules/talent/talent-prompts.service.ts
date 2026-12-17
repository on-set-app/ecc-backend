import { Injectable } from "@nestjs/common";

import type { TalentPrompt } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";

import { TalentRepository } from "./talent.repository";

// =============================================================================
// TalentPromptsService — round 4 set 3 (decision 5, contract §1.3).
// -----------------------------------------------------------------------------
// Which prompts are pending is worked out on every owner read
// (helpers/pending-prompts.ts); this service only stores a dismissal, so a
// prompt the talent said "not now" to stays away on every device. Answering a
// prompt needs nothing here: the PATCH of `categories` clears it by itself.
// =============================================================================
@Injectable()
export class TalentPromptsService {
  constructor(private readonly repo: TalentRepository) {}

  /** Idempotent: dismissing twice leaves one entry. */
  async dismiss(userId: string, prompt: TalentPrompt): Promise<void> {
    const found = await this.repo.addDismissedPrompt(userId, prompt);
    if (!found) throw new NotFoundError("Talent profile not found");
  }
}
