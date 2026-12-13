import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LICENSE_PUBLIC_KEY_B64 } from '../security/license-key.js';
import { sha256File, verifyUpdateManifest, type UpdatePayload, type UpdateRejection } from '../security/update-verify.js';

export type UpdateCheck = { ok: true; version: string; file: string; notes: string | null } | { ok: false; reason: UpdateRejection };

/** Checks a manifest chosen from a USB stick: signature, newer version, and that the installer next to it is byte-for-byte what was signed. */
export async function checkUpdate(manifestPath: string, currentVersion: string, publicKeyB64: string = LICENSE_PUBLIC_KEY_B64): Promise<UpdateCheck> {
  let text: string;
  try { text = readFileSync(manifestPath, 'utf8'); } catch { return { ok: false, reason: 'format' }; }
  const v = verifyUpdateManifest(text, publicKeyB64, currentVersion);
  if (!v.ok) return v;
  const p: UpdatePayload = v.payload;
  const file = join(dirname(manifestPath), p.file_name);
  if (!existsSync(file)) return { ok: false, reason: 'file_missing' };
  if (statSync(file).size !== p.size) return { ok: false, reason: 'size' };
  if ((await sha256File(file)) !== p.sha256) return { ok: false, reason: 'hash' };
  return { ok: true, version: p.version, file, notes: p.notes ?? null };
}
