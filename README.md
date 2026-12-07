# Germany Invoicing

A small personal invoicing app for freelance work in Germany. It runs entirely in the
browser (phone or desktop), works offline, and can be added to the home screen.

- Import time entries from a **Moco "Stundenauszug" export** (Excel .xlsx or CSV), filtered by date and grouped into invoice lines
- Pick which projects to invoice, or split one export into a separate invoice per project
- Warns when imported hours are already on another invoice
- German invoice layout with the fields § 14 UStG requires, plus an optional timesheet page (Leistungsnachweis)
- VAT (19 %) or Kleinunternehmer (§ 19 UStG) mode
- Sequential invoice numbers; finalized invoices are locked
- Void a finalized invoice: mark it void if never sent, or cancel it with a Stornorechnung if it was
- PDF via the browser's "Print / Save as PDF"
- JSON backup export / import

## Run it

    npm start        # serves the folder at http://localhost:8080
    npm test         # unit tests for the import and money logic

There is no build step and there are no dependencies. To use it on a phone, host the folder
on any static HTTPS host (for example GitHub Pages) and choose "Add to Home Screen".

## Files

| File | What it does |
| --- | --- |
| `lib.js` | Pure logic: CSV/Moco parsing, grouping, totals, validation |
| `app.js` | Screens, storage, events |
| `styles.css` | App styles and the A4 invoice layout |
| `sw.js`, `manifest.webmanifest` | Offline support and home-screen install |
| `test/lib.test.js` | Tests for `lib.js` |

## Limits you should know about

- **Data lives only in the browser's localStorage on one device.** No sync, no server.
  Export backups and keep every PDF you send.
- **This is not GoBD-certified bookkeeping software** and it is not tax advice.
- **No e-invoices (XRechnung / ZUGFeRD).** It produces plain PDFs only.
- The Moco column detection is a guess based on common header names; always compare the
  imported hour total with Moco.
