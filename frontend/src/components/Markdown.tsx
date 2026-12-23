import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

export interface MarkdownProps {
  content: string;
  renderCitation?: (marker: number) => ReactNode;
  className?: string;
}

function CodeBlock({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in non-secure/test environments
    }
  };

  return (
    <div
      style={{
        margin: '10px 0',
        borderRadius: 10,
        border: '1px solid var(--ws-border)',
        background: 'var(--ws-surface-2)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          borderBottom: '1px solid var(--ws-border)',
          fontSize: 11.5,
          color: 'var(--ws-muted)',
        }}
      >
        <span>{language || 'code'}</span>
        <button
          type="button"
          className="ws-icon-btn"
          title={copied ? 'Copied' : 'Copy code'}
          aria-label={copied ? 'Copied' : 'Copy code'}
          onClick={() => void handleCopy()}
          style={{ width: 24, height: 24 }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: '12px 14px',
          overflowX: 'auto',
          fontSize: 13,
          lineHeight: 1.55,
          color: 'var(--ws-text)',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) return true;
  try {
    const url = new URL(trimmed, 'https://example.invalid');
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function renderInline(
  text: string,
  renderCitation?: (marker: number) => ReactNode,
): ReactNode[] {
  const pattern = /(\[\d+\]|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  const tokens = text.split(pattern);

  return tokens.map((tok, idx) => {
    if (!tok) return null;

    const citeMatch = /^\[(\d+)\]$/.exec(tok);
    if (citeMatch) {
      const marker = Number(citeMatch[1]);
      if (renderCitation) {
        const rendered = renderCitation(marker);
        if (rendered !== null && rendered !== undefined) {
          return <Fragment key={idx}>{rendered}</Fragment>;
        }
      }
      return <Fragment key={idx}>{tok}</Fragment>;
    }

    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={idx}
          style={{
            padding: '1px 5px',
            borderRadius: 5,
            background: 'var(--ws-surface-2)',
            border: '1px solid var(--ws-border)',
            color: 'var(--ws-text)',
            fontSize: '0.86em',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          }}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }

    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={idx} style={{ fontWeight: 600, color: 'var(--ws-text)' }}>
          {renderInline(tok.slice(2, -2), renderCitation)}
        </strong>
      );
    }

    if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      return <em key={idx}>{renderInline(tok.slice(1, -1), renderCitation)}</em>;
    }

    const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      if (!isSafeHref(href)) {
        return <Fragment key={idx}>{label}</Fragment>;
      }
      return (
        <a
          key={idx}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--ws-violet)', textDecoration: 'underline' }}
        >
          {label}
        </a>
      );
    }

    return <Fragment key={idx}>{tok}</Fragment>;
  });
}

function isTableRow(line: string): boolean {
  return line.includes('|') && line.trim().length > 1;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function tableCellStyle(header: boolean): CSSProperties {
  return {
    border: '1px solid var(--ws-border)',
    padding: '6px 10px',
    textAlign: 'start',
    verticalAlign: 'top',
    background: header ? 'var(--ws-surface-2)' : 'transparent',
    fontWeight: header ? 600 : 400,
    color: 'var(--ws-text)',
  };
}

function renderTextBlocks(
  block: string,
  keyPrefix: string,
  renderCitation?: (marker: number) => ReactNode,
): ReactNode[] {
  const lines = block.split('\n');
  const nodes: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      const sizes = [20, 17, 15.5, 14.5];
      const HeadingTag = `h${level}` as const;
      nodes.push(
        <HeadingTag
          key={`${keyPrefix}-h-${i}`}
          dir="auto"
          style={{
            fontSize: sizes[level - 1] ?? 14.5,
            fontWeight: 600,
            color: 'var(--ws-text)',
            margin: '10px 0 4px',
            lineHeight: 1.35,
          }}
        >
          {renderInline(headingMatch[2], renderCitation)}
        </HeadingTag>,
      );
      i += 1;
      continue;
    }

    // Blockquotes
    if (line.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith('> ')) {
        quoteLines.push(lines[i].slice(2));
        i += 1;
      }
      nodes.push(
        <blockquote
          key={`${keyPrefix}-bq-${i}`}
          dir="auto"
          style={{
            margin: '8px 0',
            padding: '4px 12px',
            borderInlineStart: '3px solid var(--ws-violet)',
            color: 'var(--ws-text-secondary)',
          }}
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInline(ql, renderCitation)}</div>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list (including indented sub-bullets)
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      nodes.push(
        <ul
          key={`${keyPrefix}-ul-${i}`}
          dir="auto"
          style={{ margin: '6px 0', paddingInlineStart: 20, listStyleType: 'disc' }}
        >
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: 3 }}>
              {renderInline(item, renderCitation)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list (including indented items)
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      nodes.push(
        <ol
          key={`${keyPrefix}-ol-${i}`}
          dir="auto"
          style={{ margin: '6px 0', paddingInlineStart: 20, listStyleType: 'decimal' }}
        >
          {items.map((item, idx) => (
            <li key={idx} style={{ marginBottom: 3 }}>
              {renderInline(item, renderCitation)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // GFM table: a header row, a |---|---| separator row, then body rows
    if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      nodes.push(
        <div key={`${keyPrefix}-tbl-${i}`} style={{ overflowX: 'auto', margin: '8px 0' }}>
          <table dir="auto" style={{ borderCollapse: 'collapse', width: '100%', fontSize: 14 }}>
            <thead>
              <tr>
                {header.map((cell, c) => (
                  <th key={c} style={tableCellStyle(true)}>
                    {renderInline(cell, renderCitation)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {header.map((_, c) => (
                    <td key={c} style={tableCellStyle(false)}>
                      {renderInline(row[c] ?? '', renderCitation)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].startsWith('> ') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    nodes.push(
      <p key={`${keyPrefix}-p-${i}`} dir="auto" style={{ margin: '0 0 8px' }}>
        {paraLines.map((pl, pIdx) => (
          <Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInline(pl, renderCitation)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return nodes;
}

export function Markdown({ content, renderCitation, className }: MarkdownProps) {
  const segments = content.split(/(```[\s\S]*?(?:```|$))/g);

  return (
    <div className={`ws-markdown ${className ?? ''}`.trim()} style={{ color: 'var(--ws-text)' }}>
      {segments.map((seg, idx) => {
        if (seg.startsWith('```') && seg.length >= 3) {
          const inner = seg.endsWith('```') && seg.length >= 6 ? seg.slice(3, -3) : seg.slice(3);
          const firstNewline = inner.indexOf('\n');
          const language = firstNewline >= 0 ? inner.slice(0, firstNewline).trim() : undefined;
          const code = firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;
          return <CodeBlock key={`cb-${idx}`} code={code.replace(/\n$/, '')} language={language} />;
        }
        return <Fragment key={`tb-${idx}`}>{renderTextBlocks(seg, `tb-${idx}`, renderCitation)}</Fragment>;
      })}
    </div>
  );
}
