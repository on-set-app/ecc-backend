export interface CompletenessInput {
  readonly displayName?: string | null;
  readonly bio?: string | null;
  readonly categories?: readonly string[] | null;
  readonly skills?: readonly string[] | null;
  readonly languages?: readonly string[] | null;
  readonly heightCm?: number | null;
  readonly mediaCount: number;
  readonly primaryPhotoPresent: boolean;
}

interface Weight {
  readonly weight: number;
  readonly present: (input: CompletenessInput) => boolean;
}

const WEIGHTS: readonly Weight[] = [
  { weight: 15, present: (i) => !!i.displayName && i.displayName.trim().length >= 2 },
  { weight: 10, present: (i) => !!i.bio && i.bio.trim().length >= 20 },
  { weight: 10, present: (i) => (i.categories?.length ?? 0) > 0 },
  { weight: 10, present: (i) => (i.skills?.length ?? 0) >= 3 },
  { weight: 5, present: (i) => (i.languages?.length ?? 0) > 0 },
  { weight: 5, present: (i) => typeof i.heightCm === 'number' && i.heightCm > 0 },
  { weight: 20, present: (i) => i.primaryPhotoPresent },
  { weight: 25, present: (i) => i.mediaCount >= 3 },
];

export function computeCompleteness(input: CompletenessInput): number {
  const score = WEIGHTS.reduce((sum, w) => (w.present(input) ? sum + w.weight : sum), 0);
  return Math.min(100, Math.max(0, score));
}
