import { computeCompleteness } from './completeness';

describe('computeCompleteness', () => {
  it('returns 0 for an empty profile', () => {
    expect(
      computeCompleteness({ mediaCount: 0, primaryPhotoPresent: false }),
    ).toBe(0);
  });

  it('returns 100 for a fully populated profile', () => {
    expect(
      computeCompleteness({
        displayName: 'Layla Hassan',
        bio: 'Cairo-based actor with 6 years of stage experience.',
        categories: ['ACTOR'],
        skills: ['improv', 'singing', 'horseback'],
        languages: ['ar', 'en'],
        heightCm: 168,
        mediaCount: 5,
        primaryPhotoPresent: true,
      }),
    ).toBe(100);
  });

  it('scales with presence of fields', () => {
    const score = computeCompleteness({
      displayName: 'x',
      bio: 'short',
      categories: ['ACTOR'],
      skills: ['a'],
      languages: [],
      heightCm: null,
      mediaCount: 0,
      primaryPhotoPresent: false,
    });
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(100);
  });
});
