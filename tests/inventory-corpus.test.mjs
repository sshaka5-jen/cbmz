import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InventoryError,
  SCHEMA_VERSION,
  analyzeBytes,
  buildInventory,
  detectSuspiciousUnicode,
  extractBodyMetadata,
  inspectFile,
  main,
  normalizeStem,
  parseCorpusFilename,
  serializeInventory,
} from '../scripts/inventory-corpus.mjs';

function withTempCorpus(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cbmz-inventory-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const target = join(dir, name);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, content);
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
