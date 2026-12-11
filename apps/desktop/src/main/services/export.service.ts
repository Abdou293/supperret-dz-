import { AppError, escapeHtml, toCsv, type ExportFormat, type ExportTable } from '@grocerypos/shared';
import { writeXlsx } from '../files/xlsx.js';

const MAX_ROWS = 50_000;
const MAX_COLS = 30;

/** The renderer is trusted for translated text only: shape and size are checked here. */
export function validateTable(t: ExportTable): void {
  const ok =
    typeof t.title === 'string' &&
    typeof t.subtitle === 'string' &&
    Array.isArray(t.columns) && t.columns.length > 0 && t.columns.length <= MAX_COLS &&
    Array.isArray(t.rows) && t.rows.length <= MAX_ROWS &&
    t.rows.every((r) => Array.isArray(r) && r.length === t.columns.length && r.every((c) => typeof c.d === 'string' && (c.v === null || typeof c.v === 'string' || typeof c.v === 'number'))) &&
    (t.footer === null || (Array.isArray(t.footer) && t.footer.length === t.columns.length));
  if (!ok) throw new AppError('VALIDATION', 'bad export table', { messageKey: 'validation.invalid' });
}

export function tableToRows(t: ExportTable): (string | number | null)[][] {
  const rows: (string | number | null)[][] = [t.columns.map((c) => c.label)];
  for (const r of t.rows) rows.push(r.map((c) => c.v));
  if (t.footer !== null) rows.push(t.footer.map((c) => c.v));
  return rows;
}

export function tableToXlsx(t: ExportTable): Uint8Array {
  return writeXlsx(tableToRows(t), { sheetName: t.title.slice(0, 28) || 'report', rtl: t.rtl, header: true });
}

export function tableToCsvBytes(t: ExportTable): Uint8Array {
  return new TextEncoder().encode(toCsv(tableToRows(t)));
}

/** A4 report page. Every string is escaped; no script, no remote resources. */
export function tableToHtml(t: ExportTable): string {
  const dir = t.rtl ? 'rtl' : 'ltr';
  const head = t.columns.map((c) => `<th class="${c.numeric ? 'n' : ''}">${escapeHtml(c.label)}</th>`).join('');
  const row = (cells: ExportTable['rows'][number], cls = ''): string =>
    `<tr class="${cls}">${cells.map((c, i) => `<td class="${t.columns[i]?.numeric === true ? 'n' : ''}">${escapeHtml(c.d)}</td>`).join('')}</tr>`;
  const body = t.rows.map((r) => row(r)).join('');
  const foot = t.footer === null ? '' : row(t.footer, 'foot');
  return `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 14mm; }
body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; font-size: 11px; color: #111; }
h1 { font-size: 18px; margin: 0 0 2px; } .sub { color: #555; margin-bottom: 10px; }
table { width: 100%; border-collapse: collapse; }
th, td { border-bottom: 1px solid #ccc; padding: 4px 6px; text-align: start; }
th { background: #eef0f4; } .n { text-align: end; font-variant-numeric: tabular-nums; }
tr.foot td { font-weight: 700; border-top: 2px solid #111; }
</style></head><body><h1>${escapeHtml(t.title)}</h1><div class="sub">${escapeHtml(t.subtitle)}</div>
<table><thead><tr>${head}</tr></thead><tbody>${body}${foot}</tbody></table></body></html>`;
}

export function exportFileName(title: string, format: ExportFormat, today: string): string {
  const safe = title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'report';
  return `${safe}-${today}.${format}`;
}
