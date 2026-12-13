# Threat model

Short, concrete, and limited to what this product actually faces. Written in
P1-M1; revisited at P1-M7 (licensing) and P2-M1 (cloud).

## What we are protecting

| Asset | Where it lives | Worst case if lost |
|---|---|---|
| The shop's sales and stock history | SQLite on the shop PC | the owner loses the business record; unrecoverable without backups |
| Customer debts (كريدي) | same | money disputes with customers |
| Staff PINs | scrypt hashes in SQLite | a cashier impersonates the owner |
| The licence private key | the user's own PC, outside git | anyone could mint free licences forever |
| Supabase service-role key | Edge Function secrets only | full read/write of **every** customer's data |
| Owner A's cloud data | Supabase, one shared project | cross-tenant leak — the single worst outcome |

## Who we defend against

1. **A dishonest cashier** — the realistic, everyday attacker. Wants to void a
   sale, give a discount, open the drawer, or delete evidence.
2. **A shop PC that is stolen or resold.**
3. **Someone who copies the USB stick** and wants free installs.
4. **Another paying customer** of the cloud service, honest or not, whose data
   must never meet owner A's.
5. **Anyone on the network between the shop and Supabase.**
6. We do **not** defend against an attacker with Administrator rights on the
   shop PC, physical access to the running machine, or the owner themselves.
   An owner who wants to falsify their own books can edit the SQLite file with
   free tools. That is accepted: the product protects the owner from staff, not
   the state from the owner.

## Threats and what is actually implemented

| # | Threat | Control | Where | Proven by |
|---|---|---|---|---|
| T1 | Cashier does an owner-only action | permission matrix re-checked in the main process on every privileged channel | `permissions.ts`, `auth.service.ts`, `ipc/handlers.ts` | `ipc.test.ts` calls privileged channels as a cashier and asserts `PERMISSION_DENIED` |
| T2 | Cashier guesses the owner PIN | scrypt (N=16384) + per-user salt, 5 attempts then a 5-minute lock, every attempt audited | `security/pin.ts`, `auth.service.ts` | `auth.test.ts` (lockout, attempts left, audit rows) |
| T3 | Weak PIN (1111, 1234) | policy rejects short, non-digit, all-same and sequential PINs, in both the wizard and the service | `pin.ts`, `pin-policy.ts` | `pin.test.ts`, `contract.test.ts` keeps the two in step |
| T4 | Staff hide what they did | `audit_log` is append-only by SQL trigger; voids and returns require a reason | `001_init.sql`, `audit.service.ts` | `db.schema.test.ts` asserts UPDATE/DELETE abort |
| T5 | Edit or delete a finalized sale | sales, lines, payments, stock, cash and ledgers are append-only by trigger; a void is a new document | `001_init.sql` | `db.schema.test.ts` |
| T6 | Renderer code reaches the database or the filesystem | `contextIsolation: true`, `nodeIntegration: false`, allow-listed IPC in the preload, strict CSP, ESLint bans Node/Electron imports in the renderer | `main/index.ts`, `preload/`, `index.html`, `eslint.config.js` | lint is a release gate; `ipc.test.ts` asserts every channel is handled and no extra channel exists |
| T7 | A session token is stolen from the renderer | there is no token in the renderer — the session lives in the main process and is identified by nothing the renderer can forge | `app-runtime.ts` | by construction; documented in `architecture.md` |
| T8 | Power cut mid-sale | `synchronous=FULL`, WAL, one `BEGIN IMMEDIATE` transaction per sale, dirty-shutdown marker checked at startup | `db/connection.ts`, `app-runtime.ts` | `store.test.ts` proves a failed first-run rolls back completely |
| T9 | Silent data corruption | `PRAGMA integrity_check` + `foreign_key_check` at startup, stock cache compared against the ledger and repaired | `db/integrity.ts` | test corrupts the cache and asserts detection + repair |
| T10 | Free installs from a copied USB | Ed25519-signed licence bound to the machine ID; public key only in the app | P1-M7, `licensing.md` | licence test matrix (P1-M7) |
| T11 | Licence forged or edited | signature over the exact JSON bytes; any change fails | P1-M7 | tampered-licence test |
| T12 | Clock rolled back to extend sync | expiry compared against the highest date ever seen, stored in `app_meta` | P1-M7 | clock-rollback test |
| T13 | PIN hashes leak to the cloud | `REDACTED_COLUMNS` strips hash, salt, algo, params, lock state before anything is queued | `outbox.service.ts` | `outbox.test.ts` asserts the hash is absent from every payload |
| T14 | **Owner A reads owner B's data** | RLS `using`/`with check` on `owner_id` for every table, `security_invoker` views, per-store Realtime, store-scoped JWT | P2-M1 | cross-tenant suite: owner A must count 0 rows of owner B's, via tables, views, Edge Functions and Realtime. Release blocker. |
| T15 | Service-role key leaks | it exists only as an Edge Function secret; the desktop and the PWA hold a store token / anon key | P2 | grep gate in CI over `apps/`; `.env` files are gitignored |
| T16 | Enrollment endpoint abused | single-use expiring codes, rate limit per IP and per code, every attempt logged | P2-M1 | rate-limit test |
| T17 | Network eavesdropping | HTTPS only; no custom crypto on the wire | P2 | — |
| T18 | Admin powers reachable from a shop or owner login | the admin panel is a separate app with its own login; no owner or store token grants any admin capability; no admin endpoint is callable with a store token | P3 | admin isolation tests |
| T19 | Secrets committed to git | `.gitignore` covers `.env*` (except `.env.example`) and `tools/license-generator/keys/`; no key material in source | repo | reviewed at every milestone commit |
| T20 | Backup stolen from the USB stick | accepted for P1: backups are plain SQLite so the owner can always recover them. Optional passphrase encryption is a P2 decision, and would mean a lost passphrase equals lost data. | — | — |

