import { MediaKindValues } from "../enums";

import {
  CreateUploadUrlInput,
  MEDIA_ALLOWED_AUDIO_TYPES,
  MEDIA_MAX_AUDIO_BYTES,
  MediaAssetView,
  RegisterMediaInput,
} from "./media";

// UX phase B3b: AUDIO is back as the talent's one voice sample.

const AUDIO = { key: "talent/t1/audio/01.m4a", kind: "AUDIO" } as const;

const issuePaths = (r: { success: boolean; error?: unknown }): string[] =>
  r.success
    ? []
    : (r.error as { issues: { path: (string | number)[] }[] }).issues.map((i) =>
        i.path.join("."),
      );

describe("AUDIO media kind", () => {
  it("is a media kind again", () => {
    expect(MediaKindValues).toEqual(["IMAGE", "VIDEO", "AUDIO"]);
    expect(MEDIA_ALLOWED_AUDIO_TYPES).toEqual([
      "audio/mp4",
      "audio/x-m4a",
      "audio/mpeg",
      "audio/aac",
    ]);
    expect(MEDIA_MAX_AUDIO_BYTES).toBe(10 * 1024 * 1024);
  });

  it("presigns an AUDIO asset upload, but never an AUDIO thumbnail", () => {
    expect(
      CreateUploadUrlInput.safeParse({
        kind: "AUDIO",
        contentType: "audio/mp4",
        sizeBytes: 100_000,
      }).success,
    ).toBe(true);
    expect(
      issuePaths(
        CreateUploadUrlInput.safeParse({
          kind: "AUDIO",
          contentType: "audio/mp4",
          sizeBytes: 100_000,
          purpose: "THUMBNAIL",
        }),
      ),
    ).toEqual(["kind"]);
  });

  it("registers a voice sample with its length", () => {
    const r = RegisterMediaInput.safeParse({ ...AUDIO, durationMs: 42_000 });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toMatchObject({ isPrimary: false });
  });

  it("refuses a voice sample over the length bound", () => {
    expect(
      issuePaths(
        RegisterMediaInput.safeParse({ ...AUDIO, durationMs: 60_001 }),
      ),
    ).toEqual(["durationMs"]);
  });

  it.each([
    ["isPrimary", true],
    ["thumbKey", "talent/t1/thumb/01.jpg"],
    ["shotType", "HEADSHOT"],
    ["capturedAt", "2026-01-01T00:00:00.000Z"],
    ["isIntro", true],
  ])("refuses %s on a voice sample", (key, value) => {
    expect(
      issuePaths(RegisterMediaInput.safeParse({ ...AUDIO, [key]: value })),
    ).toEqual([key]);
  });

  it("emits AUDIO in MediaAssetView", () => {
    expect(MediaAssetView.shape.kind.safeParse("AUDIO").success).toBe(true);
  });
});
