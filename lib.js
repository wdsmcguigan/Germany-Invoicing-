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

export const FIELDS = ['date', 'project', 'task', 'desc', 'hours', 'billable'];

const SYNONYMS = {
  date: ['datum', 'date', 'tag', 'day'],
  project: ['projekt', 'project'],
  task: ['leistung', 'task', 'aufgabe', 'tätigkeit', 'taetigkeit', 'service'],
  desc: ['beschreibung', 'description', 'notiz', 'note', 'notes', 'text', 'kommentar', 'comment'],
  hours: ['stunden', 'hours', 'dauer', 'duration', 'std', 'std.', 'zeit', 'time'],
  billable: ['verrechenbar', 'billable', 'abrechenbar'],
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

// Parse a Moco activity export (CSV or pasted table).
// mapping: optional { field: columnIndex } to override the guess.
export function parseMoco(text, mapping) {
  const rows = parseDelimited(text);
  if (rows.length < 2) return { headers: rows[0] || [], mapping: {}, entries: [], skipped: [], error: 'No data rows found.' };
  const headers = rows[0].map((h) => h.trim());
  const map = mapping || mapColumns(headers);
  if (map.hours === undefined) return { headers, mapping: map, entries: [], skipped: [], error: 'Could not find an hours column. Pick it manually below.' };
  const entries = [];
  const skipped = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (f) => (map[f] === undefined ? '' : (r[map[f]] ?? '').trim());
    const hours = parseHours(cell('hours'));
    if (!Number.isFinite(hours)) { skipped.push({ line: i + 2, reason: `hours "${cell('hours')}" not understood` }); return; }
    if (hours === 0) return;
    entries.push({
      date: parseDate(cell('date')),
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
  task: 'One line per task',
  project: 'One line per project',
  projectTask: 'One line per project + task',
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
export function totals(items, taxMode, vatRate) {
  const lines = items.map((it) => Math.round((Number(it.qty) || 0) * (Number(it.price) || 0) * 100));
  const net = lines.reduce((a, b) => a + b, 0);
  const vat = taxMode === 'standard' ? Math.round((net * vatRate) / 100) : 0;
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
