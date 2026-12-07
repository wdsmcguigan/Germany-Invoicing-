import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  parseMoco, parseHours, parseNumber, parseDate, mapColumns, groupEntries,
  totals, formatMoney, invoiceNumber, addDays, checkInvoice, detectDelimiter, xlsxToRows, parseMocoRows,
} from '../lib.js';

test('parseHours handles decimal comma, dot, h:mm and h/m notation', () => {
  assert.equal(parseHours('1,5'), 1.5);
  assert.equal(parseHours('1.5'), 1.5);
  assert.equal(parseHours('1:30'), 1.5);
  assert.equal(parseHours('2h 15m'), 2.25);
  assert.equal(parseHours('8'), 8);
  assert.ok(Number.isNaN(parseHours('abc')));
  assert.ok(Number.isNaN(parseHours('')));
});

test('parseNumber handles German and English thousands', () => {
  assert.equal(parseNumber('1.234,56'), 1234.56);
  assert.equal(parseNumber('1,234.56'), 1234.56);
  assert.equal(parseNumber('65'), 65);
  assert.equal(parseNumber('65,00 €'), 65);
});

test('parseDate handles German and ISO dates', () => {
  assert.equal(parseDate('31.10.2026'), '2026-10-31');
  assert.equal(parseDate('1.3.26'), '2026-03-01');
  assert.equal(parseDate('2026-10-31'), '2026-10-31');
  assert.equal(parseDate('nonsense'), '');
});

test('mapColumns prefers real columns over id-like ones', () => {
  const m = mapColumns(['Datum', 'Projektnummer', 'Projekt', 'Leistung', 'Beschreibung', 'Stunden', 'Verrechenbar']);
  assert.deepEqual(m, { date: 0, project: 2, task: 3, desc: 4, hours: 5, billable: 6 });
  // the real Moco "Stundenauszug" header row
  const real = mapColumns(['ID', 'Datum', 'Person', 'Team', 'Kunde', 'Projektnummer', 'Projekt', 'Projektleitung', 'Leistung', 'Beschreibung', 'Markierung', 'Stunden erfasst', 'Verrechenbar', 'Referenz', 'Erstellt am', 'Geändert am']);
  assert.deepEqual(real, { date: 1, customer: 4, project: 6, task: 8, desc: 9, hours: 11, billable: 12, id: 0 });
});

test('parseMoco: German semicolon export with quotes and non-billable rows', () => {
  const csv = [
    'Datum;Kunde;Projekt;Leistung;Beschreibung;Stunden;Verrechenbar',
    '02.11.2026;SonnenStudio;Website;Design;"Header; Footer";4,5;Ja',
    '01.11.2026;SonnenStudio;Website;Meeting;Kickoff;1:30;Ja',
    '03.11.2026;SonnenStudio;Intern;Admin;;2;Nein',
    '04.11.2026;SonnenStudio;Website;Design;kaputt;x;Ja',
  ].join('\r\n');
  const r = parseMoco(csv);
  assert.equal(r.error, '');
  assert.equal(detectDelimiter(csv), ';');
  assert.equal(r.entries.length, 3);
  assert.equal(r.entries[0].date, '2026-11-01'); // sorted by date
  assert.equal(r.entries[1].desc, 'Header; Footer');
  assert.equal(r.entries[2].billable, false);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].line, 5);
});

test('parseMoco: English comma export', () => {
  const r = parseMoco('Date,Project,Task,Description,Hours\n2026-11-01,Web,Dev,"a, b",2.25\n');
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].hours, 2.25);
  assert.equal(r.entries[0].billable, true);
});

test('parseMoco reports a missing hours column', () => {
  const r = parseMoco('Foo;Bar\n1;2\n');
  assert.match(r.error, /hours column/);
});

