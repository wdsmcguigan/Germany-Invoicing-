import {
  groupEntries, totals, formatMoney, formatQty, formatDate, addDays,
  invoiceNumber, checkInvoice, parseNumber, GROUPINGS, FIELDS, parseMocoRows, parseDelimited, xlsxToRows,
} from './lib.js';

// ---------- State (everything lives in this browser's localStorage) ----------

const KEY = 'germany-invoicing.v1';
const today = () => new Date().toISOString().slice(0, 10);
const uid = () => Math.random().toString(36).slice(2, 10);

const defaults = () => ({
  settings: {
    name: '', address: '', email: '', phone: '',
    taxNumber: '', vatId: '', wIdNr: '', iban: '', bic: '', bank: '',
    taxMode: 'standard', // 'standard' = charge VAT, 'klein' = Kleinunternehmer § 19 UStG
    vatRate: 19, paymentDays: 14, defaultRate: 0,
    numberPrefix: 'RE-', nextNumber: 1,
  },
  clients: [{ id: 'sonnenstudio', name: 'MPS Sonnenstudio Motion Picture Services Köln GmbH', address: 'Höninger Weg 280\n50969 Köln', vatId: '', rate: 0 }],
  invoices: [],
});

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && saved.settings) return { ...defaults(), ...saved, settings: { ...defaults().settings, ...saved.settings } };
  } catch { /* corrupt or unavailable storage: start fresh */ }
  return defaults();
}
let state = load();
let saveFailed = false;
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); saveFailed = false; } catch { saveFailed = true; }
}

// Temporary UI state for the Moco import box (not persisted).
let importUi = { rows: null, result: null };

// ---------- Helpers ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = document.getElementById('app');
const route = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'invoices').split('/');
const go = (path) => { location.hash = `#/${path}`; };
const findInvoice = (id) => state.invoices.find((i) => i.id === id);
const findClient = (id) => state.clients.find((c) => c.id === id);

// A finalized invoice carries frozen copies of sender and client, so later
// edits to Settings/Clients never silently change an invoice already sent.
const senderOf = (inv) => inv.sender || state.settings;
const clientOf = (inv) => inv.client || findClient(inv.clientId);
const totalsOf = (inv) => { const s = senderOf(inv); return totals(inv.items, s.taxMode, s.vatRate); };

function field(label, bind, value, opts = {}) {
  const { type = 'text', attrs = '', num = false } = opts;
  const common = `data-bind="${bind}" ${num ? 'data-num inputmode="decimal"' : ''} ${attrs}`;
  const input = type === 'textarea'
    ? `<textarea ${common}>${esc(value)}</textarea>`
    : `<input type="${type}" value="${esc(num ? String(value ?? '').replace('.', ',') : value)}" ${common}>`;
  return `<label>${esc(label)}${input}</label>`;
}

// ---------- Views ----------

function viewInvoices() {
  const list = [...state.invoices].sort((a, b) => (b.date + (b.number || '~')).localeCompare(a.date + (a.number || '~')));
  return `
    <div class="row between"><h1>Invoices</h1><button class="primary" data-action="new-invoice">+ New</button></div>
    ${setupHints()}
    ${list.length ? '' : '<div class="card muted">No invoices yet. Tap “+ New”, paste your Moco export, and you are most of the way there.</div>'}
    ${list.map((inv) => {
      const c = clientOf(inv);
      return `<a class="card listitem" href="#/invoice/${inv.id}">
        <div class="row between">
          <strong>${esc(inv.number || 'Draft')}</strong>
          ${badge(inv)}
        </div>
        <div class="row between">
          <span class="muted">${esc(inv.subject || c?.name || 'No client')} · ${formatDate(inv.date)}</span>
          <span class="amount ${inv.status === 'void' ? 'struck' : ''}">${formatMoney(totalsOf(inv).gross)}</span>
        </div>
      </a>`;
    }).join('')}`;
}

function badge(inv) {
  if (inv.status === 'void') return '<span class="badge void">VOID</span>';
  if (inv.kind === 'storno') return '<span class="badge final">STORNO</span>';
  return inv.status === 'final' ? '<span class="badge final">FINAL</span>' : '<span class="badge">DRAFT</span>';
}

function setupHints() {
  const s = state.settings;
  const hints = [];
  if (saveFailed) hints.push('<strong>Saving failed.</strong> This browser is blocking storage (private mode?). Your changes will be lost.');
  if (!s.name || !s.address) hints.push('Add your name and address in Settings.');
  if (!s.taxNumber && !s.vatId) hints.push('No Steuernummer yet: you can prepare drafts, but invoices are not formally valid until it is added.');
  return hints.length ? `<div class="note warn noprint"><ul>${hints.map((h) => `<li>${h}</li>`).join('')}</ul></div>` : '';
}

