# Deployment

Status: the build pipeline runs today (`npm run build` produces the three
bundles and the Playwright smoke test drives the real app). The **installer**
and the `USB_PACKAGE/` are built in **P1-M7**; §8.4 of the spec is answered in
full there. This file is the current, true state plus the plan.

## What exists now

```bash
npm install                 # once, at the repo root (npm workspaces)
npm run typecheck           # both tsconfigs, zero errors
npm run lint                # ESLint flat config, zero errors
npm run test                # shared + desktop suites
npm run build               # electron-vite: main, preload, renderer
npm run dev                 # runs the app with hot reload
npm --workspace apps/desktop run smoke   # builds, then drives the real app
```

`npm run test` for the desktop app does **not** run on plain Node: `better-sqlite3`
is compiled for Electron's ABI, so `scripts/run-vitest.mjs` launches Vitest on
Electron's own Node with `ELECTRON_RUN_AS_NODE=1`. Tests therefore exercise the
exact native binary that ships.

## Installer (P1-M7)

Target: **one** `Setup.exe`, NSIS, x64, no internet needed, per-machine install.

```bash
npm run build:win           # → apps/desktop/release/GroceryPOS-Setup-<version>.exe
```

electron-builder configuration decisions already fixed:

- `oneClick: false`, `perMachine: true`, `allowToChangeInstallationDirectory: true`
- `target: nsis`, `arch: x64` only (a 2019 shop PC is x64; no ia32 build to test)
- Arabic and French in the installer's language list, Arabic first
- the app is **not** signed in P1. Windows SmartScreen will warn on first run;
  the Arabic README tells the shopkeeper exactly what to click. Code signing is
  a cost decision for the user, noted in `runbook-support.md`.

## Data locations (never the install folder)

| Path | Contents |
|---|---|
| `%ProgramData%\GroceryPOS\data\grocerypos.sqlite` | the shop's database |
| `%ProgramData%\GroceryPOS\backups\` | daily backups, newest 30 kept |
| `%ProgramData%\GroceryPOS\logs\` | rotating logs, 2 MB × 5 |
| `%ProgramData%\GroceryPOS\license\` | the `.lic` file |

Uninstalling the app does **not** delete `%ProgramData%\GroceryPOS`. That is
deliberate: a reinstall must find the shop's data where it left it.
`GROCERYPOS_DATA_DIR` overrides the root, which is how the tests and demo mode
get their own directory.

## USB_PACKAGE (P1-M7)

```
USB_PACKAGE/
  Setup.exe                 (built, not committed — it is in .gitignore)
  README_AR.txt             simple Arabic: 6 steps, what to click, what to expect
  CHECKLIST_AR.pdf          one page, printable, for the installer to tick
  licenses/                 the .lic file for this specific shop
```

## Requirements on the shop PC

- Windows 10 or 11, 64-bit
- 4 GB RAM (the app is tested against this; no GPU features assumed)
- 1366 × 768 minimum screen; the UI collapses the sidebar below 1100 px
- a thermal printer with a **Windows driver** installed (80 mm assumed, 58 mm
  configurable). Printing goes through the Windows driver so Arabic shapes
  correctly; ESC/POS is used only for the cash drawer.
- a USB keyboard-wedge barcode scanner (no driver needed)

## Release checklist (run before handing a USB to a customer)

1. `npm run typecheck && npm run lint && npm run test` — all clean.
2. `npm --workspace apps/desktop run smoke` — prints `SMOKE OK`.
3. `npm run build:win` — Setup.exe produced.
4. Install it on a clean Windows VM **with networking switched off**.
5. Complete the first-run wizard, make one sale, print one receipt.
6. Generate the licence for that machine ID, drop it in, confirm `licensed`.
7. Pull the power during a sale; restart; confirm the database is intact and
   the sale is either fully there or fully absent.
8. Copy `USB_PACKAGE/` to the stick and verify `Setup.exe` runs from it.
