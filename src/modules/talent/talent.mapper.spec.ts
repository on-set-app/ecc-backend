import type { MediaAsset } from '@prisma/client';

import {
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from './talent.mapper';

function image(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'm1',
    talentId: 't1',
    kind: 'IMAGE',
    url: 'https://media/headshot.jpg',
    thumbUrl: null,
    durationMs: null,
    sizeBytes: 1024,
    mimeType: 'image/jpeg',
    isPrimary: true,
    dialect: null,
    position: 0,
    createdAt: new Date('2026-04-18T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

function audio(dialect: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: `audio-${dialect}`,
    talentId: 't1',
    kind: 'AUDIO',
    url: `https://media/voice-${dialect.toLowerCase()}.mp3`,
    thumbUrl: null,
    durationMs: 12000,
    sizeBytes: 200_000,
    mimeType: 'audio/mpeg',
    isPrimary: false,
    dialect,
    position: 0,
    createdAt: new Date('2026-04-19T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

function talent(mediaAssets: MediaAsset[]): TalentWithMedia {
  return {
    id: 't1',
    userId: 'u1',
    displayName: 'Mario T',
    dob: new Date('1995-06-12T00:00:00Z'),
    gender: 'MALE',
    city: 'Cairo',
    governorate: 'Cairo',
    categories: ['ACTOR'],
    skills: [],
    languages: ['Arabic'],
    dialects: ['EGYPTIAN'],
    heightCm: null,
    bio: null,
    hideAge: false,
    isMinor: false,
    visibility: 'PUBLIC',
    locationPrecision: 'CITY',
    blockedProducers: [],
    completeness: 50,
    openToTravel: false,
    lastActiveAt: new Date('2026-05-01T00:00:00Z'),
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    mediaAssets,
  } as unknown as TalentWithMedia;
}

describe('toTalentPublicView — voiceSamples', () => {
  it('returns an empty array when there are no audio assets', () => {
    const view = toTalentPublicView(talent([image()]));
    expect(view.voiceSamples).toEqual([]);
    expect(view.primaryPhotoUrl).toBe('https://media/headshot.jpg');
  });

  it('exposes one VoiceSample per active dialect-tagged AUDIO asset', () => {
    const view = toTalentPublicView(
      talent([image(), audio('EGYPTIAN'), audio('LEVANTINE')]),
    );
    expect(view.voiceSamples).toHaveLength(2);
    const dialects = view.voiceSamples.map((s) => s.dialect).sort();
    expect(dialects).toEqual(['EGYPTIAN', 'LEVANTINE']);
    expect(view.voiceSamples[0]?.url).toMatch(/^https:\/\/media\/voice-/);
    expect(view.voiceSamples[0]?.durationMs).toBe(12000);
  });

  it('skips soft-deleted audio assets', () => {
    const view = toTalentPublicView(
      talent([
        audio('EGYPTIAN', { deletedAt: new Date('2026-04-30T00:00:00Z') }),
        audio('LEVANTINE'),
      ]),
    );
    expect(view.voiceSamples).toHaveLength(1);
    expect(view.voiceSamples[0]?.dialect).toBe('LEVANTINE');
  });

  it('skips audio assets with no dialect tag (legacy / mis-uploaded)', () => {
    const view = toTalentPublicView(
      talent([audio('EGYPTIAN', { dialect: null })]),
    );
    expect(view.voiceSamples).toEqual([]);
  });

  it('orders newest-first', () => {
    const view = toTalentPublicView(
      talent([
        audio('EGYPTIAN', { createdAt: new Date('2026-04-19T00:00:00Z') }),
        audio('LEVANTINE', { createdAt: new Date('2026-05-02T00:00:00Z') }),
      ]),
    );
    expect(view.voiceSamples[0]?.dialect).toBe('LEVANTINE'); // newer
    expect(view.voiceSamples[1]?.dialect).toBe('EGYPTIAN');
  });
});

describe('toTalentSearchRow', () => {
  it('returns the compact projection with privacy invariants applied', () => {
    const row = toTalentSearchRow(talent([image()]));
    // Strictly smaller than TalentPublicView — no bio / skills / dialects /
    // voiceSamples / completeness exposed in the search row.
    expect(row).not.toHaveProperty('bio');
    expect(row).not.toHaveProperty('skills');
    expect(row).not.toHaveProperty('dialects');
    expect(row).not.toHaveProperty('voiceSamples');
    expect(row).not.toHaveProperty('completeness');
    expect(row).toMatchObject({
      id: 't1',
      displayName: 'Mario T',
      categories: ['ACTOR'],
      governorate: 'Cairo',
      city: 'Cairo',
      primaryPhotoUrl: 'https://media/headshot.jpg',
      verified: false,
    });
    // lastActiveBucket comes from a date-relative helper; assert the shape
    // rather than the specific bucket so the test doesn't break with
    // each passing day.
    expect(['today', 'this_week', 'this_month', 'older']).toContain(
      row.lastActiveBucket,
    );
    expect(row.ageBucket).not.toBeNull();
  });

  it('masks city to null when locationPrecision = GOVERNORATE', () => {
    const t = talent([]);
    const masked = { ...t, locationPrecision: 'GOVERNORATE' as const };
    const row = toTalentSearchRow(masked as TalentWithMedia);
    expect(row.city).toBeNull();
    expect(row.governorate).toBe('Cairo');
  });

  it('nulls ageBucket when hideAge is true', () => {
    const t = talent([]);
    const hidden = { ...t, hideAge: true };
    const row = toTalentSearchRow(hidden as TalentWithMedia);
    expect(row.ageBucket).toBeNull();
  });

  it('nulls ageBucket when isMinor (consent-approved or not)', () => {
    const t = talent([]);
    const minor = { ...t, isMinor: true };
    const row = toTalentSearchRow(minor as TalentWithMedia);
    expect(row.ageBucket).toBeNull();
  });

  it('falls back to null primaryPhotoUrl when there is no primary IMAGE', () => {
    const row = toTalentSearchRow(talent([audio('EGYPTIAN')]));
    expect(row.primaryPhotoUrl).toBeNull();
  });

  it('respects the verified opt override', () => {
    const row = toTalentSearchRow(talent([image()]), { verified: true });
    expect(row.verified).toBe(true);
  });
});
