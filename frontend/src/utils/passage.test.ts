import { describe, expect, it } from 'vitest';
import { cleanPassage, locateInPieces, locatePassage } from './passage';

describe('locatePassage', () => {
  const page =
    'Annual Leave Policy\nFull-time staff receive 20 days of\npaid leave per year. Part-time staff receive leave pro rata.\nSick leave is separate.';

  it('finds a passage even when line breaks, case and punctuation differ', () => {
    const range = locatePassage(page, 'full time staff receive 20 days of paid leave per year.');
    expect(range).not.toBeNull();
    expect(page.slice(range!.start, range!.end)).toBe('Full-time staff receive 20 days of\npaid leave per year');
  });

  it('falls back to the start and end of a long passage when the middle differs', () => {
    const passage =
      'Full-time staff receive 20 days of paid leave per year. Part time workers get leave pro rata. Sick leave is separate.';
    const range = locatePassage(page, passage);
    expect(range).not.toBeNull();
    expect(page.slice(range!.start, range!.end)).toContain('Full-time staff');
    expect(page.slice(range!.start, range!.end)).toContain('Sick leave is separate');
  });

  it('returns null when the passage is not in the text', () => {
    expect(locatePassage(page, 'The office is closed on public holidays and weekends.')).toBeNull();
  });

  it('ignores markdown headers in stored chunks', () => {
    expect(cleanPassage('## Leave\nFull-time staff')).toBe('Leave\nFull-time staff');
  });
});

describe('locateInPieces', () => {
  it('maps the passage back to the PDF text pieces it covers', () => {
    const pieces = ['Annual Leave Policy', 'Full-time staff receive 20 days', 'of paid leave per year.', 'Sick leave'];
    const found = locateInPieces(pieces, 'staff receive 20 days of paid leave');
    expect(found).not.toBeNull();
    expect([...found!.ranges.keys()]).toEqual([1, 2]);
    expect(pieces[1].slice(found!.ranges.get(1)!.start)).toBe('staff receive 20 days');
  });
});
