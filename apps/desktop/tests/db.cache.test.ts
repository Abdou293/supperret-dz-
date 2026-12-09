import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTestDb, type TestDb } from './helpers/db.js';

let t: TestDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe('prepared statement cache', () => {
  it('returns the same statement for the same SQL and different ones otherwise', () => {
    t = makeTestDb();
    const a = t.db.prepare('SELECT 1 AS x');
    expect(t.db.prepare('SELECT 1 AS x')).toBe(a);
    expect(t.db.prepare('SELECT 2 AS x')).not.toBe(a);
  });

  it('stays correct when a cached statement is reused with different parameters', () => {
    t = makeTestDb();
    const get = (n: number): unknown => t?.db.prepare('SELECT ? + 1 AS y').get(n);
    expect(get(1)).toEqual({ y: 2 });
    expect(get(41)).toEqual({ y: 42 });
  });

  it('survives clearing: more than 500 distinct statements still work', () => {
    t = makeTestDb();
    for (let i = 0; i < 600; i++) expect(t.db.prepare(`SELECT ${i} AS n`).get()).toEqual({ n: i });
  });

  // The cache shares statement objects, which is only safe while nobody sets per-statement modes.
  it('nothing in src uses statement modes that would leak between callers', () => {
    const offenders = sourceFiles(join(__dirname, '..', 'src'))
      .filter((file) => /\.(pluck|raw|safeIntegers|iterate|bind)\(/.test(readFileSync(file, 'utf8').replace(/db\.prepare\.bind\(db\)/g, '')))
      .map((file) => file.replace(/^.*\/src\//, 'src/'));
    expect(offenders).toEqual([]);
  });
});
