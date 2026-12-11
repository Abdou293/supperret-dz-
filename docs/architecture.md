# Architecture — GroceryPOS DZ

> This document is the contract the code is written against. When the code and
> this file disagree, that is a bug in one of them.

## 1. What the product is

Three parts, sold separately:

| Part | What it is | Who pays | Network |
|---|---|---|---|
| **A. Desktop** | Windows POS: till, barcodes, stock, receipts | one-time licence per shop | **never needs the internet** |
| **B. Cloud sync** | push-only upload to one shared Supabase project | yearly add-on | optional |
| **C. Owner PWA** | phone dashboard + alerts for the shop owner | included with B | required |

The desktop app is the product. Everything else is an add-on that must be able
to fail, expire or be switched off **without the till stopping**.

## 2. Process boundaries (desktop)

```
┌────────────────────────────────────────────────────────────────┐
│ Electron MAIN process (Node)                                   │
│  src/main/index.ts        ← the ONLY file that imports electron│
│  src/main/app-runtime.ts  ← boots db, holds the session        │
│  src/main/ipc/            ← channel handlers + permission gate │
│  src/main/services/       ← business logic (plain Node)        │
│  src/main/db/             ← better-sqlite3, migrations         │
│  src/main/security/       ← PIN hashing, machine id            │
└───────────────▲────────────────────────────────────────────────┘
                │ ipcMain.handle  (allow-listed channels only)
┌───────────────┴────────────────────────────────────────────────┐
│ PRELOAD  src/preload/index.ts                                  │
│  contextBridge.exposeInMainWorld('api', …)                     │
│  src/preload/api.ts = THE CONTRACT (types + channel list)      │
└───────────────▲────────────────────────────────────────────────┘
                │ window.api.invoke(channel, payload)
┌───────────────┴────────────────────────────────────────────────┐
│ RENDERER (React, sandboxed: no Node, no fs, no database)       │
│  src/renderer/src/screens, components, store, i18n             │
└────────────────────────────────────────────────────────────────┘
```

**Rules enforced by ESLint** (`eslint.config.js`):

- `src/main/services/**`, `src/main/db/**`, `src/main/security/**` may **not**
  import `electron`. That is what lets the entire data layer run under Vitest in
  plain Node. Electron-only capability goes behind `PlatformAdapter`.
- `src/renderer/**` may **not** import `electron`, `better-sqlite3`, any Node
  built-in, or anything under `src/main/`.
- The renderer and the main process share types **only** through
  `src/preload/api.ts`.

**Rules enforced by tests**: `tests/ipc.test.ts` calls every privileged channel
with no session and as a cashier, and asserts each one is refused.

### Why the session lives in the main process

`AppRuntime` holds the logged-in `AuthSession`. The renderer never receives a
token and never sends one; it asks *"who am I?"* and gets a copy. A compromised
renderer therefore cannot forge a role — the only thing it can do is call a
channel, and every privileged channel re-reads the session from `AppRuntime`.

### Running the tests on Electron's Node

`better-sqlite3` is a native addon compiled for Electron's ABI. `scripts/run-vitest.mjs`
runs Vitest on Electron's own Node binary (`ELECTRON_RUN_AS_NODE=1`), so the
tests exercise the exact native build that ships. No second compile, no drift
between "tested" and "shipped".

## 3. Global data rules

These apply to every table, in the desktop and in the cloud.

1. **Money is an INTEGER number of centimes.** 1 DZD = 100 centimes. Columns end
   in `_centimes`. There is no float anywhere in the money path — see
   `packages/shared/src/money.ts` and its 33 tests.
2. **Quantities are INTEGER thousandths of the selling unit.** 1 piece = 1000,
   0.350 kg = 350. Columns end in `_thousandths`.
3. **Percentages are INTEGER basis points.** 12.5 % = 1250 bp. Columns end in `_bp`.
4. **Timestamps are ISO-8601 UTC strings with milliseconds.** Reports group by
   the shop's *local business day*, which may start at a configurable hour.
