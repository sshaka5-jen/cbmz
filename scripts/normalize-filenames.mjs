#!/usr/bin/env node
/**
 * Normalize flat corpus filenames and migrate Markdown documents into
 * year-based directories under data/corpus/, preserving all original
 * metadata in data/migration-map.json.
 *
 * Document contents are never modified; only paths change, and every move
 * is verified with a SHA-256 digest of the original bytes.
 *
 * Usage:
 *   node scripts/normalize-filenames.mjs [--root <dir>] [--map <file>] [--apply | --check] [--quiet]
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectFile, parseCorpusFilename, SCHEMA_VERSION as INVENTORY_SCHEMA_VERSION } from './inventory-corpus.mjs';

export const SCHEMA_VERSION = '1.0.0';
export const DEFAULT_BUCKET = 'undated';
export const MAX_STEM_LENGTH = 120;

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MAP = join(DEFAULT_ROOT, 'data', 'migration-map.json');
const NON_CORPUS_FILES = new Set(['readme.md', 'changelog.md']);
const RESERVED_WINDOWS_STEMS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Invisible formatting, BOM, control characters, and combining marks. */
const INVISIBLE_RE = /[\uFEFF\u200B-\u200D\u2060\u00AD\u0300-\u036F\u0000-\u001F\u007F]/g;
/** Delimiters, whitespace, and filesystem-unsafe punctuation collapsed into a single hyphen. */
const DELIMITER_RE = /[\s\-_—–:：｜|.,，、。;；!！?？'"“”‘’()（）\[\]【】{}《》〈〉「」『』/\\<>*\uFFFD]+/g;

export class MigrationError extends Error {
  constructor(message, code = 'MIGRATION_ERROR', cause) {
    super(message, { cause });
    this.name = 'MigrationError';
    this.code = code;
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Determine which corpus bucket a year belongs to. */
export function bucketForYear(year) {
  return typeof year === 'number' && Number.isInteger(year) ? String(year) : DEFAULT_BUCKET;
}

/**
 * Normalize one filename component (title or source) into a portable,
 * delimiter-clean ASCII/CJK token. Returns the cleaned text and applied rules.
 * @param {string} text
 * @param {string} originalRawPart
 */
export function normalizeComponent(text, originalRawPart = text) {
  if (typeof text !== 'string') {
    throw new MigrationError('normalizeComponent expects a string', 'INVALID_INPUT');
  }
  const changes = new Set();
  if (INVISIBLE_RE.test(originalRawPart)) changes.add('invisible-character');
  if (/\s/.test(originalRawPart)) changes.add('whitespace');

  let value = text.normalize('NFKC');
  if (value !== text) changes.add('unicode-nfkc');
  value = value.replace(INVISIBLE_RE, '');
  if (/[\s\-_—–:：｜|.,，、。;；!！?？'"“”‘’()（）\[\]【】{}《》〈〉「」『』/\\<>*\uFFFD]/.test(value)) {
    changes.add('delimiter');
  }
  value = value.replace(DELIMITER_RE, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return { value, changes: [...changes] };
}

/**
 * Build the normalized filename and metadata for a single original filename.
 * No filesystem access is performed.
 * @param {string} filename
 */
export function normalizeCorpusFilename(filename) {
  if (typeof filename !== 'string' || !filename.toLowerCase().endsWith('.md')) {
    throw new MigrationError('Expected a .md filename', 'INVALID_INPUT');
  }
  const parsed = parseCorpusFilename(filename);
  const changes = new Set();
  if (parsed.recoveredFromInvisibleChars) changes.add('invisible-character');
  if (parsed.hasYearPrefix) changes.add('year-prefix');

  const titlePart = normalizeComponent(parsed.title ?? '', parsed.title ?? '');
  const sourcePart = normalizeComponent(parsed.source ?? '', parsed.source ?? '');
  for (const change of [...titlePart.changes, ...sourcePart.changes]) changes.add(change);

  if (!titlePart.value) {
    throw new MigrationError(`Filename has no usable title: ${filename}`, 'EMPTY_TITLE');
  }
  if (!sourcePart.value) {
    throw new MigrationError(`Filename has no usable source: ${filename}`, 'EMPTY_SOURCE');
  }

  const yearToken = parsed.detectedYear !== null ? String(parsed.detectedYear) : 'undated';
  let stem = `${yearToken}-${titlePart.value}-${sourcePart.value}`.replace(/-+/g, '-');
  const originalStem = filename.replace(/\.md$/i, '');
  if (stem.length > MAX_STEM_LENGTH) {
    stem = `${stem.slice(0, MAX_STEM_LENGTH).replace(/-+$/, '')}-${digest(originalStem).slice(0, 8)}`;
    changes.add('truncated');
  }
  if (RESERVED_WINDOWS_STEMS.test(stem)) stem = `_${stem}`;

  return {
    originalFilename: filename,
    year: parsed.detectedYear,
    bucket: bucketForYear(parsed.detectedYear),
    title: parsed.title,
    source: parsed.source,
    normalizedTitle: titlePart.value,
    normalizedSource: sourcePart.value,
    normalizedFilename: `${stem}.md`,
    changes: [...changes].sort(),
    collisionSuffix: null,
  };
}

/** List top-level corpus Markdown files in a directory. */
export function listFlatCorpusFiles(rootPath) {
  const root = resolve(rootPath);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new MigrationError(`Corpus root is not a directory: ${root}`, 'ROOT_NOT_FOUND');
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile()
      && entry.name.toLowerCase().endsWith('.md')
      && !NON_CORPUS_FILES.has(entry.name.toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b.name, 'zh-Hans-CN'));
}

/**
 * Build a deterministic migration plan (map) for all flat corpus files.
 * @param {string} rootPath
 */
export function buildMigrationPlan(rootPath = DEFAULT_ROOT) {
  const root = resolve(rootPath);
  const filenames = listFlatCorpusFiles(root);
  if (filenames.length === 0) {
    throw new MigrationError(`No flat corpus Markdown files found in: ${root}`, 'EMPTY_CORPUS');
  }

  const claimedTargets = new Map();
  const entries = [];

  for (const filename of filenames) {
    const normalized = normalizeCorpusFilename(filename);
    const baseStem = normalized.normalizedFilename.replace(/\.md$/i, '');
    let candidate = normalized.normalizedFilename;
    let suffix = null;
    let counter = 1;
    const key = `${normalized.bucket}/${candidate}`.toLowerCase();
    while (claimedTargets.has(key)) {
      suffix = `-${digest(filename).slice(0, 8)}${counter > 1 ? `-${counter}` : ''}`;
      candidate = `${baseStem}${suffix}.md`;
      counter += 1;
    }
    claimedTargets.set(`${normalized.bucket}/${candidate}`.toLowerCase(), filename);
    normalized.normalizedFilename = candidate;
    normalized.collisionSuffix = suffix;
    if (suffix) normalized.changes.push('collision-suffix');
    normalized.changes.sort();

    const absolutePath = join(root, filename);
    let inspected;
    try {
      inspected = inspectFile(filename, readFileSync(absolutePath), absolutePath, root);
    } catch (cause) {
      throw new MigrationError(`Failed to inspect ${filename}: ${cause.message}`, 'FILE_READ_ERROR', cause);
    }

    entries.push({
      originalFilename: filename,
      originalRelativePath: relative(root, absolutePath).split(sep).join('/'),
      newRelativePath: `data/corpus/${normalized.bucket}/${candidate}`,
      ...normalized,
      sha256: inspected.sha256,
      sizeBytes: inspected.sizeBytes,
      encoding: inspected.encoding,
      lineEndings: inspected.lineEndings,
      bodyYear: inspected.bodyYear,
      updatedAt: inspected.updatedAt,
      yearMismatch: inspected.yearMismatch,
    });
  }

  const byBucket = {};
  for (const entry of entries) {
    byBucket[entry.bucket] = (byBucket[entry.bucket] || 0) + 1;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    inventorySchemaVersion: INVENTORY_SCHEMA_VERSION,
    layout: 'data/corpus/<year>/<normalized-filename>.md',
    summary: {
      totalFiles: entries.length,
      filesWithYear: entries.filter((entry) => entry.year !== null).length,
      undatedFiles: entries.filter((entry) => entry.year === null).length,
      renamedFiles: entries.filter((entry) => entry.originalFilename !== entry.normalizedFilename).length,
      collisionCount: entries.filter((entry) => entry.collisionSuffix !== null).length,
      yearMismatchFiles: entries.filter((entry) => entry.yearMismatch).length,
      byBucket,
    },
    entries,
  };
}

/** Serialize a migration map to stable JSON. */
export function serializeMigrationMap(map) {
  return `${JSON.stringify(map, null, 2)}\n`;
}

/** Write the migration map atomically. */
export function writeMigrationMap(map, mapPath = DEFAULT_MAP) {
  const target = resolve(mapPath);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, serializeMigrationMap(map), 'utf8');
    renameSync(tmp, target);
  } catch (error) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw new MigrationError(`Failed to write migration map: ${error.message}`, 'MAP_WRITE_ERROR', error);
  }
}

function movePreservingBytes(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  try {
    renameSync(source, target);
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw new MigrationError(`Failed to move ${source}: ${error.message}`, 'MOVE_ERROR', error);
    }
    writeFileSync(target, readFileSync(source));
    unlinkSync(source);
  }
}

