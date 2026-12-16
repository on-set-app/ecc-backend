import { NotFoundError } from "../../common/errors/app-error";

import { TalentPromptsService } from "./talent-prompts.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// Round 4 set 3 (§1.3): "Not now" on a one-time prompt is stored server-side,
// so it does not come back on any device; repeating it is harmless.
// =============================================================================

function makeService(found = true) {
  const repo = { addDismissedPrompt: jest.fn().mockResolvedValue(found) };
  const service = new TalentPromptsService(repo as unknown as TalentRepository);
  return { service, repo };
}

describe("TalentPromptsService.dismiss", () => {
  it("records the dismissal against the caller's profile", async () => {
    const { service, repo } = makeService();
    await expect(
      service.dismiss("u1", "MODELING_KIND"),
    ).resolves.toBeUndefined();
    expect(repo.addDismissedPrompt).toHaveBeenCalledWith("u1", "MODELING_KIND");
  });

  it("answers 404 when the caller has no talent profile", async () => {
    const { service } = makeService(false);
    await expect(
      service.dismiss("u1", "VOICE_ACTING_BACK"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
