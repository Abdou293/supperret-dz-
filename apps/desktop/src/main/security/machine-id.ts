import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname, cpus, totalmem, platform, arch } from 'node:os';

/**
 * Machine ID: a stable fingerprint of THIS computer, used to bind a licence to
 * one installation (§4.2).
 *
 * Design goals, in order:
 *  1. STABLE — it must not change when Windows updates, the shop adds RAM, or
 *     a USB drive is plugged in; otherwise a paying customer loses their
 *     licence and calls us.
 *  2. Not secret — it is printed on screen and sent to us by WhatsApp. It only
 *     needs to be hard to GUESS for another machine, which the hash gives us.
 *  3. Offline — no network call, ever.
 *
 * On Windows the primary source is the UUID the firmware reports
 * (`Win32_ComputerSystemProduct.UUID`), which survives reinstalling Windows.
 * Everything else is a documented fallback so a machine never fails to
 * produce an ID.
 */

export interface MachineIdSources {
  /** Firmware/OS machine UUID, when we could read one. */
  primary: string | null;
  /** Which method produced `primary`. */
  method: 'windows-uuid' | 'windows-registry' | 'linux-machine-id' | 'macos-uuid' | 'fallback';
  /** Coarse hardware traits mixed in so the fallback is still machine-specific. */
  traits: string;
}

function tryExec(command: string, args: string[]): string | null {
  try {
    const out = execFileSync(command, args, {
      encoding: 'utf8',
      timeout: 8_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() === '' ? null : out;
  } catch {
    return null;
  }
}

function tryRead(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text === '' ? null : text;
  } catch {
    return null;
  }
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Collects the raw identifiers, without hashing. Exposed for diagnostics. */
export function collectMachineIdSources(): MachineIdSources {
  const traits = [platform(), arch(), String(cpus().length), cpus()[0]?.model ?? '', String(Math.round(totalmem() / 1024 / 1024 / 512))].join('|');

  if (process.platform === 'win32') {
    // PowerShell is present on every Windows 10/11; `wmic` is being removed.
    const ps = tryExec('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID',
    ]);
    const fromPs = ps === null ? null : UUID_IN_TEXT.exec(ps)?.[0] ?? null;
    if (fromPs !== null && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/i.test(fromPs)) {
      return { primary: fromPs.toLowerCase(), method: 'windows-uuid', traits };
    }

    const reg = tryExec('reg.exe', [
      'query',
      'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
      '/v',
      'MachineGuid',
    ]);
    const fromReg = reg === null ? null : UUID_IN_TEXT.exec(reg)?.[0] ?? null;
    if (fromReg !== null) {
      return { primary: fromReg.toLowerCase(), method: 'windows-registry', traits };
    }
  }

  if (process.platform === 'linux') {
    const id = tryRead('/etc/machine-id') ?? tryRead('/var/lib/dbus/machine-id');
    if (id !== null) return { primary: id.toLowerCase(), method: 'linux-machine-id', traits };
  }

  if (process.platform === 'darwin') {
    const out = tryExec('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
    const found = out === null ? null : UUID_IN_TEXT.exec(out)?.[0] ?? null;
    if (found !== null) return { primary: found.toLowerCase(), method: 'macos-uuid', traits };
  }

  return { primary: null, method: 'fallback', traits };
}

/** Formats a hash as five groups of five, e.g. `K7M2P-9XQ4R-...`, easy to read aloud. */
export function formatMachineId(digestHex: string): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 25; i += 1) {
    const byte = parseInt(digestHex.slice(i * 2, i * 2 + 2), 16);
    out += alphabet[byte % alphabet.length];
  }
  return [out.slice(0, 5), out.slice(5, 10), out.slice(10, 15), out.slice(15, 20), out.slice(20, 25)].join('-');
}

/**
 * The machine ID shown in the app and embedded in a licence.
 * @param sources override for tests
 */
export function computeMachineId(sources: MachineIdSources = collectMachineIdSources()): string {
  const material = [
    'GroceryPOS-DZ-machine-id-v1',
    sources.primary ?? `no-primary:${hostname()}`,
    sources.traits,
  ].join('\n');
  return formatMachineId(createHash('sha256').update(material, 'utf8').digest('hex'));
}
