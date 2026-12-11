# Licensing

Status: **implemented in P1-M7** — `security/license-verify.ts` (app, offline),
`tools/license-generator/` (vendor CLI), shared format in `license-format.ts`,
activation over IPC (`license:apply`) and the Settings -> Licence card.
Differences from the first design, all deliberate: the machine ID has no checksum
(the generator checks its shape: 25 characters from the app's alphabet), and
`init` writes the public key into `security/license-key.ts` for you. The build
embeds whatever key is in that file, so run `init` BEFORE `npm run usb`.
The app also remembers the latest date it has ever seen, so setting the PC clock
back extends neither the trial nor a sync year.

## Goals

- The shop is licensed **fully offline**. No activation server, no phone call,
  no internet — ever. A licence is a text file (or a pasted string) the user
  gives the shopkeeper on the USB stick.
- The core POS is sold **once per shop, for life**. Cloud sync is a **separate
  yearly feature** inside the same licence.
- A licence must not work on a different PC.
- The app must never contain anything that lets someone else mint licences.

## Machine ID

`machine-id.ts` builds a stable hardware fingerprint:

| OS | Sources, in order |
|---|---|
| Windows | `Win32_ComputerSystemProduct.UUID`, then `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` |
| Linux | `/etc/machine-id` |
| macOS | `IOPlatformUUID` from `ioreg` |

The collected strings are hashed (SHA-256) and rendered as 5 groups of 5
characters from an alphabet with no `0/O`, `1/I/l`, `2/Z`, `5/S`, `8/B` — so it
can be read over the phone without mistakes:

```
MACHINE ID:  7KQX4-H9MRT-CVFD3-PWNJ6-XGTY7
```

It survives a Windows reinstall of the *app*, a new monitor, a new printer and a
changed hostname. It does **not** survive a motherboard swap or a fresh Windows
install — that is deliberate, and the support runbook covers re-issuing.

## Licence file

A licence is JSON + a detached Ed25519 signature, base64url-encoded into one
block of text:

```json
{
  "v": 1,
  "license_id": "0193f2c1-7a3e-7b21-9f44-3a5c8e9d1b02",
  "store_name": "محل الأمل",
  "owner_ref": "OWN-0042",
  "machine_id": "7KQX4-H9MRT-CVFD3-PWNJ6-XGTY7",
  "issued_at": "2026-12-09T10:00:00.000Z",
  "core": { "valid": "lifetime" },
  "features": {
    "sync": { "expires_at": "2027-12-09T00:00:00.000Z" }
  }
}
```

- `core.valid` is always `"lifetime"` in the product being sold. The field
  exists so a time-limited demo or a rental deal is possible without a new
  format.
- `features` is a map. `core` is implicit and always present. `sync` is the only
  paid add-on today; each feature carries its own expiry.
- The wire format is `GPOS1.<base64url(json)>.<base64url(signature)>`, wrapped at
  72 characters in the `.lic` file so it survives Notepad and WhatsApp.

## Verification (in the app)

The desktop embeds the **public** key only. Verification is pure, synchronous
and offline:

1. Split the three parts; reject anything that is not `GPOS1`.
2. Verify the Ed25519 signature over the exact JSON bytes. Any change to a
   single character fails here.
3. Compare `machine_id` with the locally computed one — case-insensitive,
   separators ignored.
4. `core` → licensed for life.
5. For each feature, compare `expires_at` with **the later of** the system clock
   and the highest date the app has ever seen (stored in `app_meta`). Turning
   the PC clock back does not extend a sync year.

Outcomes the UI must handle (all already modelled in `LicenseStatus`):

| Status | Meaning | App behaviour |
|---|---|---|
| `trial` | no licence, within 14 days of first run | everything works, countdown banner |
| `expired_trial` | no licence, past 14 days | **read-only**: can read and print reports, cannot sell |
| `licensed` | valid signature, right machine | normal |
| `invalid` | bad signature, wrong machine, corrupt | read-only + a clear Arabic message naming the reason |
| `sync_expired` | core fine, `sync` past its date | POS normal, sync switched off, banner |

Read-only is enforced in the **main process** in every write handler, not by
hiding buttons.

## Generator (`tools/license-generator/`, user-only, never shipped)

```bash
npm run license:gen -- init                 # first run: creates the key pair
npm run license:gen -- new \
  --store "محل الأمل" --owner OWN-0042 \
  --machine 7KQX4-H9MRT-CVFD3-PWNJ6-XGTY7 \
  --sync 2027-12-09 \
  --out ./out/OWN-0042.lic
npm run license:gen -- verify ./out/OWN-0042.lic
```

- `init` generates the Ed25519 pair into `tools/license-generator/keys/`, which
  is in `.gitignore`, and prints a **loud warning**: back this up, never commit
  it, never put it on a customer's machine. Losing it means no new licences can
  be issued for installs that already trust the matching public key.
- `init` also prints the public key in the exact form to paste into
  `apps/desktop/src/main/security/license-key.ts`.
- `new` refuses to write a licence if the machine ID fails its checksum, if the
  sync date is in the past, or if the store name is empty — mistakes that would
  otherwise be discovered by the shopkeeper.
- The private key is **never** read by the desktop app, the PWA, the Edge
  Functions or any test. Nothing in `apps/` imports from `tools/`.

## Tests required before P1-M7 is called done

| Case | Expected |
|---|---|
| valid licence, right machine | `licensed` |
| one character of the JSON changed | `invalid` (signature) |
| signature from a different key pair | `invalid` |
| correct licence, different machine ID | `invalid` (machine) |
| `sync` expiry in the past | `licensed` + `sync_expired` |
| clock moved back below a seen date | still `sync_expired` |
| truncated / empty / non-`GPOS1` text | `invalid`, no crash |
| no licence, day 1 / day 13 / day 15 | `trial` / `trial` / `expired_trial` |
| read-only state | every write IPC handler refuses |

## Demo mode

Separate from licensing, and never confused with it: demo mode fills a **second
database file** with fake products and sales so the user can show the product
without touching a real shop's data. The window carries a permanent "DEMO"
marker, and demo data is never queued for sync.
