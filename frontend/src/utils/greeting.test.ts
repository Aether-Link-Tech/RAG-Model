import { describe, expect, it } from 'vitest';
import { displayNameOf, greetingFor, partOfDay } from './greeting';

const at = (hour: number) => new Date(2026, 11, 25, hour, 30);

describe('greeting', () => {
  it('follows the time of day', () => {
    expect([4, 5, 12, 17, 22].map((h) => partOfDay(at(h)))).toEqual([
      'night',
      'morning',
      'afternoon',
      'evening',
      'night',
    ]);
    expect(greetingFor('Sara', at(9), 0)).toBe('Good morning, Sara');
    expect(greetingFor('Sara', at(2), 0)).toBe('Up late, Sara?');
  });

  it('reads well without a name', () => {
    expect(greetingFor('', at(9), 0)).toBe('Good morning');
    expect(greetingFor('', at(2), 0)).toBe('Up late?');
  });

  it('uses the full name first, then a name made from the email', () => {
    expect(displayNameOf({ full_name: ' Sara Khan ', email: 'x@example.com' })).toBe('Sara Khan');
    expect(displayNameOf({ full_name: null, email: 'sara.khan92@example.com' })).toBe('Sara Khan');
    expect(displayNameOf(null)).toBe('');
  });
});
