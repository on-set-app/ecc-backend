/**
 * Dummy media for the dev seed.
 *
 * MediaAsset.url is a durable, full URL written at register time — nothing
 * derives it on read — so seeding a photo means two things must line up:
 *   1. a row whose `url` matches R2_PUBLIC_BASE_URL, and
 *   2. actual bytes on disk where the dev stub looks for them
 *      ({tmpdir}/ecc-dev-uploads/<key with non-alphanumerics collapsed to _>).
 *
 * The bytes are drawn locally — ImageMagick for stills, ffmpeg for the clips
 * and voice samples — so the seed never reaches the network. This ffmpeg build
 * has no drawtext filter, hence the still-image-then-encode route for video.
 *
 * /tmp is wiped on reboot: rerun `pnpm db:seed` to restore the files.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEV_STORAGE_DIR = join(tmpdir(), "ecc-dev-uploads");
const DEV_PUBLIC_BASE_URL = "http://localhost:3000/v1/media/dev";

const PHOTO_WIDTH = 900;
const PHOTO_HEIGHT = 1200;
const THUMB_WIDTH = 300;
const VIDEO_WIDTH = 480;
const VIDEO_HEIGHT = 854;
const VIDEO_SECONDS = 6;
const AUDIO_SECONDS = 8;

/** Distinct card colours so 50 talents don't look like one talent fifty times. */
const PALETTES: readonly (readonly [string, string])[] = [
  ["#2b3a55", "#c9b6a3"],
  ["#1f2937", "#6b7280"],
  ["#3b2f4a", "#b08968"],
  ["#0f3d3e", "#a3b18a"],
  ["#4a1f2b", "#e0afa0"],
  ["#1d3557", "#a8dadc"],
  ["#2d3142", "#bfc0c0"],
  ["#40323e", "#d5a021"],
  ["#33415c", "#e5989b"],
  ["#22333b", "#c6ac8f"],
];

export interface GeneratedMedia {
  readonly key: string;
  readonly url: string;
  /** Null only when the drawing tools are unavailable and no bytes were written. */
  readonly sizeBytes: number | null;
  readonly mimeType: string;
  readonly durationMs: number | null;
}

export interface PhotoSpec {
  /** Storage prefix owner, e.g. a talentProfile id. */
  readonly ownerId: string;
  /** Key segment: image | thumb | cover | logo. */
  readonly segment: string;
  /** Stable file stem — reruns reuse the same file instead of piling up. */
  readonly name: string;
  /** Big glyph on the card (initials, ▶, a slot label). */
  readonly glyph: string;
  readonly title: string;
  readonly subtitle: string;
  readonly paletteIndex: number;
  /**
   * A person's photo: draw a plain head-and-shoulders silhouette and no
   * text. Lettering baked into a headshot (Latin initials, an English name)
   * reads wrong on Arabic screens, and the app already prints the name.
   */
  readonly portrait?: boolean;
  /**
   * Use this exact storage key instead of deriving one from owner/segment —
   * for namespaces that aren't gallery media, e.g. `private/identity/...`.
   */
  readonly keyOverride?: string;
}