test('groupEntries sums hours per task', () => {
  const e = [
    { date: '2026-11-01', project: 'P', task: 'Design', desc: '', hours: 1.5 },
    { date: '2026-11-02', project: 'P', task: 'Design', desc: '', hours: 2.25 },
    { date: '2026-11-02', project: 'P', task: 'Meeting', desc: '', hours: 1 },
  ];
  assert.deepEqual(groupEntries(e, 'task', 60), [
    { desc: 'Design', qty: 3.75, unit: 'h', price: 60 },
    { desc: 'Meeting', qty: 1, unit: 'h', price: 60 },
  ]);
  assert.equal(groupEntries(e, 'single', 60)[0].qty, 4.75);
  assert.equal(groupEntries(e, 'entry', 60).length, 3);
});

test('totals: 19 % VAT, Kleinunternehmer, and cent rounding', () => {
  const items = [{ qty: 3.75, price: 65 }, { qty: 1, price: 0.1 }];
  assert.deepEqual(totals(items, 'standard', 19), { lines: [24375, 10], net: 24385, vat: 4633, gross: 29018 });
  assert.equal(totals(items, 'klein', 19).gross, 24385);
});

test('totals of a negated invoice mirror the original to the cent', () => {
  const items = [{ qty: 1, price: 243.5 }]; // 19 % VAT = 46.265 -> half-cent case
  const pos = totals(items, 'standard', 19);
  const neg = totals(items.map((it) => ({ ...it, qty: -it.qty })), 'standard', 19);
  assert.deepEqual([neg.net, neg.vat, neg.gross], [-pos.net, -pos.vat, -pos.gross]);
  assert.equal(pos.vat, 4627);
});

test('formatting helpers', () => {
  assert.equal(formatMoney(123456789), '1.234.567,89 €');
  assert.equal(formatMoney(5), '0,05 €');
  assert.equal(invoiceNumber('RE-', '2026-11-11', 7), 'RE-2026-007');
  assert.equal(addDays('2026-12-25', 14), '2027-01-08');
});

test('checkInvoice blocks incomplete invoices and warns about the tax number', () => {
  const inv = { date: '2026-11-11', periodFrom: '2026-11-01', periodTo: '2026-11-10', items: [{ desc: 'x', qty: 1, price: 1 }] };
  const sender = { name: 'Me', address: 'Street 1' };
  const ok = checkInvoice(inv, sender, { name: 'C', address: 'A' });
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.warnings.length, 2);
  const bad = checkInvoice({ ...inv, items: [] }, {}, { name: 'C' });
  assert.equal(bad.errors.length, 3);
});

// Build a minimal .xlsx (zip) in memory, shaped like Moco's export.
function makeZip(files) {
  const parts = []; const central = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name); const data = deflateRawSync(Buffer.from(content));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, n, data); central.push(cd, n); offset += 30 + n.length + data.length;
  }
  const cdBuf = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

test('xlsxToRows reads shared strings, inline strings, numbers and gaps', async () => {
  const zip = makeZip({
    'xl/sharedStrings.xml': '<sst><si><t>ID</t></si><si><t>Datum</t></si><si><t>Projekt</t></si><si><t>Stunden erfasst</t></si><si><t>Verrechenbar</t></si><si><t>19.10.2026</t></si><si><t>Technik &amp; Wartung</t></si><si><t>Nein</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col width="1"/></cols><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>'
      + '<row r="2"><c r="A2" t="n"><v>111</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="s"><v>6</v></c><c r="D2" t="n"><v>4.5</v></c><c r="E2" t="s"><v>7</v></c></row>'
      + '<row r="3"><c r="A3"><v>112</v></c><c r="B3"><v>46315</v></c><c r="C3" t="inlineStr"><is><t></t></is></c><c r="E3" s="1"/></row>'
      + '</sheetData></worksheet>',
  });
  const rows = await xlsxToRows(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength));
  assert.deepEqual(rows[1], ['111', '19.10.2026', 'Technik & Wartung', '4.5', 'Nein']);
  assert.deepEqual(rows[2], ['112', '46315', '', '', '']);
  const r = parseMocoRows(rows);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries[0], { id: '111', date: '2026-10-19', customer: '', project: 'Technik & Wartung', task: '', desc: '', hours: 4.5, billable: false });
  assert.equal(parseDate('46315'), '2026-10-20');
});
