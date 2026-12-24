// Finds a cited passage inside a document's text so the viewer can highlight it.
// The text inside a file rarely matches the stored chunk exactly (line breaks,
// hyphens, spacing, PDF text pieces), so matching ignores case, spacing and
// punctuation, and falls back to matching the start and end of the passage.

export interface TextRange {
  start: number;
  end: number;
}

interface Normalized {
  text: string;
  /** For each character of `text`, its index in the original string. */
  map: number[];
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Lowercase, keep letters and digits, turn everything else into single spaces. */
export function normalizeWithMap(raw: string): Normalized {
  const out: string[] = [];
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (WORD_CHAR.test(ch)) {
      if (pendingSpace && out.length > 0) {
        out.push(' ');
        map.push(i);
      }
      pendingSpace = false;
      const lower = ch.toLowerCase();
      for (const piece of lower) {
        out.push(piece);
        map.push(i);
      }
    } else {
      pendingSpace = true;
    }
  }
  return { text: out.join(''), map };
}

/** Cleans chunk text the same way the sources list shows it (drops markdown headers and icon glyphs). */
export function cleanPassage(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/\s*##+\s*/g, ' ')
    .replace(/[\uE000-\uF8FF]+/g, ' ')
    .trim();
}

function findWords(hay: string, words: string[], from: number, size: number, tries: number): TextRange | null {
  for (let shift = 0; shift <= Math.min(tries, words.length - size); shift += 1) {
    const anchor = words.slice(shift, shift + size).join(' ');
    if (anchor.length < 12) continue;
    const at = hay.indexOf(anchor, from);
    if (at >= 0) return { start: at, end: at + anchor.length };
  }
  return null;
}

/** Locate a normalized needle in a normalized haystack: exact, else by its start and end words. */
export function locateNormalized(hay: string, needle: string): TextRange | null {
  if (!needle || !hay) return null;
  const exact = hay.indexOf(needle);
  if (exact >= 0) return { start: exact, end: exact + needle.length };

  const words = needle.split(' ').filter(Boolean);
  if (words.length < 3) return null;
  let head: TextRange | null = null;
  for (const size of [8, 6, 4]) {
    if (words.length >= size && (head = findWords(hay, words, 0, size, 24))) break;
  }
  if (!head) return null;
  // Look for the end of the passage after its start, not too far away.
  const reversed = [...words].reverse();
  const limit = head.start + needle.length * 2 + 200;
  for (const size of [8, 6, 4]) {
    if (words.length < size) continue;
    for (let shift = 0; shift <= Math.min(24, words.length - size); shift += 1) {
      const anchor = reversed
        .slice(shift, shift + size)
        .reverse()
        .join(' ');
      if (anchor.length < 12) continue;
      const at = hay.indexOf(anchor, head.end);
      if (at >= 0 && at <= limit) return { start: head.start, end: at + anchor.length };
    }
  }
  // Only the start was found: highlight about as much text as the passage has.
  return { start: head.start, end: Math.min(hay.length, head.start + needle.length) };
}

/** Find `passage` inside `raw` and return the range in `raw`'s own indices. */
export function locatePassage(raw: string, passage: string): TextRange | null {
  const hay = normalizeWithMap(raw);
  const needle = normalizeWithMap(cleanPassage(passage)).text;
  const found = locateNormalized(hay.text, needle);
  if (!found || found.end <= found.start) return null;
  return { start: hay.map[found.start], end: hay.map[found.end - 1] + 1 };
}

export interface PieceRanges {
  /** Range inside each piece that belongs to the passage (piece index -> range). */
  ranges: Map<number, TextRange>;
}

/**
 * Find `passage` across several text pieces read in order (PDF text spans,
 * text nodes of a Word document). Returns the part of each piece it covers.
 */
export function locateInPieces(pieces: string[], passage: string): PieceRanges | null {
  const offsets: number[] = [];
  let joined = '';
  pieces.forEach((piece, index) => {
    if (index > 0) joined += ' ';
    offsets.push(joined.length);
    joined += piece;
  });
  const found = locatePassage(joined, passage);
  if (!found) return null;
  const ranges = new Map<number, TextRange>();
  pieces.forEach((piece, index) => {
    const start = offsets[index];
    const end = start + piece.length;
    if (end <= found.start || start >= found.end) return;
    ranges.set(index, {
      start: Math.max(0, found.start - start),
      end: Math.min(piece.length, found.end - start),
    });
  });
  return ranges.size ? { ranges } : null;
}