5. **Primary keys are UUID v7** — time-sortable, so index inserts stay at the
   right edge of the B-tree and the cloud can page by id.
6. Every business table carries `id`, `store_id`, `device_id`, `created_at`,
   `updated_at`, `deleted_at`.
7. **All tables are `STRICT`.** SQLite rejects a value of the wrong type instead
   of coercing it. This is the single most important guard on money columns.

### Append-only tables

`sales`, `sale_lines`, `sale_payments`, `stock_movements`, `cash_movements`,
`customer_ledger`, `supplier_ledger`, `audit_log`.

Database **triggers** abort any `UPDATE` or `DELETE` on these tables. A void or
a return is a **new document** with `doc_type = 'void' | 'return'` and
`original_sale_id` pointing at the original. A finalized sale is never edited.

### Ledger + cache

Stock is `SUM(stock_movements.qty_thousandths)` for a product — the quantity is
**signed**, so the sum *is* the stock. `product_stock` is a cache that exists
only so the till is fast; `rebuildStockCache()` rewrites it from the ledger, and
the start-up integrity check compares the two and repairs a mismatch
automatically. The same holds for `customers.balance_centimes` /
`customer_ledger` and the supplier pair.

**Derived caches are repaired, never trusted.** Besides `product_stock`, the
`product_batches.qty_thousandths` cache and the search index (`product_search_tokens`)
are derived data. `checkIntegrity` verifies all of them at start-up and
`repairDerivedData` rebuilds them from the ledger / catalogue. These caches are
**not synced** (the cloud recomputes them from the synced ledger rows), which
keeps sync payloads small.

### Catalogue, search and import (P1-M2)

- **Search.** One row per word in `product_search_tokens`, indexed on
  `(store_id, token, product_id)`. A query is normalised (Arabic letter forms,
  diacritics, the definite article «ال» and the prefixes «بال/لل/وال») and answered with
  prefix range scans; the longest word drives, the others are `EXISTS` probes.
  Measured at 20 000 products: median 2.6 ms, worst 11 ms (spec: under 100 ms).
- **Stock-take** records the system quantity at count time and applies the
  *variance* as a ledger adjustment, so sales made after counting are not lost.
- **Costs.** Cost fields are `null` in every response unless the caller holds
  `product.view_cost`; the redaction happens in the main process, not the UI.
- **Import** is parse → preview → commit. The file lives in memory only
  (`ImportSessions`), the commit is one transaction, bad rows are skipped and
  reported with their Excel line number. `.xlsx` is read and written by a small
  hardened reader on `fflate` (no SheetJS, which has open advisories), with
  zip-bomb limits; `.xls` is refused with a message to re-save as xlsx.
- **Performance.** `openDatabase` memoises `prepare()` per SQL text, which took a
  20 000-row import from 9.0 s to 3.0 s.

### The till (P1-M3)

- **One atomic transaction.** `finalizeSale` writes the sale, lines, payments,
  stock movements, cash and credit ledgers, outbox rows and audit entries
  together. The main process re-prices everything from the database; the
  till's totals are never trusted. Prices are tax-inclusive; discounts are a
  percentage XOR an amount, document discounts are spread over lines with the
  largest-remainder method so the parts always add up to the centime.
- **Idempotent.** Each attempt carries a `clientRequestId` (unique per store);
  a retry returns the sale that already exists.
- **FEFO.** Batches are consumed earliest-expiry first; expired batches are
  skipped unless the user holds `pos.sell_expired`. A sale is never blocked by a
  low count (stock may go negative; the alerts screen shows it).
- **Voids and returns are new documents** with negative quantities, pointing at
  the original (`original_sale_id`, `original_line_id`). A sale can be voided once
  and only if nothing was returned; return quantity can't exceed what is left.
  Refunds go back as cash-out or card; the credit part reduces the customer's debt.
- **Shifts.** Expected cash = SUM of the shift's `cash_movements`; closing stores
  counted vs expected. One open shift per till; cashiers sell only into their own.