function which(binary: string): boolean {
  try {
    execFileSync("which", [binary], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Latin initials, or the first two Arabic letters when there is no Latin name. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "؟";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

export class MediaFactory {
  private readonly baseUrl: string;
  private readonly enabled: boolean;

  constructor(
    /** Regenerate even when the file is already on disk. */
    private readonly force = false,
  ) {
    this.baseUrl = (
      process.env.R2_PUBLIC_BASE_URL ?? DEV_PUBLIC_BASE_URL
    ).replace(/\/+$/, "");
    this.enabled = which("convert") && which("ffmpeg");
    if (!this.enabled) {
      // eslint-disable-next-line no-console
      console.warn(
        "[seed] ImageMagick (convert) and/or ffmpeg not found — seeding media rows without files. " +
          'The admin gallery will render "image not available" placeholders.',
      );
    }
    mkdirSync(DEV_STORAGE_DIR, { recursive: true });
  }

  /** Where the dev stub controller expects the bytes for `key`. */
  private pathFor(key: string): string {
    return join(DEV_STORAGE_DIR, key.replace(/[^a-zA-Z0-9._-]+/g, "_"));
  }

  /** Full public URL, encoded exactly the way R2Service.publicUrlFor does in dev-stub mode. */
  private urlFor(key: string): string {
    return `${this.baseUrl}/${encodeURIComponent(key)}`;
  }

  private palette(index: number): readonly [string, string] {
    return PALETTES[index % PALETTES.length]!;
  }

  private drawStill(
    file: string,
    spec: PhotoSpec,
    width: number,
    height: number,
  ): void {
    if (spec.portrait) {
      this.drawPortrait(file, spec, width, height);
      return;
    }
    const [from, to] = this.palette(spec.paletteIndex);
    execFileSync(
      "convert",
      [
        "-size",
        `${width}x${height}`,
        `gradient:${from}-${to}`,
        "-fill",
        "white",
        "-gravity",
        "center",
        "-pointsize",
        String(Math.round(width / 4)),
        "-annotate",
        `+0-${Math.round(height / 9)}`,
        spec.glyph,
        "-pointsize",
        String(Math.round(width / 17)),
        "-annotate",
        `+0+${Math.round(height / 11)}`,
        spec.title,
        "-pointsize",
        String(Math.round(width / 28)),
        "-annotate",
        `+0+${Math.round(height / 6.5)}`,
        spec.subtitle,
        "-quality",
        "82",
        file,
      ],
      { stdio: "ignore" },
    );
  }

  /** Gradient with a soft silhouette: head circle over a shoulder ellipse. */
  private drawPortrait(
    file: string,
    spec: PhotoSpec,
    width: number,
    height: number,
  ): void {
    const [from, to] = this.palette(spec.paletteIndex);
    const cx = Math.round(width / 2);
    const headY = Math.round(height * 0.42);
    const headR = Math.round(width * 0.17);
    const shoulderY = Math.round(height * 0.92);
    execFileSync(
      "convert",
      [
        "-size",
        `${width}x${height}`,
        `gradient:${from}-${to}`,
        "-fill",
        "rgba(255,255,255,0.42)",
        "-draw",
        `circle ${cx},${headY} ${cx + headR},${headY}`,
        "-draw",
        `ellipse ${cx},${shoulderY} ${Math.round(width * 0.36)},${Math.round(height * 0.3)} 0,360`,
        "-quality",
        "82",
        file,
      ],
      { stdio: "ignore" },
    );
  }

  /** A still, e.g. a headshot, a project cover or a producer logo. */
  photo(spec: PhotoSpec, thumb = false): GeneratedMedia {
    const key = this.keyFor(spec);
    const file = this.pathFor(key);
    const width = thumb ? THUMB_WIDTH : PHOTO_WIDTH;
    const height = thumb
      ? Math.round((THUMB_WIDTH * PHOTO_HEIGHT) / PHOTO_WIDTH)
      : PHOTO_HEIGHT;
    if (this.enabled && (this.force || !existsSync(file))) {
      this.drawStill(file, spec, width, height);
    }
    return {
      key,
      url: this.urlFor(key),
      sizeBytes: this.sizeOf(file),
      mimeType: "image/jpeg",
      durationMs: null,
    };
  }

  /** A short clip: a generated slide encoded with a slow push-in. */
  video(spec: PhotoSpec): GeneratedMedia {
    const key = this.keyFor(spec, "mp4");
    const file = this.pathFor(key);
    if (this.enabled && (this.force || !existsSync(file))) {
      const slide = join(
        DEV_STORAGE_DIR,
        `.slide-${spec.ownerId}-${spec.name}.png`,
      );
      this.drawStill(slide, spec, VIDEO_WIDTH, VIDEO_HEIGHT);
      execFileSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-loop",
          "1",
          "-i",
          slide,
          "-t",
          String(VIDEO_SECONDS),
          "-r",
          "24",
          "-vf",
          `scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT},zoompan=z='min(zoom+0.0012,1.12)':d=${VIDEO_SECONDS * 24}:s=${VIDEO_WIDTH}x${VIDEO_HEIGHT}`,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-movflags",
          "+faststart",
          "-y",
          file,
        ],
        { stdio: "ignore" },
      );
      try {
        unlinkSync(slide);
      } catch {
        /* best effort */
      }
    }
    return {
      key,
      url: this.urlFor(key),
      sizeBytes: this.sizeOf(file),
      mimeType: "video/mp4",
      durationMs: VIDEO_SECONDS * 1000,
    };
  }

  /** A voice sample: a short tone, enough for the player to have something to play. */
  audio(spec: PhotoSpec, toneHz: number): GeneratedMedia {
    const key = this.keyFor(spec, "m4a");
    const file = this.pathFor(key);
    if (this.enabled && (this.force || !existsSync(file))) {
      execFileSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=${toneHz}:duration=${AUDIO_SECONDS}`,
          "-af",
          "volume=0.15,afade=t=in:d=0.5,afade=t=out:st=" +
            (AUDIO_SECONDS - 0.5) +
            ":d=0.5",
          "-c:a",
          "aac",
          "-b:a",
          "64k",
          "-y",
          file,
        ],
        { stdio: "ignore" },
      );
    }
    return {
      key,
      url: this.urlFor(key),
      sizeBytes: this.sizeOf(file),
      mimeType: "audio/mp4",
      durationMs: AUDIO_SECONDS * 1000,
    };
  }

  private keyFor(spec: PhotoSpec, extension = "jpg"): string {
    if (spec.keyOverride) return spec.keyOverride;
    const owner =
      spec.segment === "cover"
        ? "project"
        : spec.segment === "logo"
          ? "producer"
          : "talent";
    return `${owner}/${spec.ownerId}/${spec.segment}/${spec.name}.${extension}`;
  }

  private sizeOf(file: string): number | null {
    try {
      const size = statSync(file).size;
      return size > 0 ? size : null;
    } catch {
      // No bytes on disk (drawing tools missing) — leave the column null rather
      // than claim a size the file does not have.
      return null;
    }
  }
}
