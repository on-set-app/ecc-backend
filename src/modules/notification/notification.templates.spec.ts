import {
  coerceLocale,
  renderNotification,
} from './notification.templates';

// =============================================================================
// Template rendering — pure functions, easy to unit-test.
// Covers: token substitution, locale fallback, reason variant.
// =============================================================================

describe('renderNotification', () => {
  it('renders the BOOKING_ISSUED template in English with all tokens', () => {
    const result = renderNotification('BOOKING_ISSUED', 'en', {
      role: 'Lead Actor',
      project: 'Cairo Nights',
      producer: 'Mizan Studios',
    });
    expect(result.title).toBe('New booking offer');
    expect(result.body).toContain('Lead Actor');
    expect(result.body).toContain('Cairo Nights');
    expect(result.body).toContain('Mizan Studios');
  });

  it('renders the same notification in Arabic', () => {
    const result = renderNotification('BOOKING_ISSUED', 'ar', {
      role: 'دور البطولة',
      project: 'ليالي القاهرة',
      producer: 'استوديو ميزان',
    });
    expect(result.title).toBe('عرض حجز جديد');
    expect(result.body).toContain('دور البطولة');
    expect(result.body).toContain('ليالي القاهرة');
    expect(result.body).toContain('استوديو ميزان');
  });

  it('uses the bodyWithReason variant when reason is present (BOOKING_DECLINED)', () => {
    const withReason = renderNotification('BOOKING_DECLINED', 'en', {
      role: 'Extra',
      talent: 'Mario',
      reason: 'schedule conflict',
    });
    expect(withReason.body).toContain('schedule conflict');
    const withoutReason = renderNotification('BOOKING_DECLINED', 'en', {
      role: 'Extra',
      talent: 'Mario',
    });
    expect(withoutReason.body).not.toContain('Reason');
    expect(withoutReason.body).not.toContain('schedule');
  });

  it('uses the bodyWithReason variant for BOOKING_CANCELLED with reason', () => {
    const result = renderNotification('BOOKING_CANCELLED', 'en', {
      role: 'Extra',
      project: 'Test',
      producer: 'Mizan',
      reason: 'budget cut',
    });
    expect(result.body).toContain('budget cut');
  });

  it('replaces missing tokens with empty strings (no leaking placeholders)', () => {
    const result = renderNotification('APPLICATION_SHORTLISTED', 'en', {
      role: 'Lead',
      // producer/project missing
    });
    // Should NOT contain literal "{producer}" or "{project}"
    expect(result.body).not.toMatch(/\{[a-z]+\}/);
  });
});

describe('coerceLocale', () => {
  it('returns the locale verbatim when supported', () => {
    expect(coerceLocale('en')).toBe('en');
    expect(coerceLocale('ar')).toBe('ar');
  });

  it('falls back to en for unsupported / null / undefined', () => {
    expect(coerceLocale('fr')).toBe('en');
    expect(coerceLocale(null)).toBe('en');
    expect(coerceLocale(undefined)).toBe('en');
    expect(coerceLocale('')).toBe('en');
  });
});