- **Scanner.** `ScanDetector` (shared, pure) treats keys arriving within 50 ms and
  ended by Enter as a scan. Scale labels (EAN-13, prefix `2`) carry weight in
  grams or a price in dinars; the PLU is registered as a normal barcode.
- **Read-only mode.** Every channel that changes shop data refuses with
  `READ_ONLY_MODE` once the trial has ended without a licence (`WRITE_CHANNELS`).

### Printing (P1-M4)

Receipts and labels are HTML built from database rows in the main process
(`print.service.ts` + shared `receipt.ts`), then printed silently through a hidden
window and the Windows driver (`PlatformAdapter.printHtml`). The renderer sends
only translated captions, which are whitelisted and escaped. Barcodes are drawn
as SVG (`barcode-svg.ts`: EAN-13, else Code 128-B). A failed job becomes
`PRINTER_UNAVAILABLE`, never a crash, and the sale is already saved. The cash
drawer is opened by an empty job when the driver is set to kick the drawer
(`drawer:open`, audited). No raw ESC/POS is used, so any driver works.

### Purchases, suppliers, customer accounts (P1-M5)

`createPurchase` is one transaction: stock enters through the ledger
(`purchase_in`, with batch and expiry), the supplier ledger gets `+total` and
`-paid`, and a drawer payment writes a `cash_movement` (needs an open shift; if
there is none the whole purchase rolls back). Discounts are spread into an
effective unit cost. Supplier and customer balances are cached from their
ledgers and checked by `checkIntegrity`. Collecting a customer debt in cash goes
through the open shift; credit limits and write-offs need `customer.set_credit_limit`.

### Reports and backups (P1-M6)

Reports are read-only SQL over the ledgers (`reports.service.ts`). Because returns
and voids are NEW documents with negative amounts, every net figure is a plain SUM.
Users pick LOCAL calendar days; they are converted to UTC instants once. Cost and
profit columns are `null` unless the user holds `report.profit`. Exports: the
renderer sends the already-translated table (`ExportTable`); the main process
validates its shape and lays it out as `.xlsx`, `.csv`, or an A4 PDF (HTML ->
`printToPDF`, every string escaped). Backups use SQLite's online backup API, are
opened and integrity-checked before being trusted, and are written under unique
names. Restore never touches the live file: the chosen copy is validated, a
`before-restore` backup is taken, the file is staged as `db/restore-pending.db`,
and `applyPendingRestore` swaps it in at the next start before the database opens.
Backups are never blocked by read-only (expired trial) mode.

### Demo mode and measured performance (P1-M8)

Demo is a SECOND data folder (`<data>/demo/`, its own database, backups and logs),
chosen at start by a flag file in the real data root (`demo:set` writes it and
restarts). The real database is not opened while demo runs, so nothing the demo does
can reach real data or, later, the sync queue. It is filled once with the generated
catalogue and 10 days of sales made through the real sale path; the owner PIN is
shown on the login screen. Licence status in demo is never read-only.
Measured in `tests/perf.test.ts` (this container): a 3-line sale ~1.3 ms, a 25-line
sale ~4 ms, sales/products/stock reports and the dashboard under 10 ms with ~700
sales, backup of a 17 MB database ~90 ms; product search p95 < 100 ms at 20 000
products (`catalog-scale.test.ts`). A process killed mid-transaction leaves the
database consistent with no half-written rows (power-cut test).

### The sync outbox

Every change to a synced table writes one `sync_outbox` row **inside the same
transaction as the change itself**. If the transaction committed, the intent to
sync committed with it; if it rolled back, nothing is queued. `seq` is an
`AUTOINCREMENT` integer, so ordering is strict per device even if the clock
moves backwards. `id` is a UUID so retries are idempotent.

`sanitizeForSync()` strips columns that must never leave the machine — above all
`users.pin_hash` and `users.pin_salt`. The cloud has no business holding the
credential that opens a shop's till.

