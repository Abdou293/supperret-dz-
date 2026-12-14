import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { startDashboard } from './dashboard.js';
import { checkLicense, createKeyPair, IssueError, issueLicense, publicKeyFileText, signUpdate } from './core.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keysDir = join(root, 'keys');
const privateFile = join(keysDir, 'private.pem');
const publicFile = join(keysDir, 'public.b64');
const appKeyFile = resolve(root, '../../apps/desktop/src/main/security/license-key.ts');

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] ?? '';
    if (a.startsWith('--')) out[a.slice(2)] = argv[i + 1] !== undefined && !(argv[i + 1] ?? '').startsWith('--') ? (argv[(i += 1)] ?? '') : 'true';
  }
  return out;
}
const die = (message: string): never => {
  process.stderr.write(`\nERROR: ${message}\n`);
  process.exit(1);
};

function init(): void {
  if (existsSync(privateFile)) die(`a key already exists at ${privateFile}. Refusing to overwrite it: licences already issued would stop working on new builds.`);
  const pair = createKeyPair();
  mkdirSync(keysDir, { recursive: true });
  writeFileSync(privateFile, pair.privatePem, { mode: 0o600 });
  writeFileSync(publicFile, `${pair.publicB64}\n`);
  writeFileSync(appKeyFile, publicKeyFileText(pair.publicB64));
  process.stdout.write(`
==================================================================
  !!  WARNING / تحذير مهم  !!
  Your PRIVATE signing key was created here:
    ${privateFile}
  - BACK IT UP NOW (USB stick kept away from the shop, password manager).
  - NEVER commit it to git. NEVER copy it to a customer PC or the USB package.
  - If you lose it you can never issue licences for builds that trust it.
  احفظ نسخة من هذا الملف الآن في مكان آمن، ولا تعطه لأي أحد ولا تضعه على فلاشة الزبون.
==================================================================

The matching PUBLIC key was written into:
  ${appKeyFile}
Now rebuild the app (npm run build:win) so Setup.exe trusts your licences.
`);
}

function newLicense(a: Record<string, string>): void {
  if (!existsSync(privateFile)) die('no key yet. Run:  npm run license:gen -- init');
  const owner = a.owner ?? '';
  try {
    const { text, payload } = issueLicense({
      privatePem: readFileSync(privateFile, 'utf8'),
      storeName: a.store ?? '',
      ownerRef: owner,
      machineId: a.machine ?? '',
      syncExpiresOn: a.sync ?? null,
    });
    const out = resolve(a.out ?? join(root, 'out', `${owner.replace(/[^A-Za-z0-9_-]/g, '_')}.lic`));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    process.stdout.write(`Licence written: ${out}\n  store:   ${payload.store_name}\n  machine: ${payload.machine_id}\n  sync:    ${payload.features.sync?.expires_at.slice(0, 10) ?? 'none'}\n  id:      ${payload.license_id}\nGive this file to the shopkeeper (USB / WhatsApp). It works on that PC only.\n`);
  } catch (error) {
    die(error instanceof IssueError ? error.message : String(error));
  }
}

function verifyFile(file: string | undefined): void {
  if (file === undefined || !existsSync(file)) die('usage: verify <file.lic>');
  const pub = existsSync(publicFile) ? readFileSync(publicFile, 'utf8').trim() : '';
  const payload = pub === '' ? null : checkLicense(readFileSync(file as string, 'utf8'), pub);
  if (payload === null) die('INVALID: the signature does not match your key (or the file is damaged).');
  else process.stdout.write(`VALID\n  store: ${payload.store_name}\n  owner: ${payload.owner_ref}\n  machine: ${payload.machine_id}\n  sync: ${payload.features.sync?.expires_at.slice(0, 10) ?? 'none'}\n`);
}

function signUpdateFile(a: Record<string, string>): void {
  if (!existsSync(privateFile)) die('no key yet. Run:  npm run license:gen -- init');
  const file = a.file ?? '';
  if (file === '' || !existsSync(file)) die('usage: update --file path\\Setup.exe --version 1.2.0 [--notes "text"]');
  try {
    const bytes = readFileSync(file);
    const text = signUpdate({ privatePem: readFileSync(privateFile, 'utf8'), version: a.version ?? '', fileName: basename(file), sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, ...(a.notes === undefined ? {} : { notes: a.notes }) });
    const out = join(dirname(resolve(file)), 'update.manifest');
    writeFileSync(out, text);
    process.stdout.write(`Update manifest written: ${out}\nCopy BOTH files to the USB stick: ${basename(file)} and update.manifest\n`);
  } catch (error) {
    die(error instanceof IssueError ? error.message : String(error));
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'init') init();
else if (cmd === 'new') newLicense(args(rest));
else if (cmd === 'verify') verifyFile(rest[0]);
else if (cmd === 'update') signUpdateFile(args(rest));
else if (cmd === 'dashboard') startDashboard(root, Number(args(rest).port ?? '4711'));
else
  process.stdout.write(`GroceryPOS licence generator (vendor only)
  init                                   create your signing key (once)
  new --store "NAME" --owner OWN-0001 --machine XXXXX-XXXXX-XXXXX-XXXXX-XXXXX [--sync 2027-12-31] [--out file.lic]
  dashboard [--port 4711]                open the local licence dashboard in your browser
  verify file.lic
  update --file Setup.exe --version 1.2.0 [--notes "text"]   sign an offline update for the USB stick
`);
