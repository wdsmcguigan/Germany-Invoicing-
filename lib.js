// Pure logic: no DOM access here, so it can be tested with `node --test`.

// ---------- CSV / Moco import ----------

export function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '') || '';
  const counts = { ';': 0, ',': 0, '\t': 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

// Minimal RFC-4180 style parser (quoted fields, doubled quotes, newlines in quotes).
export function parseDelimited(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export const FIELDS = ['date', 'customer', 'project', 'task', 'desc', 'hours', 'billable', 'id'];

const SYNONYMS = {
  date: ['datum', 'date', 'tag', 'day'],
  project: ['projekt', 'project'],
  task: ['leistung', 'task', 'aufgabe', 'tätigkeit', 'taetigkeit', 'service'],
  desc: ['beschreibung', 'description', 'notiz', 'note', 'notes', 'text', 'kommentar', 'comment'],
  hours: ['stunden', 'hours', 'dauer', 'duration', 'std', 'std.', 'zeit', 'time'],
  billable: ['verrechenbar', 'billable', 'abrechenbar'],
  customer: ['kunde', 'customer', 'client', 'auftraggeber'],
  id: ['id'],
};
const ID_LIKE = /(nr|nummer|number|id|code|kürzel)\b/;

// Guess which column holds which field. Returns { field: columnIndex }.
export function mapColumns(headers) {
  const norm = headers.map((h) => h.trim().toLowerCase());
  const map = {};
  for (const f of FIELDS) {
    let idx = norm.findIndex((h) => SYNONYMS[f].includes(h));
    if (idx < 0) idx = norm.findIndex((h) => !ID_LIKE.test(h) && SYNONYMS[f].some((s) => h.startsWith(s)));
    if (idx < 0) idx = norm.findIndex((h) => !ID_LIKE.test(h) && SYNONYMS[f].some((s) => s.length > 3 && h.includes(s)));
    if (idx >= 0) map[f] = idx;
  }
  return map;
}

// "1,5" | "1.5" | "1:30" | "1h 30m" -> 1.5 ; returns NaN if not understood
export function parseHours(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '') return NaN;
  let m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (m) return +m[1] + +m[2] / 60 + (m[3] ? +m[3] / 3600 : 0);
  m = s.match(/^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/);
  if (m && (m[1] || m[2])) return +(m[1] || 0) + +(m[2] || 0) / 60;
  return parseNumber(s.replace(/\s*(h|std\.?|stunden|hours)$/, ''));
}

// Accepts German ("1.234,56") and English ("1,234.56" / "1234.56") notation.
export function parseNumber(raw) {
  let s = String(raw ?? '').trim().replace(/[\s€]/g, '');
  if (s === '') return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  return /^-?\d*\.?\d+$/.test(s) ? Number(s) : NaN;
}

// "31.10.2026" | "31.10.26" | "2026-10-31" | "31/10/2026" -> "2026-10-31" ; '' if not understood
export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) { // Excel stores real dates as days since 1899-12-30
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000).toISOString().slice(0, 10);
  }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/);
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  return '';
}
function iso(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const NO = ['nein', 'no', 'false', '0', 'n', ''];

// Parse a Moco activity export given as text (CSV or pasted table).
export function parseMoco(text, mapping) {
  return parseMocoRows(parseDelimited(text), mapping);
}

// rows: array of arrays, first row = headers (from CSV or from xlsxToRows).
// mapping: optional { field: columnIndex } to override the guess.
export function parseMocoRows(rows, mapping) {
  if (rows.length < 2) return { headers: rows[0] || [], mapping: {}, entries: [], skipped: [], error: 'No data rows found.' };
  const headers = rows[0].map((h) => String(h).trim());
  const map = mapping || mapColumns(headers);
  if (map.hours === undefined) return { headers, mapping: map, entries: [], skipped: [], error: 'Could not find an hours column. Pick it manually below.' };
  const entries = [];
  const skipped = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (f) => (map[f] === undefined ? '' : String(r[map[f]] ?? '').trim());
    const hours = parseHours(cell('hours'));
    if (!Number.isFinite(hours)) { skipped.push({ line: i + 2, reason: `hours "${cell('hours')}" not understood` }); return; }
    if (hours === 0) return;
    entries.push({
      id: cell('id'),
      date: parseDate(cell('date')),
      customer: cell('customer'),
      project: cell('project'),
      task: cell('task'),
      desc: cell('desc'),
      hours,
      billable: map.billable === undefined ? true : !NO.includes(cell('billable').toLowerCase()),
    });
  });
  entries.sort((a, b) => a.date.localeCompare(b.date));
  return { headers, mapping: map, entries, skipped, error: '' };
}

// ---------- Invoice maths ----------

