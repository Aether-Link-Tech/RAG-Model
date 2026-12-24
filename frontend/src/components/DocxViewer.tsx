// Shows a Word (.docx) file in the browser and highlights a cited passage.
// A .docx file is a zip with the text in word/document.xml. We read it with the
// browser's own unzip (DecompressionStream) and build plain React elements, so
// no extra library is needed and no HTML from the file is ever injected.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { locateInPieces, type TextRange } from '../utils/passage';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
}

type Block =
  | { kind: 'p' | 'h1' | 'h2' | 'h3' | 'li'; runs: Run[] }
  | { kind: 'table'; rows: Block[][][] };

export interface DocxPassage {
  text: string;
  highlight?: string | null;
}

interface DocxViewerProps {
  data: ArrayBuffer;
  filename: string;
  passage?: DocxPassage | null;
  onPassageResult?: (found: boolean) => void;
}

// ---- reading the zip ---------------------------------------------------------

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Return the text of one file inside a zip, or null if it is not there. */
export async function readZipText(buffer: ArrayBuffer, wanted: string): Promise<string | null> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder();
  let end = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  for (let n = 0; n < count && pos + 46 <= buffer.byteLength; n += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) return null;
    const method = view.getUint16(pos + 10, true);
    const size = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
    if (name === wanted) {
      const localName = view.getUint16(localOffset + 26, true);
      const localExtra = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localName + localExtra;
      const raw = bytes.subarray(start, start + size);
      if (method === 0) return decoder.decode(raw);
      if (method === 8) return decoder.decode(await inflateRaw(raw));
      return null;
    }
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

// ---- reading the Word XML ----------------------------------------------------

function isOn(el: Element | null): boolean {
  if (!el) return false;
  const val = el.getAttributeNS(W, 'val') ?? el.getAttribute('w:val');
  return val !== '0' && val !== 'false';
}

function readParagraph(p: Element): Block {
  const style =
    p.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttributeNS(W, 'val') ??
    p.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttribute('w:val') ??
    '';
  const runs: Run[] = [];
  for (const r of Array.from(p.getElementsByTagNameNS(W, 'r'))) {
    const props = r.getElementsByTagNameNS(W, 'rPr')[0] ?? null;
    const bold = isOn(props?.getElementsByTagNameNS(W, 'b')[0] ?? null);
    const italic = isOn(props?.getElementsByTagNameNS(W, 'i')[0] ?? null);
    let text = '';
    for (const child of Array.from(r.childNodes)) {
      if (!(child instanceof Element) || child.namespaceURI !== W) continue;
      if (child.localName === 't') text += child.textContent ?? '';
      else if (child.localName === 'tab') text += '\t';
      else if (child.localName === 'br' || child.localName === 'cr') text += '\n';
    }
    if (text) runs.push({ text, bold, italic });
  }
  const lower = style.toLowerCase();
  const kind =
    lower === 'title' || lower === 'heading1'
      ? 'h1'
      : lower === 'heading2'
        ? 'h2'
        : lower.startsWith('heading')
          ? 'h3'
          : p.getElementsByTagNameNS(W, 'numPr').length > 0
            ? 'li'
            : 'p';
  return { kind, runs };
}

function readBlocks(parent: Element): Block[] {
  const blocks: Block[] = [];
  for (const child of Array.from(parent.children)) {
    if (child.namespaceURI !== W) continue;
    if (child.localName === 'p') blocks.push(readParagraph(child));
    else if (child.localName === 'tbl') {
      const rows = Array.from(child.children)
        .filter((el) => el.localName === 'tr')
        .map((tr) =>
          Array.from(tr.children)
            .filter((el) => el.localName === 'tc')
            .map((tc) => readBlocks(tc)),
        );
      blocks.push({ kind: 'table', rows });
    } else if (child.localName === 'sdt') {
      const content = child.getElementsByTagNameNS(W, 'sdtContent')[0];
      if (content) blocks.push(...readBlocks(content));
    }
  }
  return blocks;
}

