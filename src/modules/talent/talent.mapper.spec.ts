import type { MediaAsset } from '@prisma/client';

import { toTalentPublicView, type TalentWithMedia } from './talent.mapper';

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