## Deliberate non-goals

- No anti-debugging, no obfuscation, no DRM beyond the signed licence. A
  determined attacker with the binary will get past it; the licence exists to
  keep honest shops honest and to make resale of the USB pointless for a
  non-technical reseller.
- No encryption of the local database. The shopkeeper must be able to recover
  their own data with a stock SQLite tool if this product disappears. That is a
  feature for the customer and a stated limitation here.
- No cloud authentication for the desktop. The desktop never logs a *person*
  into Supabase; it carries a store token with the narrowest possible claims.

## Review triggers

Re-read this file and update it when: a new IPC channel is added that writes
data; the licence format changes; any Supabase table, view, policy or Edge
Function is added; the admin panel gains a capability; or a backup format
changes.


## Cloud and updates (added P2/P3)

| Threat | Control (and where it is tested) |
|---|---|
| Owner A reads owner B's rows | RLS on every cloud table with `owner_id`; functions take owner/store from the signed token, never the body (`supabase/tests/rls_*.sql`, 99 checks; `supabase/functions/tests`) |
| The vendor (admin) reads a shop's sales | No admin policy exists on `sync_rows`; asserted by test |
| Stolen / leaked store token | Tokens are HS256 with a secret only the Edge Functions hold, carry `jti`, are checked against `store_tokens.revoked_at` on EVERY call, scoped to one store; revoke with one SQL statement (no admin screen yet) |
| Enrolment code guessing | Codes are 12 hex chars, single use, 72 h, stored hashed; 10 failures/hour per IP then 429 (failures are logged outside the failing transaction: tested) |
| A till replays or reorders a batch | Idempotent by outbox id (`sync_applied`), atomic per batch, ordered by `seq` |
| Compromised owner phone login | Owner can only read his rows and queue 5 command kinds for his own stores; the desktop validates every command again (price range, product exists) and audits it |
| Fake / downgraded / swapped update | Update manifest signed with the vendor Ed25519 key, newer version only, installer SHA-256 + size checked, plain `.exe` name only; backup taken first |
| PIN hashes in the cloud | Redacted before queueing; a joined till has NO PIN until set locally; `setPin` works unauthenticated only while nobody on that PC has a PIN |
| Diagnostics leaking secrets | Bundle has health facts and a log tail only; tests assert no token/PIN/owner name |

Known residual risks: the store token lives in the shop PC's SQLite file (an Administrator on that PC can read it; revoke if a PC is stolen);
the push function and Realtime need a one-time check on a real project.