/**
 * Apply a migration plan: move every file into its bucket and write the map.
 * Safe to re-run: files already at their target with matching SHA-256 are skipped.
 * @param {object} plan
 * @param {{root?: string, mapPath?: string, quiet?: boolean}} options
 */
export function applyMigration(plan, options = {}) {
  const root = resolve(options.root ?? DEFAULT_ROOT);
  const mapPath = resolve(options.mapPath ?? join(root, 'data', 'migration-map.json'));
  let moved = 0;
  let skipped = 0;

  for (const entry of plan.entries) {
    const source = join(root, entry.originalRelativePath);
    const target = join(root, entry.newRelativePath);
    const sourceExists = existsSync(source);
    const targetExists = existsSync(target);

    if (!sourceExists && !targetExists) {
      throw new MigrationError(`Missing source and target for ${entry.originalFilename}`, 'SOURCE_NOT_FOUND');
    }
    if (sourceExists && targetExists) {
      throw new MigrationError(`Target already exists for ${entry.originalFilename}: ${entry.newRelativePath}`, 'TARGET_CONFLICT');
    }
    if (targetExists) {
      const actual = digest(readFileSync(target));
      if (actual !== entry.sha256) {
        throw new MigrationError(`Target digest mismatch for ${entry.newRelativePath}`, 'DIGEST_MISMATCH');
      }
      skipped += 1;
      continue;
    }
    const actual = digest(readFileSync(source));
    if (actual !== entry.sha256) {
      throw new MigrationError(`Source digest mismatch for ${entry.originalFilename}`, 'DIGEST_MISMATCH');
    }
    movePreservingBytes(source, target);
    const verified = digest(readFileSync(target));
    if (verified !== entry.sha256) {
      throw new MigrationError(`Post-move digest mismatch for ${entry.newRelativePath}`, 'DIGEST_MISMATCH');
    }
    moved += 1;
  }

  writeMigrationMap(plan, mapPath);
  if (!options.quiet) {
    console.log(`Migration applied: ${moved} moved, ${skipped} already migrated, map written to ${mapPath}`);
  }
  return { moved, skipped, mapPath };
}

