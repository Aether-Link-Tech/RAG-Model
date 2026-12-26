import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';

export interface XlsxViewerProps {
  data: ArrayBuffer;
  filename: string;
}

export default function XlsxViewer({ data }: XlsxViewerProps) {
  const { sheetNames, sheets, error } = useMemo(() => {
    try {
      const workbook = XLSX.read(data, { type: 'array' });
      const parsed: Record<string, string[][]> = {};
      for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name];
        const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
          header: 1,
          defval: '',
          raw: false,
        });
        parsed[name] = rows as string[][];
      }
      return { sheetNames: workbook.SheetNames, sheets: parsed, error: null };
    } catch (err) {
      return {
        sheetNames: [] as string[],
        sheets: {} as Record<string, string[][]>,
        error: err instanceof Error ? err.message : 'Failed to parse spreadsheet.',
      };
    }
  }, [data]);

  const [activeSheet, setActiveSheet] = useState<string>(() => sheetNames[0] ?? '');
  const currentSheet = sheetNames.includes(activeSheet) ? activeSheet : sheetNames[0] ?? '';
  const rows = currentSheet ? sheets[currentSheet] ?? [] : [];

  if (error) {
    return (
      <div className="doc-viewer__state doc-viewer__state--error" role="alert">
        <p>{error}</p>
      </div>
    );
  }

  if (sheetNames.length === 0) {
    return (
      <div className="doc-viewer__state" data-testid="xlsx-preview">
        <p>This workbook has no sheets.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-background text-foreground" data-testid="xlsx-preview">
      {sheetNames.length > 1 && (
        <div className="flex items-center gap-1.5 border-b border-border bg-card px-4 py-2 overflow-x-auto">
          {sheetNames.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setActiveSheet(name)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                name === currentSheet
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-auto p-4">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Empty sheet.</p>
        ) : (
          <table className="w-full border-collapse text-xs">
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx === 0 ? 'bg-muted/60 font-semibold' : 'hover:bg-muted/30'}>
                  <td className="border border-border px-2 py-1 text-muted-foreground select-none w-10 text-right">
                    {rIdx + 1}
                  </td>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="border border-border px-2.5 py-1.5 whitespace-pre-wrap">
                      {String(cell ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
