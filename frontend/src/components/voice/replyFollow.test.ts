import { describe, expect, it } from 'vitest';
import { keyEndsSession, locateSpoken } from './replyFollow';

describe('locateSpoken', () => {
  const reply = 'Yes. The policy covers flights. The policy covers hotels too. That is all.';

  it('splits the reply around the spoken sentence', () => {
    expect(locateSpoken(reply, 'The policy covers flights.')).toEqual({
      before: 'Yes. ',
      current: 'The policy covers flights.',
      after: ' The policy covers hotels too. That is all.',
      start: 5,
    });
  });

  it('finds a repeated sentence in reading order from the previous position', () => {
    const twice = 'Check the date. Then pay. Check the date.';
    expect(locateSpoken(twice, 'Check the date.', 0)?.start).toBe(0);
    expect(locateSpoken(twice, 'Check the date.', 1)?.start).toBe(26);
  });

  it('falls back to the first words when the final reply differs slightly', () => {
    const final = 'The total cost of the trip is 450 euros [1] including taxes.';
    const parts = locateSpoken(final, 'The total cost of the trip is 450 euros including taxes.');
    expect(parts?.start).toBe(0);
    expect(parts?.current.startsWith('The total cost of the trip')).toBe(true);
  });

  it('returns null when there is nothing to find', () => {
    expect(locateSpoken('', 'Hello there.')).toBeNull();
    expect(locateSpoken(reply, '')).toBeNull();
    expect(locateSpoken(reply, 'Something else entirely, not in the reply.')).toBeNull();
  });
});

describe('keyEndsSession', () => {
  const button = document.createElement('button');
  const body = document.body;

  it('ends on ordinary keys', () => {
    for (const key of ['a', 'Enter', ' ', 'ArrowDown', 'End', '5']) {
      expect(keyEndsSession({ key, repeat: false, target: body })).toBe(true);
    }
  });

  it('keeps going for focus and modifier keys, held keys and Escape (handled elsewhere)', () => {
    for (const key of ['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Escape']) {
      expect(keyEndsSession({ key, repeat: false, target: body })).toBe(false);
    }
    expect(keyEndsSession({ key: 'a', repeat: true, target: body })).toBe(false);
  });

  it('Enter or Space on a button presses it instead', () => {
    expect(keyEndsSession({ key: 'Enter', repeat: false, target: button })).toBe(false);
    expect(keyEndsSession({ key: ' ', repeat: false, target: button })).toBe(false);
    expect(keyEndsSession({ key: 'x', repeat: false, target: button })).toBe(true);
  });
});
