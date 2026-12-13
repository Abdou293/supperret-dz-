import type { CloudCommand } from '@main/services/sync.service.js';
import { SyncAuthError, SyncNetworkError, type EnrollResult, type PeerRow, type PushResult, type PushRow, type SyncTransport } from '@main/services/sync.service.js';

/** An in-memory cloud with the SAME rules as supabase/migrations (idempotent batches, latest state per row, peer pull). */
export class FakeCloud {
  seq = 0;
  rows = new Map<string, PeerRow & { storeKey: string; outboxId: string }>();
  applied = new Set<string>();
  tokens = new Map<string, { storeKey: string; deviceId: string; revoked: boolean }>();
  codes = new Map<string, { storeKey: string | null }>();
  /** Failure injection. */
  down = false;
  dropNextReply = false;
  allowed = new Set(['stores', 'categories', 'products', 'product_barcodes', 'product_batches', 'stock_movements', 'shifts', 'cash_movements', 'suppliers', 'customers', 'customer_ledger', 'supplier_ledger', 'sales', 'sale_lines', 'sale_payments', 'purchases', 'purchase_lines', 'stocktakes', 'stocktake_lines', 'users', 'audit_log']);

  commandQueue: (CloudCommand & { status: string })[] = [];
  queueCommand(c: CloudCommand): void { this.commandQueue.push({ ...c, status: 'pending' }); }

  issueCode(code: string, storeKey: string | null): void { this.codes.set(code, { storeKey }); }
  revokeAll(): void { for (const t of this.tokens.values()) t.revoked = true; }

  transport(): SyncTransport {
    return {
      enroll: async (req): Promise<EnrollResult> => {
        if (this.down) throw new SyncNetworkError('offline');
        const c = this.codes.get(req.enrollCode.toUpperCase());
        if (c === undefined) throw new SyncAuthError('invalid code');
        this.codes.delete(req.enrollCode.toUpperCase());
        const storeKey = c.storeKey ?? `cloud-${this.tokens.size + 1}`;
        const token = `tok-${this.tokens.size + 1}`;
        this.tokens.set(token, { storeKey, deviceId: req.deviceId, revoked: false });
        return { storeId: storeKey, ownerId: 'owner-1', storeToken: token, joined: c.storeKey !== null };
      },
      push: async (req): Promise<PushResult> => {
        if (this.down) throw new SyncNetworkError('offline');
        const t = this.auth(req.token);
        const accepted: string[] = []; const rejected: { id: string; code: string }[] = [];
        for (const r of req.rows as PushRow[]) {
          if (!this.allowed.has(r.table_name)) { rejected.push({ id: r.id, code: 'TABLE_NOT_SYNCED' }); continue; }
          const key = `${t.storeKey}|${r.table_name}|${r.row_id}`;
          if (!this.applied.has(`${t.storeKey}|${r.id}`)) {
            const prev = this.rows.get(key);
            this.rows.set(key, { server_seq: ++this.seq, table_name: r.table_name, row_id: r.row_id, op: r.op, payload: { ...(prev?.payload ?? {}), ...r.payload }, device_id: t.deviceId, storeKey: t.storeKey, outboxId: r.id });
            this.applied.add(`${t.storeKey}|${r.id}`);
          }
          accepted.push(r.id);
        }
        if (this.dropNextReply) { this.dropNextReply = false; throw new SyncNetworkError('reply lost'); }   // committed, but the till never hears
        return { accepted, rejected, server_seq: this.seq };
      },
      commands: async (req) => {
        if (this.down) throw new SyncNetworkError('offline');
        this.auth(req.token);
        return this.commandQueue.filter((c) => c.status === 'pending').map(({ status: _s, ...c }) => c);
      },
      ack: async (req) => {
        this.auth(req.token);
        const c = this.commandQueue.find((x) => x.id === req.id && x.status === 'pending');
        if (c !== undefined) c.status = req.status;
      },
      pull: async (req) => {
        if (this.down) throw new SyncNetworkError('offline');
        const t = this.auth(req.token);
        const rows = [...this.rows.values()].filter((r) => r.storeKey === t.storeKey && r.device_id !== t.deviceId && r.server_seq > req.since && r.table_name !== 'audit_log').sort((a, b) => a.server_seq - b.server_seq).slice(0, 500);
        return { rows: rows.map(({ storeKey: _s, outboxId: _o, ...r }) => r), cursor: rows.length > 0 ? (rows[rows.length - 1] as PeerRow).server_seq : req.since };
      },
    };
  }

  private auth(token: string): { storeKey: string; deviceId: string } {
    const t = this.tokens.get(token);
    if (t === undefined || t.revoked) throw new SyncAuthError('revoked');
    return t;
  }
}
