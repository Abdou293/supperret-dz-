# GroceryPOS — نظام تسيير محلات المواد الغذائية

A grocery-store management system for Algeria, in three parts:

| Part | What it is | How it is sold |
|---|---|---|
| **Desktop** (`apps/desktop`) | Windows POS: scanning, thermal receipts, stock, debts, reports. **Works 100 % offline, forever.** | one-time, per shop, installed from a USB stick |
| **Cloud sync** (`supabase/`) | optional upload of the shop's data to one Supabase project | yearly add-on |
| **Owner app** (`apps/owner-pwa`) | installable phone app: how the shop is doing, alerts | with the sync subscription |

Arabic is the first language (RTL throughout); French is fully supported.
Money is stored as integer centimes, quantities as integer thousandths — never
floating point.

## Repository

```
apps/desktop            Electron + React + TypeScript + SQLite  ← the product
apps/owner-pwa          owner's phone app (Phase 3)
apps/admin              the seller's own admin panel (Phase 3)
packages/shared         money, quantity, ids, permissions, text — no dependencies
supabase/               schema, RLS policies, Edge Functions (Phase 2)
tools/license-generator CLI, for the seller only. Never shipped.
docs/                   architecture, ER diagram, sync, licensing, threat model, runbooks
USB_PACKAGE/            what goes on the customer's USB stick (Phase 1, M7)
```

## Commands

```bash
npm install          # once, at the root (npm workspaces)
npm run dev          # run the desktop app with hot reload
npm run typecheck    # both TypeScript projects, strict
npm run lint         # ESLint — also enforces the architecture boundaries
npm run test         # all test suites
npm run seed         # fill the shop with ~500 demo products (close the app first)
npm run build        # build the desktop bundles
npm run build:win    # build Setup.exe (Windows, x64, NSIS)
```

The desktop tests run on **Electron's** Node, not the system Node, because
`better-sqlite3` is compiled for Electron's ABI. That is handled automatically
by `apps/desktop/scripts/run-vitest.mjs`.

## Current state

**Phase 1, Milestones 1 and 2 are complete and verified.**

- **M1:** project setup, the full SQLite schema with forward-only migrations,
  append-only triggers, the integrity checker, PIN authentication with roles and
  a permission matrix enforced in the main process, the audit log, the sync
  outbox, settings, the first-run wizard, Arabic/French UI, licence/trial plumbing.
- **M2:** products and categories, several barcodes per product (carton = 12
  pieces), indexed Arabic-aware search (about 3 ms median at 20 000 products),
  the stock ledger with batches and expiry dates, receiving, adjustments, waste,
  stock-take with variances, stock alerts, cost prices hidden from users without
  the right, and import from Excel/CSV with a preview and a per-row error report.
- **M3:** the till: scanner detection (fast keys + Enter), weighed-scale and
  price-label barcodes, cart with discounts and price override (by permission),
  cash / card / mixed / credit ("كريدي") payments, shifts with cash count,
  held carts, returns and voids as new documents, F-keys, and a scanner
  simulator for testing without hardware.
- **M4:** receipts (58/80 mm) and shelf labels (EAN-13 / Code 128 barcodes) through
  any Windows printer driver, preview before printing, optional auto-print,
  reprint marked as a copy, cash-drawer kick through the printer driver.
- **M5:** purchase invoices (batch, expiry, cost, discount, paid now / owed),
  supplier accounts and payments (optionally from the cash drawer), customer
  accounts with credit limits, debt collection, write-offs and statements.
- **M6:** a real dashboard (today, 7-day chart, top products, debts, last backup),
  reports (sales, products, stock value, cash/shifts, debts) with Excel and PDF
  export, and backups: daily automatic copy, manual copy, copy to USB, and a
  safe restore that is checked first and applied at the next start.
- **M7:** offline licensing (Ed25519-signed, tied to the PC's Machine ID; 14-day
  trial then read-only), a vendor-only licence generator, a Windows NSIS installer
  config, `npm run usb` to produce `USB_PACKAGE/Setup.exe`, and an Arabic owner guide
  (`docs/USER_GUIDE_AR.md`).
- **M8:** demo mode (an isolated fake shop with ~500 products and 10 days of sales, a
  permanent DEMO bar, never read-only, never touches the real database), window
  hardening (every permission request refused), and measured performance and
  power-cut tests.

**Phase 2/3 (built and tested locally; NOT yet run against a real Supabase project):**
vendor admin panel (`apps/admin`, password + authenticator code), cloud schema with RLS
(`supabase/migrations`), enrolment codes and revocable store tokens, Edge Functions,
desktop sync (push, other tills' changes, joining an extra till, per-till receipt numbers),
owner phone app (`apps/owner-pwa`), remote price change, push-subscription table,
signed offline updates, diagnostics bundle. Demo mode is disposable and capped.
Not built: multi-store stock transfers, retention jobs, device-revocation screen.

Verified by: `npm run lint` clean, `npm run typecheck` clean, **521 automated checks**:
157 shared + 330 desktop tests (vitest), 7 admin, 7 owner-app, 10 Edge Function tests, and
**99 SQL checks on a throw-away local Postgres** (`bash supabase/tests/run.sh`) proving
owner A cannot read owner B's rows; `npm run build` succeeding, and a Playwright smoke test
that drives the real built application end to end.

**Start here:** `docs/FINAL_GUIDE_AR.md` (build Setup.exe, licences, cloud setup, onboarding, checklist).

See `docs/architecture.md` for the milestone table.

## Documentation

| File | What it answers |
|---|---|
| `docs/architecture.md` | processes, boundaries, data rules, pragmas, migrations |
| `docs/er-diagram.md` | every table and relationship (mermaid) |
| `docs/sync-protocol.md` | outbox, enrollment, push/pull, retention, tenant isolation |
| `docs/licensing.md` | machine ID, licence format, offline verification, the generator |
| `docs/threat-model.md` | what we protect, from whom, with what — and what we do not |
| `docs/deployment.md` | build, installer, data locations, release checklist |
| `docs/runbook-support.md` | what to do when a shopkeeper calls |
| `docs/FINAL_GUIDE_AR.md` | the seller's step-by-step guide (Arabic) |
| `docs/ADMIN_PANEL.md` | the vendor admin panel |

## Security rules that are not negotiable

- The Supabase **service-role key never leaves an Edge Function**. Not in the
  desktop app, not in the phone app, not in git.
- Row Level Security on `owner_id` for every cloud table, with automated tests
  proving owner A cannot reach owner B's data through tables, views, Realtime or
  Edge Functions.
- The licence **private key** lives only on the seller's machine, outside git.
  The app ships the public key.
- PIN hashes are stripped from everything that leaves the shop PC.