export const GROUPINGS = {
  projectTask: 'One line per project + task',
  project: 'One line per project',
  task: 'One line per task',
  single: 'One single line',
  entry: 'One line per time entry',
};

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Turn time entries into invoice line items.
export function groupEntries(entries, mode, rate, fallbackLabel = 'Leistungen') {
  const key = {
    task: (e) => e.task || e.project || fallbackLabel,
    project: (e) => e.project || fallbackLabel,
    projectTask: (e) => [e.project, e.task].filter(Boolean).join(' – ') || fallbackLabel,
    single: () => fallbackLabel,
    entry: null,
  }[mode];
  if (!key) {
    return entries.map((e) => ({
      desc: [e.date && formatDate(e.date), e.project, e.task, e.desc].filter(Boolean).join(' · '),
      qty: round2(e.hours), unit: 'h', price: rate,
    }));
  }
  const groups = new Map();
  for (const e of entries) groups.set(key(e), (groups.get(key(e)) || 0) + e.hours);
  return [...groups].map(([desc, hours]) => ({ desc, qty: round2(hours), unit: 'h', price: rate }));
}

// All money maths in integer cents to avoid floating point surprises.
// Math.round rounds -2.5 to -2 but 2.5 to 3. A cancellation invoice must mirror
// the original to the cent, so round half away from zero in both directions.
const roundCents = (n) => Math.sign(n) * Math.round(Math.abs(n) + 1e-9);

export function totals(items, taxMode, vatRate) {
  const lines = items.map((it) => roundCents((Number(it.qty) || 0) * (Number(it.price) || 0) * 100));
  const net = lines.reduce((a, b) => a + b, 0);
  const vat = taxMode === 'standard' ? roundCents((net * vatRate) / 100) : 0;
  return { lines, net, vat, gross: net + vat };
}

export function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const euros = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${euros},${String(abs % 100).padStart(2, '0')} €`;
}

export function formatQty(n) {
  return String(round2(Number(n) || 0)).replace('.', ',');
}

export function formatDate(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

export function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function invoiceNumber(prefix, isoDate, counter) {
  return `${prefix || ''}${String(isoDate).slice(0, 4)}-${String(counter).padStart(3, '0')}`;
}

// Things that make an invoice formally incomplete under § 14 UStG.
// Returns { errors: [...blocking], warnings: [...non-blocking] }.
export function checkInvoice(inv, sender, client) {
  const errors = [];
  const warnings = [];
  if (!sender.name || !sender.address) errors.push('Your own name and address are missing (Settings).');
  if (!client || !client.name) errors.push('No client selected.');
  else if (!client.address) errors.push(`The full postal address of ${client.name} is missing (Clients).`);
  if (!inv.date) errors.push('Invoice date is missing.');
  if (!inv.items.length) errors.push('The invoice has no line items.');
  if (inv.items.some((it) => !String(it.desc).trim())) errors.push('Every line needs a description of the service.');
  if (!inv.periodFrom || !inv.periodTo) errors.push('Service period (Leistungszeitraum) is missing.');
  if (!sender.taxNumber && !sender.vatId) warnings.push('No Steuernummer / USt-IdNr. set. Without it the invoice is not formally valid in Germany and you will have to re-issue it later.');
  if (!sender.iban) warnings.push('No IBAN set, so the client does not know where to pay.');
  return { errors, warnings };
}

// ---------- Excel (.xlsx) reading ----------
// An .xlsx file is a zip archive of XML files. This reads the first worksheet
// into the same rows-of-strings shape the CSV parser produces. No library needed:
// browsers (and Node) can decompress via DecompressionStream.

const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
const textRuns = (xml) => [...xml.replace(/<t\s*\/>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join('');

async function unzip(buf) {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a valid .xlsx file.');
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const entries = {};
  for (let i = 0; i < count; i++) {
    const nameLen = dv.getUint16(p + 28, true);
    entries[dec.decode(bytes.subarray(p + 46, p + 46 + nameLen))] = {
      method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), offset: dv.getUint32(p + 42, true),
    };
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return {
    names: Object.keys(entries),
    async text(name) {
      const e = entries[name];
      if (!e) return '';
      const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
      const data = bytes.subarray(start, start + e.size);
      if (e.method === 0) return dec.decode(data);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return dec.decode(await new Response(stream).arrayBuffer());
    },
  };
}

export async function xlsxToRows(buf) {
  const zip = await unzip(buf);
  const sheetName = zip.names.filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
  if (!sheetName) throw new Error('No worksheet found in this file.');
  const shared = [...(await zip.text('xl/sharedStrings.xml')).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1]));
  const rows = [];
  for (const rowM of (await zip.text(sheetName)).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const [, attrs, inner = ''] of rowM[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1];
      const col = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const v = (inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1] ?? '';
      const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? textRuns(inner) : unxml(v);
      while (row.length < col) row.push('');
      row[col] = value;
    }
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}
