#!/usr/bin/env node
// Writes dashboard/data/<source>.json from the same builders the /api/data function uses.
// The snapshots are the page's fallback when /api is unreachable (or when opened without a server).
// Usage: node scripts/build-snapshots.mjs [source ...]   (default: all; Silvi keys from env or gen/.env)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
  for (const m of readFileSync(envFile, 'utf8').matchAll(/^(\w+)=(.+)$/gm)) process.env[m[1]] ??= m[2].trim();
}
const { SOURCES } = await import('../api/_lib/sources.mjs');

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SOURCES);
for (const name of names) {
  if (!SOURCES[name]) { console.error(`unknown source ${name}; known: ${Object.keys(SOURCES).join(', ')}`); process.exitCode = 1; continue; }
  const t = Date.now();
  try {
    const data = await SOURCES[name].build();
    writeFileSync(path.join(root, 'dashboard/data', `${name}.json`), JSON.stringify({ ...data, fetchedAt: new Date().toISOString() }, null, 2) + '\n');
    console.log(`${name}: ok in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  } catch (e) {
    console.error(`${name}: FAILED — ${e.message}`);
    process.exitCode = 1;
  }
}