/**
 * Verify that every entry in a committed migration map points to an intact file
 * and that no unmigrated flat corpus files remain in the root.
 * @param {string} mapPath
 * @param {string} rootPath
 */
export function verifyMigration(mapPath = DEFAULT_MAP, rootPath = DEFAULT_ROOT) {
  const root = resolve(rootPath);
  const mapFile = resolve(mapPath);
  if (!existsSync(mapFile)) {
    throw new MigrationError(`Migration map not found: ${mapFile}`, 'MAP_NOT_FOUND');
  }
  let map;
  try {
    map = JSON.parse(readFileSync(mapFile, 'utf8'));
  } catch (cause) {
    throw new MigrationError(`Invalid migration map JSON: ${cause.message}`, 'INVALID_MAP', cause);
  }
  if (!map || !Array.isArray(map.entries) || map.entries.length === 0) {
    throw new MigrationError('Migration map has no entries', 'INVALID_MAP');
  }

  const targets = new Set();
  for (const entry of map.entries) {
    if (!entry.newRelativePath || !entry.sha256) {
      throw new MigrationError(`Malformed entry in migration map: ${entry.originalFilename || '?'}`, 'INVALID_MAP');
    }
    const target = join(root, entry.newRelativePath);
    if (!existsSync(target)) {
      throw new MigrationError(`Migrated file missing: ${entry.newRelativePath}`, 'TARGET_MISSING');
    }
    if (digest(readFileSync(target)) !== entry.sha256) {
      throw new MigrationError(`Content digest mismatch: ${entry.newRelativePath}`, 'DIGEST_MISMATCH');
    }
    if (existsSync(join(root, entry.originalRelativePath || entry.originalFilename))) {
      throw new MigrationError(`Original file still present: ${entry.originalFilename}`, 'SOURCE_STILL_PRESENT');
    }
    targets.add(entry.newRelativePath);
  }
  if (targets.size !== map.entries.length) {
    throw new MigrationError('Migration map contains duplicate target paths', 'DUPLICATE_TARGET');
  }

  const remaining = listFlatCorpusFiles(root);
  if (remaining.length > 0) {
    throw new MigrationError(`Unmigrated corpus files remain: ${remaining.length}`, 'UNMIGRATED_FILES');
  }
  return { verified: map.entries.length };
}

/** CLI entry point. Returns an exit code. */
export function main(argv = process.argv.slice(2)) {
  let root = DEFAULT_ROOT;
  let mapPath = null;
  let mode = 'plan';
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') mode = 'apply';
    else if (arg === '--check') mode = 'check';
    else if (arg === '--quiet') quiet = true;
    else if (arg === '--root' || arg === '--map') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new MigrationError(`Missing value for ${arg}`, 'INVALID_ARGUMENT');
      }
      if (arg === '--root') root = resolve(value);
      else mapPath = resolve(value);
      i += 1;
    } else {
      throw new MigrationError(`Unknown argument: ${arg}`, 'INVALID_ARGUMENT');
    }
  }

  const resolvedMap = mapPath ?? join(root, 'data', 'migration-map.json');
  if (mode === 'check') {
    const result = verifyMigration(resolvedMap, root);
    if (!quiet) console.log(`Migration verified: ${result.verified} files intact.`);
    return 0;
  }

  const plan = buildMigrationPlan(root);
  if (mode === 'plan') {
    writeMigrationMap(plan, resolvedMap);
    if (!quiet) {
      console.log(`Wrote migration plan for ${plan.summary.totalFiles} files (${plan.summary.renamedFiles} renamed) to ${resolvedMap}`);
    }
    return 0;
  }

  applyMigration(plan, { root, mapPath: resolvedMap, quiet });
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[normalize-filenames] ${error.message}`);
    process.exitCode = 1;
  }
}
