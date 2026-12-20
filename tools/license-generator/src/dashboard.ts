import { createServer, type ServerResponse } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkLicense, IssueError, issueLicense } from './core.js';
import { PAGE } from './dashboard-page.js';

/**
 * Local licence dashboard. Listens on 127.0.0.1 ONLY (never reachable from the network),
 * rejects foreign Host headers (DNS rebinding) and requires a per-run token on every
 * POST (CSRF). The private key never leaves this PC.
 */
export interface Entry { license_id: string; store: string; owner: string; machine: string; sync: string | null; issued_at: string; text: string }

export function startDashboard(root: string, port: number): void {
  const privateFile = join(root, 'keys', 'private.pem');
  const publicFile = join(root, 'keys', 'public.b64');
  const outDir = join(root, 'out');
  const registerFile = join(outDir, 'register.json');
  const token = randomBytes(24).toString('hex');
  const load = (): Entry[] => (existsSync(registerFile) ? (JSON.parse(readFileSync(registerFile, 'utf8')) as Entry[]) : []);
  const save = (list: Entry[]): void => { mkdirSync(outDir, { recursive: true }); writeFileSync(registerFile, JSON.stringify(list, null, 2)); };
  const send = (res: ServerResponse, code: number, body: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const repoRoot = join(root, '..', '..');
  let job: { name: string; log: string; running: boolean; code: number | null; proc: ChildProcess | null } = { name: '', log: '', running: false, code: null, proc: null };
  const run = (name: string, cmd: string, args: string[], cwd: string, shell: boolean): boolean => {
    if (job.running) return false;
    job = { name, log: '', running: true, code: null, proc: null };
    const p = spawn(cmd, args, { cwd, shell, windowsHide: true });
    job.proc = p;
    const add = (c: Buffer): void => { job.log = (job.log + c.toString('utf8')).slice(-20000); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    p.on('error', (e) => { job.log += `\nERROR: ${e.message}`; job.running = false; job.code = 1; });
    p.on('close', (c) => { job.running = false; job.code = c ?? 1; });
    return true;
  };
  const installerDir = join(repoRoot, 'apps', 'desktop', 'release');

  const server = createServer((req, res) => {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(403); res.end('forbidden'); return; }
    const url = req.url ?? '/';
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:" });
      res.end(PAGE.replace('__TOKEN__', token));
      return;
    }
    if (req.method === 'GET' && url === '/api/state') {
      send(res, 200, { hasKey: existsSync(privateFile), list: load().map(({ text: _t, ...rest }) => rest) });
      return;
    }
    const m = /^\/api\/license\/([0-9a-f-]{36})$/.exec(url);
    if (req.method === 'GET' && m !== null) {
      const e = load().find((x) => x.license_id === m[1]);
      if (e === undefined) { send(res, 404, { error: 'not found' }); return; }
      send(res, 200, { text: e.text, file: `${e.owner.replace(/[^A-Za-z0-9_-]/g, '_')}.lic` });
      return;
    }
    if (req.method === 'POST' && url === '/api/issue') {
      if (req.headers['x-dash-token'] !== token) { send(res, 403, { error: 'bad token' }); return; }
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString('utf8'); if (body.length > 10_000) req.destroy(); });
      req.on('end', () => {
        try {
          if (!existsSync(privateFile)) { send(res, 400, { error: 'لا يوجد مفتاح توقيع بعد. شغّل الأمر: npm run license:gen -- init' }); return; }
          const b = JSON.parse(body) as { store?: string; owner?: string; machine?: string; sync?: string };
          const list = load();
          const machineNorm = String(b.machine ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          const dup = list.find((x) => x.machine.replace(/-/g, '') === machineNorm);
          const owner = (b.owner ?? '').trim() === '' ? `OWN-${String(list.length + 1).padStart(4, '0')}` : String(b.owner);
          const { text, payload } = issueLicense({ privatePem: readFileSync(privateFile, 'utf8'), storeName: String(b.store ?? ''), ownerRef: owner, machineId: String(b.machine ?? ''), syncExpiresOn: b.sync ?? null });
          const entry: Entry = { license_id: payload.license_id, store: payload.store_name, owner: payload.owner_ref, machine: payload.machine_id, sync: payload.features.sync?.expires_at.slice(0, 10) ?? null, issued_at: payload.issued_at, text };
          list.unshift(entry);
          save(list);
          send(res, 200, { text, file: `${entry.owner.replace(/[^A-Za-z0-9_-]/g, '_')}.lic`, warning: dup === undefined ? null : `تنبيه: أصدرت سابقًا ترخيصًا لنفس الجهاز (${dup.store}).` });
        } catch (error) {
          send(res, 400, { error: error instanceof IssueError ? error.message : 'طلب غير صالح' });
        }
      });
      return;
    }
    if (req.method === 'GET' && url === '/api/job') { send(res, 200, { name: job.name, running: job.running, code: job.code, log: job.log }); return; }
    if (req.method === 'POST' && (url === '/api/init' || url === '/api/build' || url === '/api/open-output' || url === '/api/backup-key')) {
      if (req.headers['x-dash-token'] !== token) { send(res, 403, { error: 'bad token' }); return; }
      if (url === '/api/backup-key') {
        if (!existsSync(privateFile)) { send(res, 400, { error: 'لا يوجد مفتاح' }); return; }
        send(res, 200, { text: readFileSync(privateFile, 'utf8'), file: 'grocerypos-PRIVATE-KEY-backup.pem' });
        return;
      }
      if (url === '/api/init') {
        if (existsSync(privateFile)) { send(res, 400, { error: 'المفتاح موجود مسبقًا. لن أستبدله حتى لا تتعطل التراخيص الصادرة.' }); return; }
        send(res, run('إنشاء مفتاح التوقيع', process.execPath, [process.argv[1] ?? '', 'init'], root, false) ? 200 : 409, { ok: true });
        return;
      }
      if (url === '/api/build') {
        if (!existsSync(publicFile)) { send(res, 400, { error: 'أنشئ مفتاح التوقيع أولًا، وإلا لن يقبل التطبيق أي ترخيص.' }); return; }
        send(res, run('بناء Setup.exe', 'npm', ['run', 'build:win'], repoRoot, true) ? 200 : 409, { ok: true });
        return;
      }
      const dir = existsSync(installerDir) ? installerDir : outDir;
      mkdirSync(dir, { recursive: true });
      spawn(process.platform === 'win32' ? 'explorer' : 'xdg-open', [dir], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
      send(res, 200, { ok: true, dir });
      return;
    }
    if (req.method === 'POST' && url === '/api/verify') {
      if (req.headers['x-dash-token'] !== token) { send(res, 403, { error: 'bad token' }); return; }
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString('utf8'); if (body.length > 20_000) req.destroy(); });
      req.on('end', () => {
        const pub = existsSync(publicFile) ? readFileSync(publicFile, 'utf8').trim() : '';
        const p = pub === '' ? null : checkLicense(body, pub);
        send(res, 200, p === null ? { valid: false } : { valid: true, store: p.store_name, machine: p.machine_id });
      });
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`\nلوحة التراخيص تعمل الآن.\nافتح المتصفح على:  http://localhost:${port}\nلإيقافها اضغط Ctrl+C\n`);
  });
}
