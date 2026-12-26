// Live voice (AL-428): split the reply into what has been spoken, the sentence being spoken now and
// what is still to come, so the screen can follow the voice instead of the (much faster) text stream.

export interface ReplyParts {
  before: string;
  current: string;
  after: string;
  /** Where `current` starts in the reply. */
  start: number;
}

/**
 * Find `sentence` in `reply`, searching from `from` first (the previous sentence's position), so a
 * sentence that appears twice is found in reading order. Falls back to the whole reply and then to
 * the sentence's first words (the final, citation-checked reply can differ slightly from the
 * streamed one). Returns null when the sentence is not in the reply.
 */
export function locateSpoken(reply: string, sentence: string, from = 0): ReplyParts | null {
  const needle = sentence.trim();
  if (!reply || !needle) return null;
  let start = reply.indexOf(needle, Math.max(0, Math.min(from, reply.length)));
  if (start < 0) start = reply.indexOf(needle);
  let length = needle.length;
  if (start < 0) {
    const head = needle.slice(0, 40).trim();
    if (head.length < 12) return null;
    start = reply.indexOf(head, Math.max(0, Math.min(from, reply.length)));
    if (start < 0) start = reply.indexOf(head);
    if (start < 0) return null;
    length = Math.min(needle.length, reply.length - start);
  }
  return {
    before: reply.slice(0, start),
    current: reply.slice(start, start + length),
    after: reply.slice(start + length),
    start,
  };
}

/** Keys that never end the session: moving focus, modifiers, and Escape (the focus trap handles it). */
const KEEP_OPEN_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Escape', 'Fn']);

/**
 * Does this key press end live voice? Any key does, except focus and modifier keys, and Enter or
 * Space on a focused button (that presses the button, as keyboard users expect).
 */
export function keyEndsSession(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'target'>): boolean {
  if (event.repeat || KEEP_OPEN_KEYS.has(event.key)) return false;
  const target = event.target as Element | null;
  const onControl = Boolean(target && typeof target.closest === 'function' && target.closest('button, a[href], [role="button"]'));
  if (onControl && (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar')) return false;
  return true;
}
