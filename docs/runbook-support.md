# Support runbook

For the user (the seller) when a shopkeeper calls. Each entry: what they report,
what to ask, what to do. Phone-friendly — no commands the shopkeeper has to type
unless it says so.

## 0. Always ask these three first

1. "ما مكتوب فوق فالشاشة؟" — read me the message at the top of the screen.
2. Which screen were you on?
3. Did anything change recently (new printer, Windows update, power cut)?

## 1. "The app says the trial is finished" / read-only

Cause: no licence, or an invalid one. The banner names the reason.

Fix: get the **Machine ID** from Settings → About (5 groups of 5 characters),
generate a licence for it, copy the `.lic` file to
`%ProgramData%\GroceryPOS\license\`, restart the app.

If the Machine ID has changed on a PC that was licensed: the motherboard or
Windows was replaced. Re-issue the licence against the new ID; the old one is
dead. Keep a record of re-issues per customer.

## 2. "The barcode scanner does nothing"

The scanner is a keyboard. Test it outside the app first: open Notepad, scan a
product, and see if digits appear.

- Nothing in Notepad → hardware or USB port. Not an app problem.
- Digits appear but no Enter at the end → set the scanner to append Enter
  (its manual; usually a configuration barcode).
- Works in Notepad, not in the POS → the cursor is not in the scan field. Press
  the POS shortcut and try again.

## 3. "Nothing prints" / "Arabic prints as squares"

- Print a Windows test page first. If that fails, it is the driver, not us.
- Squares or reversed Arabic → the receipt is printing as ESC/POS text instead
  of through the driver. Check Settings → printing: the receipt printer must be
  a Windows printer, not a COM port. Arabic *requires* the driver path.
- Right half cut off → paper width is set to 80 mm but the printer is 58 mm (or
  the reverse). Settings → paper width.
- The drawer does not open → drawer pulses are ESC/POS and are optional; some
  drawers need the printer's own kick code. Record which printer model needed
  which setting per customer.

## 4. "The totals are wrong"

Before anything else, ask them to read you the receipt and the screen total.
Money is stored as whole centimes and there are tests for the rounding, so a
genuine arithmetic error is unlikely; the usual causes are:

- cash rounding set to 5 DA or 10 DA in Settings (the receipt shows the
  rounding line),
- a line discount the cashier does not remember entering — check the audit log,
- a weighted barcode read as a plain barcode because the prefix setting is
  wrong (Settings → weighted barcode prefix, default `2`).

## 5. "Stock is wrong"

Stock is the sum of a ledger, so it cannot drift on its own. Open the product's
stock card: every movement is listed with its reason and who did it. The usual
truth is an unrecorded waste or an unreceived purchase.

If the *displayed* number disagrees with the stock card, the cache is stale:
Settings → maintenance → check integrity. It compares the cache against the
ledger and repairs it. It also runs automatically at every startup.

## 6. "The app does not open" / "it closed by itself"

1. Restart the PC once.
2. Open `%ProgramData%\GroceryPOS\logs\` and read the newest file's last lines.
   Secrets are redacted, so it is safe to send to you.
3. If the log says the database is newer than the app: they installed an older
   version over a newer one. Install the newer version; never downgrade — the
   app refuses to open a database from a newer build on purpose.
4. If `integrity_check` failed: restore the newest backup from
   `%ProgramData%\GroceryPOS\backups\` (Settings → restore, or copy the file
   with the app closed). Backups are plain SQLite; the newest 30 are kept.

## 7. "I need the data on another PC"

Close the app. Copy the whole `%ProgramData%\GroceryPOS\data\` folder. Install
the app on the new PC, close it, put the folder back, start it. Then issue a new
licence for the new Machine ID. Tell the customer plainly that running two PCs
on one licence is not supported in P1.

## 8. "Sync stopped" (once P2 ships)

Sync failing never stops the shop. Check in this order:

1. Settings → sync: it names the last error and the queue size.
2. Queue growing, error `401` → the sync year expired or the token was revoked.
   Renew, or re-enroll.
3. Error `network` → their internet. Nothing to fix in the app; the queue drains
   by itself when the connection returns. Nothing is lost.
4. Queue growing with `failed` rows → send me the last 20 lines of the log. Do
   not clear the queue; those rows are the only copy of that change in the
   cloud's future.

## 9. Things never to do

- Never edit `grocerypos.sqlite` with an SQL tool on a live shop. Take a backup
  copy and work on that.
- Never delete the `sync_outbox` table to "clean up".
- Never send a customer the licence private key, or a licence generated for a
  different Machine ID "to try".
- Never tell a customer sync is "safer" than their local data. The local
  database is the record; the cloud is a replica.

## 10. Keep a per-customer sheet

Store name · owner ref · Machine ID · licence issue date · sync expiry ·
printer model and paper width · scanner model · Windows version · re-issue
history. Most repeat calls are answered from this sheet alone.