## 4. Where the data lives

| Path (Windows) | What |
|---|---|
| `%ProgramData%\GroceryPOS\db\shop.db` | the SQLite database (WAL) |
| `%ProgramData%\GroceryPOS\backups\` | automatic + manual backups |
| `%ProgramData%\GroceryPOS\logs\` | rotating logs (2 MB × 5) |
| `%ProgramData%\GroceryPOS\images\` | product images |
| `%ProgramData%\GroceryPOS\exports\` | CSV / Excel / PDF exports |
| `%ProgramData%\GroceryPOS\license.key` | the signed licence |

**Never the install folder.** Reinstalling or updating must not be able to
delete a shop's sales history. Override with `GROCERYPOS_DATA_DIR` (tests do).

### SQLite pragmas

| Pragma | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | the UI reads while a sale is written; survives a kill |
| `synchronous` | `FULL` | a committed sale survives a power cut — shops have no UPS |
| `foreign_keys` | `ON` | a sale line can never point at a missing product |
| `busy_timeout` | `5000` | ride out a momentary lock instead of failing |
| `cache_size` | `-16000` (16 MB) | comfortable on a 4 GB shop PC |
| `auto_vacuum` | `INCREMENTAL` | the file does not grow forever |
| `trusted_schema` | `OFF` | hardening |

Transactions use `BEGIN IMMEDIATE` (`withTransaction`): the write lock is taken
up front, so two writers fail fast instead of deadlocking mid-sale. Nested calls
reuse the outer transaction — that is what lets `finalizeSale` compose smaller
services and still be **one** atomic write.

## 5. Migrations

Forward-only, numbered, one SQL file each, listed in
`src/main/db/migrations/index.ts`.

- **Append only.** Never edit a migration that has shipped: the runner stores a
  SHA-256 of each applied migration and refuses to start if one changed.
- Each migration runs in **one transaction** — a crash leaves the database at the
  previous version, never half-migrated.
- A database **newer** than the build refuses to open, with a message telling the
  shop to install the newer version. A silent downgrade would lose data.

## 6. Security model (desktop)

| Threat | Control |
|---|---|
| Cashier voids sales to pocket cash | `pos.void_sale` permission + mandatory reason + append-only audit log |
| Cashier guesses the owner PIN | scrypt (N=16384) + 5 attempts then a 5-minute lock + every attempt audited |
| Renderer compromised (bad paste, XSS in a product name) | `contextIsolation`, no `nodeIntegration`, CSP `default-src 'none'`, allow-listed channels, permissions re-checked in main |
| Licence copied to another PC | licence is bound to a hashed hardware machine id, verified offline with an embedded Ed25519 public key (P1-M7) |
| Database stolen on a USB stick | PIN hashes are salted + scrypt; the PIN is not the data's confidentiality boundary — physical access to the shop PC is |
| Cloud tenant reads another tenant's data | Supabase RLS on `owner_id`, proven by automated tests (P2-M1) |

The full threat model is in [`threat-model.md`](./threat-model.md).

## 7. Milestones

| Milestone | Scope | State |
|---|---|---|
| **P1-M1** | monorepo, DB + migrations, i18n, login/roles, audit | ✅ done |
| **P1-M2** | products, categories, stock ledger, stock-take, CSV/Excel import | ✅ done |
| **P1-M3** | POS, barcode scanner, payments, shifts | ✅ done |
| **P1-M4** | receipt + label printing, cash drawer | ✅ done |
| **P1-M5** | purchases, suppliers, customer credit | ✅ done |
| **P1-M6** | reports, dashboard, backups | ✅ done |
| **P1-M7** | licensing, NSIS installer, USB_PACKAGE | ✅ done |
| **P1-M8** | hardening, performance, demo mode — **stop and test** | ✅ done — Phase 1 complete |
| P2-M1…M6 | Supabase schema + RLS, sync, rollups, owner PWA, push, admin | |
| P3-M1…M2 | multi-store transfers, offline updates, diagnostics | |