export async function parseDocx(buffer: ArrayBuffer): Promise<Block[]> {
  const xml = await readZipText(buffer, 'word/document.xml');
  if (!xml) throw new Error('This Word file could not be read.');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('This Word file has no readable text.');
  return readBlocks(body);
}

// ---- highlighting ------------------------------------------------------------

function collectRuns(blocks: Block[], out: Run[] = []): Run[] {
  for (const block of blocks) {
    if (block.kind === 'table') block.rows.forEach((row) => row.forEach((cell) => collectRuns(cell, out)));
    else out.push(...block.runs);
  }
  return out;
}

function splitRun(text: string, soft?: TextRange, strong?: TextRange): ReactNode[] {
  const cuts = new Set<number>([0, text.length]);
  [soft, strong].forEach((r) => {
    if (r) {
      cuts.add(r.start);
      cuts.add(r.end);
    }
  });
  const points = [...cuts].sort((a, b) => a - b);
  const nodes: ReactNode[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (b <= a) continue;
    const piece = text.slice(a, b);
    const inStrong = strong && a >= strong.start && b <= strong.end;
    const inSoft = soft && a >= soft.start && b <= soft.end;
    if (inStrong || inSoft) {
      nodes.push(
        <mark key={a} className={`source-mark${inStrong ? ' source-mark--key' : ''}`} data-source-mark="true">
          {piece}
        </mark>,
      );
    } else nodes.push(piece);
  }
  return nodes;
}

export default function DocxViewer({ data, filename, passage, onPassageResult }: DocxViewerProps) {
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setBlocks(null);
    setError(null);
    parseDocx(data)
      .then((parsed) => !cancelled && setBlocks(parsed))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Could not read this file.'));
    return () => {
      cancelled = true;
    };
  }, [data]);

  // Work out which part of each run is cited.
  const marks = useMemo(() => {
    if (!blocks || !passage) return null;
    const runs = collectRuns(blocks);
    const pieces = runs.map((r) => r.text);
    const soft = locateInPieces(pieces, passage.text);
    const strong = passage.highlight ? locateInPieces(pieces, passage.highlight) : null;
    return { runs, soft: soft?.ranges, strong: strong?.ranges };
  }, [blocks, passage]);

  useEffect(() => {
    if (!blocks || !passage) return;
    const found = Boolean(marks?.soft || marks?.strong);
    onPassageResult?.(found);
    if (found) {
      const first = bodyRef.current?.querySelector<HTMLElement>('[data-source-mark="true"]');
      first?.scrollIntoView?.({ block: 'center' });
    }
    // Report once per file and passage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, marks]);

  if (error) return <div className="doc-viewer__state doc-viewer__state--error">{error}</div>;
  if (!blocks) return <div className="doc-viewer__state">Opening {filename}…</div>;

  let runIndex = 0;
  const renderRuns = (runs: Run[]) =>
    runs.map((run) => {
      const index = runIndex;
      runIndex += 1;
      const content = splitRun(run.text, marks?.soft?.get(index), marks?.strong?.get(index));
      const styled = run.bold ? <strong>{content}</strong> : <>{content}</>;
      return <span key={index}>{run.italic ? <em>{styled}</em> : styled}</span>;
    });

  const renderBlocks = (list: Block[]): ReactNode =>
    list.map((block, i) => {
      if (block.kind === 'table') {
        return (
          <table key={i} className="docx-view__table">
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{renderBlocks(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      const Tag = block.kind === 'li' ? 'p' : block.kind;
      return (
        <Tag key={i} className={block.kind === 'li' ? 'docx-view__li' : undefined}>
          {block.runs.length ? renderRuns(block.runs) : '\u00a0'}
        </Tag>
      );
    });

  return (
    <div className="docx-view" ref={bodyRef} data-testid="docx-viewer">
      <article className="docx-view__page">{renderBlocks(blocks)}</article>
    </div>
  );
}