function viewInvoice(inv) {
  if (!inv) return '<p>Invoice not found.</p><a class="btn" href="#/invoices">Back</a>';
  if (inv.status !== 'draft') return viewPreview(inv);
  const t = totalsOf(inv);
  const s = state.settings;
  const check = checkInvoice(inv, s, clientOf(inv));
  const r = importUi.result;
  return `
    <div class="row between"><h1>Draft invoice</h1><a class="btn small" href="#/invoices">Back</a></div>

    <div class="card">
      <label>Client<select data-bind="inv.clientId">
        <option value="">– choose –</option>
        ${state.clients.map((c) => `<option value="${c.id}" ${c.id === inv.clientId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select></label>
      <div class="row">
        <div class="grow">${field('Invoice date', 'inv.date', inv.date, { type: 'date' })}</div>
        <div class="grow">${field('Hourly rate (€ net)', 'inv.rate', inv.rate, { num: true })}</div>
      </div>
      ${field('Subject line on the invoice (optional, e.g. the project)', 'inv.subject', inv.subject || '')}
      <div class="row">
        <div class="grow">${field('Service period from', 'inv.periodFrom', inv.periodFrom, { type: 'date' })}</div>
        <div class="grow">${field('to', 'inv.periodTo', inv.periodTo, { type: 'date' })}</div>
      </div>
    </div>

    <div class="card">
      <h2>Import hours from Moco</h2>
      <p class="muted">Choose the “Stundenauszug” file Moco gives you (Excel .xlsx or CSV).</p>
      <input type="file" accept=".xlsx,.csv,.txt" data-action-change="import-file">
      <details style="margin-top:10px"><summary class="muted">…or paste CSV text</summary>
        <textarea data-import-text placeholder="Datum;Projekt;Leistung;Beschreibung;Stunden"></textarea>
        <button data-action="import-parse" style="margin-top:8px">Read entries</button>
      </details>
      ${r ? importResult(r, inv) : ''}
    </div>

    <div class="card">
      <div class="row between"><h2>Line items</h2>
        ${inv.entries.length ? `<span class="muted">${inv.entries.length} Moco entries attached</span>` : ''}</div>
      ${inv.entries.length ? `
        <label>Grouping<select data-bind="inv.grouping" data-regroup>
          ${Object.entries(GROUPINGS).map(([k, v]) => `<option value="${k}" ${k === inv.grouping ? 'selected' : ''}>${v}</option>`).join('')}
        </select></label>
        <p class="muted">Changing grouping or hourly rate rebuilds the lines below from the Moco entries and overwrites manual edits.</p>` : ''}
      ${inv.items.map((it, i) => `
        <div class="item">
          ${field('Description', `inv.items.${i}.desc`, it.desc)}
          <div class="row">
            <div class="grow">${field('Qty (h)', `inv.items.${i}.qty`, it.qty, { num: true })}</div>
            <div class="grow">${field('Price €', `inv.items.${i}.price`, it.price, { num: true })}</div>
            <div class="amount">${formatMoney(t.lines[i])}</div>
            <button class="small danger" data-action="del-item" data-i="${i}" aria-label="Remove line">✕</button>
          </div>
        </div>`).join('')}
      <div class="item"><button class="small" data-action="add-item">+ Add line</button></div>
    </div>

    <div class="card totals">
      <div><span>Net</span><span>${formatMoney(t.net)}</span></div>
      ${s.taxMode === 'standard'
        ? `<div><span>VAT ${formatQty(s.vatRate)} %</span><span>${formatMoney(t.vat)}</span></div>`
        : '<div><span class="muted">No VAT (Kleinunternehmer § 19 UStG)</span><span></span></div>'}
      <div class="gross"><span>Total</span><span>${formatMoney(t.gross)}</span></div>
    </div>

    <div class="card">
      ${field('Extra note on the invoice (optional)', 'inv.notes', inv.notes, { type: 'textarea' })}
      <label class="check"><input type="checkbox" data-bind="inv.includeTimesheet" ${inv.includeTimesheet ? 'checked' : ''}>Attach timesheet (Leistungsnachweis) as page 2</label>
    </div>

    ${check.errors.length ? `<div class="note err"><strong>Cannot finalize yet:</strong><ul>${check.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
    ${check.warnings.length ? `<div class="note warn"><ul>${check.warnings.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}

    <div class="row">
      <a class="btn" href="#/preview/${inv.id}">Preview</a>
      <button class="primary" data-action="finalize" ${check.errors.length ? 'disabled' : ''}>Finalize &amp; number</button>
      <button class="danger" data-action="delete-invoice">Delete draft</button>
    </div>
    <p class="muted" style="margin-top:10px">Finalizing assigns the next invoice number (${esc(invoiceNumber(s.numberPrefix, inv.date || today(), s.nextNumber))}) and locks the invoice.</p>`;
}

function importResult(r, inv) {
  if (r.error && !r.headers.length) return `<div class="note err" style="margin-top:10px">${esc(r.error)}</div>`;
  const sum = (list) => formatQty(list.reduce((a, e) => a + e.hours, 0));
  const nonBillable = r.entries.filter((e) => !e.billable);
  const noDate = r.entries.filter((e) => !e.date).length;
  const dates = r.entries.map((e) => e.date).filter(Boolean).sort();
  const dupes = r.entries.filter((e) => e.id && invoicedIds(inv).has(e.id));
  const byProject = new Map();
  for (const e of r.entries) byProject.set(e.project || NO_PROJECT, (byProject.get(e.project || NO_PROJECT) || 0) + e.hours);
  return `
    <div style="margin-top:12px">
      ${r.error ? `<div class="note err">${esc(r.error)}</div>` : `
        <div class="note warn">
          Found <strong>${r.entries.length}</strong> entries, <strong>${sum(r.entries)} h</strong> in total,
          ${formatDate(dates[0])} – ${formatDate(dates.at(-1))}.
          <strong>Compare this with the total Moco shows.</strong>
          ${r.skipped.length ? `<br>Skipped ${r.skipped.length} row(s): ${esc(r.skipped.slice(0, 3).map((x) => `line ${x.line} (${x.reason})`).join('; '))}` : ''}
          ${noDate ? `<br>${noDate} entries have no readable date.` : ''}
        </div>
        <p class="muted" style="margin-bottom:4px">Untick projects you do not want to invoice now:</p>
        ${[...byProject].map(([p, h]) => `<label class="check projectpick"><span><input type="checkbox" data-import-project value="${esc(p)}" checked>${esc(p)}</span><span class="muted">${formatQty(h)} h</span></label>`).join('')}`}
      <details ${r.error ? 'open' : ''}><summary class="muted">Column mapping (fix if the guess is wrong)</summary>
        ${FIELDS.map((f) => `<label>${f}<select data-map="${f}">
          <option value="">– none –</option>
          ${r.headers.map((h, i) => `<option value="${i}" ${r.mapping[f] === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}
        </select></label>`).join('')}
      </details>
      ${r.entries.length ? `
        <div class="row" style="margin-top:10px">
          <div class="grow"><label>Only entries from<input type="date" data-import-from value="${dates[0] || ''}"></label></div>
          <div class="grow"><label>to<input type="date" data-import-to value="${dates.at(-1) || ''}"></label></div>
        </div>
        ${nonBillable.length ? `<label class="check"><input type="checkbox" data-import-billable>Leave out the ${nonBillable.length} entries (${sum(nonBillable)} h) marked “Verrechenbar: Nein”</label>
          <p class="muted">That flag usually says whether the <em>studio</em> can bill the hours to <em>its</em> customer. You probably still get paid for them, so they are included unless you tick this.</p>` : ''}
        ${dupes.length ? `<div class="note err">${dupes.length} of these entries (${sum(dupes)} h) are already on another invoice.</div>
          <label class="check"><input type="checkbox" data-import-skipdupes checked>Skip entries already on another invoice</label>` : ''}
        <div class="row">
          <button class="primary" data-action="import-apply">${inv.entries.length ? 'Replace hours on this invoice' : 'All on this one invoice'}</button>
          ${byProject.size > 1 ? '<button data-action="import-split">One invoice per project</button>' : ''}
        </div>
        ${byProject.size > 1 ? '<p class="muted" style="margin-top:8px">“One invoice per project” puts the first ticked project on this draft and creates one more draft for each other project. Each gets its own number when you finalize it.</p>' : ''}` : ''}
    </div>`;
}

const NO_PROJECT = '(no project)';

// The entries from the import box that survive the date, billable, duplicate and project filters.
function pickedEntries(inv) {
  const q = (sel) => app.querySelector(sel);
  const from = q('[data-import-from]').value;
  const to = q('[data-import-to]').value;
  const dropNonBillable = q('[data-import-billable]')?.checked;
  const taken = q('[data-import-skipdupes]')?.checked ? invoicedIds(inv) : new Set();
  const projects = new Set([...app.querySelectorAll('[data-import-project]:checked')].map((el) => el.value));
  return importUi.result.entries.filter((e) => (!from || !e.date || e.date >= from) && (!to || !e.date || e.date <= to)
    && (!dropNonBillable || e.billable) && !taken.has(e.id) && projects.has(e.project || NO_PROJECT));
}

function setEntries(inv, entries) {
  inv.entries = entries;
  const dates = entries.map((e) => e.date).filter(Boolean).sort();
  if (dates.length) { inv.periodFrom = dates[0]; inv.periodTo = dates.at(-1); }
  rebuildItems(inv);
}

// Moco entry IDs that are already on some other invoice (guards against billing hours twice).
function invoicedIds(except) {
  return new Set(state.invoices.filter((i) => i !== except && i.status !== 'void').flatMap((i) => i.entries.map((e) => e.id).filter(Boolean)));
}

function viewPreview(inv) {
  if (!inv) return '<p>Invoice not found.</p>';
  const locked = inv.status !== 'draft';
  const storno = inv.kind === 'storno';
  const status = inv.status === 'void'
    ? `<div class="note err"><strong>Voided.</strong> ${inv.voidedBy
      ? `Cancelled by Stornorechnung ${esc(inv.voidedBy)}. Send that document to the client.`
      : 'Marked as never sent. Do not send this document.'} The number ${esc(inv.number)} stays used and is never reissued.</div>`
    : storno ? `<p class="muted">This Stornorechnung cancels invoice ${esc(inv.stornoOf.number)}. Send it to the client and keep both documents.</p>`
    : locked ? '<p class="muted">This invoice is final and locked. If it is wrong, void it below and issue a corrected one.</p>'
    : '<div class="note warn">This is a draft without an invoice number. Do not send it.</div>';
  return `
    <div class="noprint">
      <div class="row between"><h1>${esc(inv.number || 'Preview')}</h1><a class="btn small" href="#/${locked ? 'invoices' : `invoice/${inv.id}`}">Back</a></div>
      <div class="row" style="margin-bottom:12px">
        <button class="primary" data-action="print">Print / Save as PDF</button>
        ${locked && !storno ? `<button data-action="duplicate">${inv.status === 'void' ? 'Create corrected draft' : 'Duplicate as new draft'}</button>` : ''}
      </div>
      ${status}
      ${inv.status === 'final' && !storno ? `<details class="card"><summary><strong>Void this invoice…</strong></summary>
        <p class="muted" style="margin-top:10px">Which one applies? Be honest with yourself: “sent” includes emailing the PDF, even informally.</p>
        <button class="danger" data-action="void-storno">I already sent it</button>
        <p class="muted">Creates a Stornorechnung (cancellation invoice) with the next invoice number and the same amounts as negatives. You send that to the client so their books cancel out.</p>
        <button class="danger" data-action="void-unsent">I never sent it to anyone</button>
        <p class="muted">Just marks it void. Nothing needs to go to the client.</p>
      </details>` : ''}
    </div>
    <div class="sheetwrap">${sheetInvoice(inv)}${inv.includeTimesheet && inv.entries.length ? sheetTimesheet(inv) : ''}</div>`;
}

// The invoice itself is in German: that is what a German client's bookkeeping expects.
function sheetInvoice(inv) {
  const s = senderOf(inv);
  const c = clientOf(inv) || {};
  const t = totalsOf(inv);
  const due = inv.date ? addDays(inv.date, Number(s.paymentDays) || 0) : '';
  const taxId = [s.taxNumber && `Steuernummer: ${s.taxNumber}`, s.vatId && `USt-IdNr.: ${s.vatId}`, s.wIdNr && `W-IdNr.: ${s.wIdNr}`].filter(Boolean).join('\n');
  const firstLine = (s.address || '').split('\n').map((l) => l.trim()).filter(Boolean).join(', ');
  return `<section class="sheet">
    ${inv.status === 'draft' ? '<div class="draft">ENTWURF</div>' : inv.status === 'void' ? '<div class="draft">STORNIERT</div>' : ''}
    <div class="from"><strong>${esc(s.name)}</strong>
${esc(s.address)}
${esc([s.email, s.phone].filter(Boolean).join('\n'))}</div>
    <div class="senderline">${esc([s.name, firstLine].filter(Boolean).join(' · '))}</div>
    <div class="to">${esc(c.name || '')}
${esc(c.address || '')}${c.vatId ? `\nUSt-IdNr.: ${esc(c.vatId)}` : ''}</div>
    <div class="meta">
      <div><span>Rechnungsnummer</span><strong>${esc(inv.number || '–')}</strong></div>
      <div><span>Rechnungsdatum</span><span>${formatDate(inv.date)}</span></div>
      ${inv.stornoOf ? `<div><span>Storno zu Rechnung</span><span>${esc(inv.stornoOf.number)}</span></div>` : ''}
      <div><span>Leistungszeitraum</span><span>${formatDate(inv.periodFrom)} – ${formatDate(inv.periodTo)}</span></div>
    </div>
    <h1>${inv.stornoOf ? 'Stornorechnung' : 'Rechnung'}</h1>
    ${inv.subject ? `<p class="subject">${esc(inv.subject)}</p>` : ''}
    <table>
      <thead><tr><th>Pos.</th><th>Beschreibung</th><th class="r">Menge</th><th class="r">Einzelpreis</th><th class="r">Betrag</th></tr></thead>
      <tbody>${inv.items.map((it, i) => `<tr>
        <td>${i + 1}</td><td>${esc(it.desc)}</td>
        <td class="r">${formatQty(it.qty)} ${it.unit === 'h' ? 'Std.' : esc(it.unit || '')}</td>
        <td class="r">${formatMoney(Math.round((Number(it.price) || 0) * 100))}</td>
        <td class="r">${formatMoney(t.lines[i])}</td></tr>`).join('')}</tbody>
    </table>
    <div class="sum">
      ${s.taxMode === 'standard' ? `
        <div><span>Nettobetrag</span><span>${formatMoney(t.net)}</span></div>
        <div><span>zzgl. ${formatQty(s.vatRate)} % USt.</span><span>${formatMoney(t.vat)}</span></div>` : ''}
      <div class="gross"><span>Gesamtbetrag</span><span>${formatMoney(t.gross)}</span></div>
    </div>
    <div class="text">${s.taxMode === 'klein' ? 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.\n' : ''}${inv.stornoOf
    ? `Hiermit wird die Rechnung Nr. ${esc(inv.stornoOf.number)} vom ${formatDate(inv.stornoOf.date)} vollständig storniert. Bitte betrachten Sie diese als gegenstandslos. Ein bereits gezahlter Betrag wird erstattet.`
    : `Bitte überweisen Sie den Gesamtbetrag${due ? ` bis zum ${formatDate(due)}` : ''} unter Angabe der Rechnungsnummer auf das unten genannte Konto.`}${inv.notes ? `\n\n${esc(inv.notes)}` : ''}${inv.stornoOf ? '' : '\n\nVielen Dank für die Zusammenarbeit!'}</div>
    <div class="footer">
      <div>${esc(s.name)}
${esc(s.address)}</div>
      <div>${taxId ? esc(taxId) : '<span class="missing">Steuernummer fehlt</span>'}</div>
      <div>${esc([s.bank, s.iban && `IBAN: ${s.iban}`, s.bic && `BIC: ${s.bic}`].filter(Boolean).join('\n'))}</div>
    </div>
  </section>`;
}

function sheetTimesheet(inv) {
  const total = inv.entries.reduce((a, e) => a + e.hours, 0);
  return `<section class="sheet timesheet">
    <h1>Leistungsnachweis</h1>
    <p>zu Rechnung ${esc(inv.number || '–')} · ${formatDate(inv.periodFrom)} – ${formatDate(inv.periodTo)}</p>
    <table>
      <thead><tr><th>Datum</th><th>Projekt / Leistung</th><th>Beschreibung</th><th class="r">Std.</th></tr></thead>
      <tbody>${inv.entries.map((e) => `<tr>
        <td class="r">${formatDate(e.date)}</td><td>${esc([e.project, e.task].filter(Boolean).join(' – '))}</td>
        <td>${esc(e.desc)}</td><td class="r">${formatQty(e.hours)}</td></tr>`).join('')}
        <tr><td></td><td></td><td class="r"><strong>Summe</strong></td><td class="r"><strong>${formatQty(total)}</strong></td></tr>
      </tbody>
    </table>
  </section>`;
}

function viewClients() {
  return `
    <div class="row between"><h1>Clients</h1><button class="primary" data-action="new-client">+ New</button></div>
    ${state.clients.map((c) => `<a class="card listitem" href="#/client/${c.id}">
      <strong>${esc(c.name || 'Unnamed')}</strong>
      <div class="muted">${c.address ? esc(c.address.split('\n').join(', ')) : 'Address missing: required on every invoice'}</div>
    </a>`).join('')}`;
}

function viewClient(c) {
  if (!c) return '<p>Client not found.</p>';
  return `
    <div class="row between"><h1>Client</h1><a class="btn small" href="#/clients">Done</a></div>
    <div class="card">
      ${field('Full legal name (e.g. “Example Studio GmbH”, exactly as on their letterhead)', 'client.name', c.name)}
      ${field('Postal address (street, postcode + city)', 'client.address', c.address, { type: 'textarea' })}
      ${field('Their USt-IdNr. (optional)', 'client.vatId', c.vatId)}
      ${field('Your hourly rate for this client (€ net)', 'client.rate', c.rate, { num: true })}
    </div>
    <button class="danger" data-action="delete-client">Delete client</button>`;
}

function viewSettings() {
  const s = state.settings;
  return `
    <h1>Settings</h1>
    <div class="card"><h2>You</h2>
      ${field('Your full name (as registered with the Finanzamt)', 'settings.name', s.name)}
      ${field('Address', 'settings.address', s.address, { type: 'textarea' })}
      ${field('Email', 'settings.email', s.email, { type: 'email' })}
      ${field('Phone (optional)', 'settings.phone', s.phone, { type: 'tel' })}
    </div>
    <div class="card"><h2>Tax</h2>
      ${field('Steuernummer (from your Finanzamt, e.g. 123/4567/8901)', 'settings.taxNumber', s.taxNumber)}
      ${field('USt-IdNr. (optional; only if you were issued a VAT ID)', 'settings.vatId', s.vatId)}
      ${field('W-IdNr. (optional; Wirtschafts-Identifikationsnummer)', 'settings.wIdNr', s.wIdNr)}
      <p class="muted">The invoice needs the Steuernummer or a USt-IdNr. Never put your 11-digit personal Steuer-ID on an invoice.</p>
      <label>VAT treatment<select data-bind="settings.taxMode">
        <option value="standard" ${s.taxMode === 'standard' ? 'selected' : ''}>Charge VAT (Regelbesteuerung)</option>
        <option value="klein" ${s.taxMode === 'klein' ? 'selected' : ''}>Kleinunternehmer § 19 UStG (no VAT)</option>
      </select></label>
      ${s.taxMode === 'standard' ? field('VAT rate %', 'settings.vatRate', s.vatRate, { num: true }) : ''}
      <p class="muted">This must match what you chose on the Finanzamt registration form (Fragebogen zur steuerlichen Erfassung). If you are unsure, ask a Steuerberater: this app cannot decide it for you.</p>
    </div>
    <div class="card"><h2>Payment</h2>
      ${field('IBAN', 'settings.iban', s.iban)}
      ${field('BIC (optional)', 'settings.bic', s.bic)}
      ${field('Bank name (optional)', 'settings.bank', s.bank)}
      ${field('Payment term (days)', 'settings.paymentDays', s.paymentDays, { num: true })}
      ${field('Default hourly rate (€ net)', 'settings.defaultRate', s.defaultRate, { num: true })}
    </div>
    <div class="card"><h2>Invoice numbers</h2>
      <div class="row">
        <div class="grow">${field('Prefix', 'settings.numberPrefix', s.numberPrefix)}</div>
        <div class="grow">${field('Next counter', 'settings.nextNumber', s.nextNumber, { num: true })}</div>
      </div>
      <p class="muted">Next invoice: ${esc(invoiceNumber(s.numberPrefix, today(), s.nextNumber))}. Numbers must never repeat. Only change the counter if you know why.</p>
    </div>
    <div class="card"><h2>Backup</h2>
      <p class="muted">All data lives only in this browser on this device. Clearing browser data or losing the phone deletes it. Export a backup regularly, and always keep the PDFs you send.</p>
      <div class="row">
        <button data-action="export">Export backup</button>
        <label class="btn" style="margin:0;color:var(--ink);font-size:1rem">Import backup<input type="file" accept="application/json,.json" data-action-change="import-backup" hidden></label>
      </div>
    </div>`;
}

// A setup link (#/setup?taxNumber=...&name=...) pre-fills Settings on a new device.
// Values are only shown here; nothing is saved until the button is pressed,
// so a link from someone else cannot silently swap e.g. your IBAN.
const SETUP_KEYS = { name: 'Name', address: 'Address', email: 'Email', phone: 'Phone', taxNumber: 'Steuernummer', vatId: 'USt-IdNr.', wIdNr: 'W-IdNr.', iban: 'IBAN', bic: 'BIC', bank: 'Bank', defaultRate: 'Default hourly rate (€ net)' };
function setupParams() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  return Object.keys(SETUP_KEYS).filter((k) => params.get(k)).map((k) => [k, params.get(k)]);
}
function viewSetup() {
  const values = setupParams();
  if (!values.length) return '<h1>Setup</h1><p>This setup link contains no values.</p><a class="btn" href="#/settings">Open Settings</a>';
  return `
    <h1>Setup</h1>
    <p>This link wants to save the following to your Settings on this device. Check every value.</p>
    <div class="card totals">${values.map(([k, v]) => `<div><span class="muted">${SETUP_KEYS[k]}</span><strong>${esc(v)}</strong></div>`).join('')}</div>
    <div class="row"><button class="primary" data-action="apply-setup">Save to Settings</button><a class="btn" href="#/invoices">Cancel</a></div>`;
}

// ---------- Rendering & events ----------

function render() {
  const [name, id] = route();
  const views = {
    invoices: viewInvoices,
    invoice: () => viewInvoice(findInvoice(id)),
    preview: () => viewPreview(findInvoice(id)),
    clients: viewClients,
    client: () => viewClient(findClient(id)),
    settings: viewSettings,
    setup: viewSetup,
  };
  app.innerHTML = (views[name] || viewInvoices)();
  const tab = { invoice: 'invoices', preview: 'invoices', client: 'clients' }[name] || name;
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
}

function current() {
  const [name, id] = route();
  return { inv: name === 'invoice' || name === 'preview' ? findInvoice(id) : null, client: name === 'client' ? findClient(id) : null };
}

function rebuildItems(inv) {
  if (inv.entries.length) inv.items = groupEntries(inv.entries, inv.grouping, Number(inv.rate) || 0);
}

function setPath(path, value) {
  const { inv, client } = current();
  const roots = { settings: state.settings, inv, client };
  const parts = path.split('.');
  let obj = roots[parts[0]];
  if (!obj || (parts[0] === 'inv' && inv.status !== 'draft')) return;
  for (const p of parts.slice(1, -1)) obj = obj[p];
  obj[parts.at(-1)] = value;
  if (path === 'inv.clientId') {
    const c = findClient(value);
    if (c && Number(c.rate)) { inv.rate = Number(c.rate); rebuildItems(inv); }
  }
  if (path === 'inv.rate' || path === 'inv.grouping') rebuildItems(inv);
}

app.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.bind) {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if ('num' in el.dataset) { v = parseNumber(v); if (!Number.isFinite(v)) v = 0; }
    setPath(el.dataset.bind, v);
    save(); render();
  } else if (el.dataset.map) {
    const mapping = {};
    app.querySelectorAll('[data-map]').forEach((s) => { if (s.value !== '') mapping[s.dataset.map] = Number(s.value); });
    importUi.result = parseMocoRows(importUi.rows, mapping);
    render();
  } else if (el.dataset.actionChange === 'import-file' && el.files[0]) {
    try {
      const buf = await el.files[0].arrayBuffer();
      const head = new Uint8Array(buf.slice(0, 4));
      if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('Old .xls files are not supported. Export as .xlsx or CSV.');
      importUi.rows = head[0] === 0x50 && head[1] === 0x4b ? await xlsxToRows(buf) : parseDelimited(decodeText(buf));
      importUi.result = parseMocoRows(importUi.rows);
    } catch (err) {
      importUi.result = { headers: [], mapping: {}, entries: [], skipped: [], error: `Could not read that file. ${err.message}` };
    }
    render();
  } else if (el.dataset.actionChange === 'import-backup' && el.files[0]) {
    try {
      const data = JSON.parse(await el.files[0].text());
      if (!data.settings || !Array.isArray(data.invoices) || !Array.isArray(data.clients)) throw new Error('bad shape');
      if (confirm(`Replace ALL current data with this backup (${data.invoices.length} invoices)?`)) { state = data; save(); render(); }
    } catch { alert('That file is not a valid backup.'); }
  }
});

