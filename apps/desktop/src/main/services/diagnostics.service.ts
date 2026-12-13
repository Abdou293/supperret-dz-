import { existsSync, readFileSync } from 'node:fs';
import { arch, platform, release, totalmem } from 'node:os';
import { checkIntegrity } from '../db/integrity.js';
import { LATEST_VERSION } from '../db/migrations/index.js';
import type { AppContext } from './context.js';
import { outboxCounts } from './outbox.service.js';
import { syncStatus } from './sync.service.js';

/**
 * A support bundle the shopkeeper can send on WhatsApp. It contains health facts and the tail of the log;
 * it NEVER contains PIN data, sync tokens, the licence text, or any customer/sales rows.
 */
export function buildDiagnostics(ctx: AppContext, extra: { machineId: string; licenseState: string }): string {
  const integrity = checkIntegrity(ctx.db);
  const counts = (table: string): number => (ctx.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
  const s = syncStatus(ctx);
  const o = outboxCounts(ctx.db);
  let logTail: string[] = [];
  try { if (existsSync(ctx.log.file)) logTail = readFileSync(ctx.log.file, 'utf8').split('\n').slice(-200); } catch { /* unreadable log is not worth failing for */ }
  const bundle = {
    generated_at: ctx.now(),
    app: { version: ctx.appVersion, device_id: ctx.deviceId, machine_id: extra.machineId, license: extra.licenseState },
    system: { os: `${platform()} ${release()}`, arch: arch(), memory_mb: Math.round(totalmem() / 1048576) },
    database: { schema_version: LATEST_VERSION, integrity_ok: integrity.ok, problems: integrity.problems.slice(0, 20), fk_violations: integrity.foreignKeyViolations.length, stock_mismatches: integrity.stockMismatches.length, balance_mismatches: integrity.balanceMismatches.length,
      rows: { products: counts('products'), sales: counts('sales'), customers: counts('customers'), users: counts('users') } },
    sync: { enrolled: s.enrolled, paused: s.paused, last_ok_at: s.lastOkAt, last_error: s.lastError, pending: s.pending, parked: s.parked, conflicts: s.conflicts, outbox: o },
    log_tail: logTail.map((l) => l.replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 500)),
  };
  return JSON.stringify(bundle, null, 2);
}