// Moco/Excel CSV exports are sometimes Windows-1252 rather than UTF-8; detect broken umlauts and retry.
function decodeText(buf) {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(buf) : utf8;
}

const actions = {
  'new-invoice'() {
    const client = state.clients[0];
    const inv = {
      id: uid(), status: 'draft', number: '', clientId: client?.id || '', date: today(),
      periodFrom: '', periodTo: '', rate: Number(client?.rate) || Number(state.settings.defaultRate) || 0,
      grouping: 'projectTask', items: [], entries: [], includeTimesheet: true, notes: '', subject: '',
    };
    state.invoices.push(inv);
    importUi = { rows: null, result: null };
    save(); go(`invoice/${inv.id}`);
  },
  'import-parse'() {
    importUi.rows = parseDelimited(app.querySelector('[data-import-text]').value);
    importUi.result = parseMocoRows(importUi.rows);
    render();
  },
  'import-apply'({ inv }) {
    const picked = pickedEntries(inv);
    if (!picked.length) { alert('No entries match those filters.'); return; }
    setEntries(inv, picked);
    importUi = { rows: null, result: null };
    save(); render();
  },
  'import-split'({ inv }) {
    const groups = new Map();
    for (const e of pickedEntries(inv)) {
      const k = e.project || NO_PROJECT;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    if (!groups.size) { alert('No entries match those filters.'); return; }
    if (groups.size > 1 && !confirm(`Create ${groups.size} separate draft invoices, one per project?`)) return;
    [...groups].forEach(([project, entries], i) => {
      let target = inv;
      if (i > 0) {
        target = { ...structuredClone(inv), id: uid(), items: [], entries: [] };
        state.invoices.push(target);
      }
      // Within one project the project name is the heading, so lines only need the task.
      target.grouping = 'task';
      const customer = entries[0].customer;
      target.subject = project === NO_PROJECT ? '' : `Projekt: ${project}${customer ? ` (${customer})` : ''}`;
      setEntries(target, entries);
    });
    importUi = { rows: null, result: null };
    save();
    if (groups.size > 1) go('invoices'); else render();
  },
  'add-item'({ inv }) { inv.items.push({ desc: '', qty: 1, unit: 'h', price: Number(inv.rate) || 0 }); save(); render(); },
  'del-item'({ inv }, el) { inv.items.splice(Number(el.dataset.i), 1); save(); render(); },
  finalize({ inv }) {
    const s = state.settings;
    const check = checkInvoice(inv, s, clientOf(inv));
    if (check.errors.length) return;
    const number = invoiceNumber(s.numberPrefix, inv.date, s.nextNumber);
    if (state.invoices.some((i) => i.number === number)) { alert(`Invoice number ${number} already exists. Fix the counter in Settings.`); return; }
    const warn = check.warnings.length ? `\n\nWARNING:\n- ${check.warnings.join('\n- ')}` : '';
    if (!confirm(`Finalize as ${number}? It can no longer be edited afterwards.${warn}`)) return;
    inv.number = number;
    inv.status = 'final';
    inv.sender = structuredClone(s);
    inv.client = structuredClone(findClient(inv.clientId));
    s.nextNumber = Number(s.nextNumber) + 1;
    save(); render();
  },
  'delete-invoice'({ inv }) {
    if (!confirm('Delete this draft?')) return;
    state.invoices = state.invoices.filter((i) => i !== inv);
    save(); go('invoices');
  },
  duplicate({ inv }) {
    const copy = { ...structuredClone(inv), id: uid(), status: 'draft', number: '', date: today() };
    delete copy.sender; delete copy.client; delete copy.voidedBy; delete copy.voidedAt;
    state.invoices.push(copy);
    save(); go(`invoice/${copy.id}`);
  },
  print({ inv }) {
    const old = document.title;
    document.title = inv.number ? `${inv.stornoOf ? 'Stornorechnung' : 'Rechnung'} ${inv.number}` : 'Rechnung Entwurf'; // becomes the PDF file name
    window.print();
    document.title = old;
  },
  'apply-setup'() {
    for (const [k, v] of setupParams()) state.settings[k] = k === 'defaultRate' ? parseNumber(v) || 0 : v;
    save(); go('settings');
  },
  'void-unsent'({ inv }) {
    if (inv.status !== 'final' || inv.kind === 'storno') return;
    if (!confirm(`Mark ${inv.number} as void? Only do this if nobody has received it. This cannot be undone.`)) return;
    inv.status = 'void'; inv.voidedAt = today();
    save(); render();
  },
  'void-storno'({ inv }) {
    if (inv.status !== 'final' || inv.kind === 'storno') return;
    const s = state.settings;
    const number = invoiceNumber(s.numberPrefix, today(), s.nextNumber);
    if (state.invoices.some((i) => i.number === number)) { alert(`Invoice number ${number} already exists. Fix the counter in Settings.`); return; }
    if (!confirm(`Cancel ${inv.number} with Stornorechnung ${number}? This cannot be undone.`)) return;
    const storno = {
      id: uid(), status: 'final', kind: 'storno', number, date: today(), clientId: inv.clientId,
      stornoOf: { number: inv.number, date: inv.date },
      subject: inv.subject || '', periodFrom: inv.periodFrom, periodTo: inv.periodTo, rate: inv.rate, grouping: inv.grouping,
      items: inv.items.map((it) => ({ ...it, qty: -Number(it.qty) })),
      entries: [], includeTimesheet: false, notes: '',
      // Same frozen sender and client as the original, so tax treatment and addresses match exactly.
      sender: structuredClone(senderOf(inv)), client: structuredClone(clientOf(inv)),
    };
    state.invoices.push(storno);
    s.nextNumber = Number(s.nextNumber) + 1;
    inv.status = 'void'; inv.voidedAt = today(); inv.voidedBy = number;
    save(); go(`invoice/${storno.id}`);
  },
  'new-client'() {
    const c = { id: uid(), name: '', address: '', vatId: '', rate: 0 };
    state.clients.push(c); save(); go(`client/${c.id}`);
  },
  'delete-client'({ client }) {
    if (state.invoices.some((i) => i.status === 'draft' && i.clientId === client.id)) { alert('This client is used by a draft invoice.'); return; }
    if (!confirm(`Delete ${client.name || 'this client'}?`)) return;
    state.clients = state.clients.filter((c) => c !== client);
    save(); go('clients');
  },
  export() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `invoicing-backup-${today()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  },
};

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) actions[el.dataset.action](current(), el);
});

window.addEventListener('hashchange', () => { importUi = { rows: null, result: null }; render(); window.scrollTo(0, 0); });
render();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
