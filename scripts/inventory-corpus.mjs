#!/usr/bin/env node
/**
 * Corpus inventory generator for the flat Markdown archive.
 *
 * Scans a directory of .md files and produces a deterministic JSON inventory
 * describing file size, encoding, line endings, detected year, source, title,
 * duplicate stems, and suspicious Unicode characters.
 *
 * Usage:
 *   node scripts/inventory-corpus.mjs [--root <dir>] [--out <file>] [--check] [--quiet]
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = '1.1.0';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CORPUS_ROOT = join(DEFAULT_ROOT, 'data', 'corpus');
const DEFAULT_OUT = join(DEFAULT_ROOT, 'data', 'corpus-inventory.json');
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const LOOSE_UTF8_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

/** Unicode ranges that indicate obfuscation, invisible formatting, or corruption. */
const SUSPICIOUS_RULES = [
  { id: 'bom', label: 'byte-order-mark / zero-width-no-break-space', test: (cp) => cp === 0xfeff },
  { id: 'replacement', label: 'unicode-replacement-character', test: (cp) => cp === 0xfffd },
  { id: 'combining', label: 'combining-diacritical-mark', test: (cp) => cp >= 0x0300 && cp <= 0x036f },
  { id: 'zero-width', label: 'zero-width-or-soft-hyphen', test: (cp) => [0x00ad, 0x200b, 0x200c, 0x200d, 0x2060].includes(cp) },
  { id: 'math-alphanumeric', label: 'mathematical-alphanumeric-symbol', test: (cp) => cp >= 0x1d400 && cp <= 0x1d7ff },
  { id: 'confusable', label: 'greek-or-cyrillic-homoglyph', test: (cp) => (cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x0400 && cp <= 0x04ff) },
  { id: 'private-use', label: 'private-use-character', test: (cp) => cp >= 0xe000 && cp <= 0xf8ff },
  { id: 'control', label: 'unexpected-control-character', test: (cp) => cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d },
];

export class InventoryError extends Error {
  constructor(message, code = 'INVENTORY_ERROR', cause) {
    super(message, { cause });
    this.name = 'InventoryError';
    this.code = code;
  }
}

/**
 * Return suspicious Unicode code points found in a string with occurrence counts.
 * @param {string} text
 * @returns {Array<{codePoint: string, char: string, category: string, label: string, count: number}>}
 */
export function detectSuspiciousUnicode(text) {
  if (typeof text !== 'string') {
    throw new InventoryError('detectSuspiciousUnicode expects a string', 'INVALID_INPUT');
  }
  const counts = new Map();
  for (const char of text) {
    const cp = char.codePointAt(0);
    const rule = SUSPICIOUS_RULES.find((candidate) => candidate.test(cp));
    if (!rule) continue;
    const key = `${rule.id}:${cp}`;
    const previous = counts.get(key);
    if (previous) {
      previous.count += 1;
    } else {
      counts.set(key, {
        codePoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
        char,
        category: rule.id,
        label: rule.label,
        count: 1,
      });
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.codePoint.localeCompare(b.codePoint),
  );
}

/**
 * Parse a corpus filename into year, title, source, and audit flags.
 * Malformed separators containing invisible characters (e.g. "-\uFEFF-") are recovered.
 * @param {string} filename
 */
export function parseCorpusFilename(filename) {
  if (typeof filename !== 'string' || filename.length === 0) {
    throw new InventoryError('parseCorpusFilename expects a non-empty string', 'INVALID_INPUT');
  }
  const stem = filename.replace(/\.md$/i, '');
  const cleaned = stem.replace(/\uFEFF/g, '').replace(/[\u200B-\u200D\u2060\u00AD]/g, '');
  const hadInvisibleChars = cleaned !== stem;

  const yearMatch = /^(20\d{2})\s*/.exec(cleaned);
  const detectedYear = yearMatch ? Number(yearMatch[1]) : null;
  const afterYear = yearMatch ? cleaned.slice(yearMatch[0].length) : cleaned;

  // Source is separated by "--"; tolerate a BOM or dash-truncation variant.
  let separatorIndex = afterYear.lastIndexOf('--');
  let separatorLength = 2;
  if (separatorIndex === -1) {
    const loose = /-\s*-\s*(?=[^-]+$)/.exec(afterYear);
    if (loose) {
      separatorIndex = loose.index;
      separatorLength = loose[0].length;
    }
  }

  const titlePart = separatorIndex === -1 ? afterYear : afterYear.slice(0, separatorIndex);
  const sourcePart = separatorIndex === -1 ? '' : afterYear.slice(separatorIndex + separatorLength);

  return {
    stem,
    normalizedStem: normalizeStem(stem),
    detectedYear,
    title: titlePart.trim().replace(/^[：:\s｜|]+/, '').trim() || null,
    source: sourcePart.trim() || null,
    hasYearPrefix: detectedYear !== null,
    hasSourceSuffix: sourcePart.trim().length > 0,
    recoveredFromInvisibleChars: hadInvisibleChars,
  };
}

/** Normalize a stem for duplicate detection (NFKC, case-fold, strip invisibles/punctuation). */
export function normalizeStem(stem) {
  return stem
    .normalize('NFKC')
    .replace(/[\uFEFF\u200B-\u200D\u2060\u00AD]/g, '')
    .replace(/[\s\-_—–｜|:：.。,，、]+/g, '')
    .toLowerCase();
}

/** Inspect raw bytes for encoding and line-ending style. */
export function analyzeBytes(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new InventoryError('analyzeBytes expects a Buffer', 'INVALID_INPUT');
  }
  const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  let validUtf8 = true;
  try {
    UTF8_DECODER.decode(buffer);
  } catch {
    validUtf8 = false;
  }
  const encoding = !validUtf8 ? 'non-utf8' : hasBom ? 'utf-8-bom' : 'utf-8';
  const text = (validUtf8 ? LOOSE_UTF8_DECODER : new TextDecoder('latin1')).decode(buffer);
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  const lineEndings = crlf > 0 && lf > 0 ? 'mixed' : crlf > 0 ? 'crlf' : lf > 0 ? 'lf' : 'none';
  return { encoding, validUtf8, hasBom, lineEndings, text };
}

/** Extract the corpus body timestamp and its year for cross-checking the filename year. */
export function extractBodyMetadata(text) {
  const match = /更新时间[：:]\s*(20\d{2})年(\d{2})月(\d{2})日(\d{2})时(\d{2})分(\d{2})秒/.exec(text);
  if (!match) return { updatedAt: null, bodyYear: null };
  return {
    updatedAt: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`,
    bodyYear: Number(match[1]),
  };
}

/** Build the inventory entry for one file. */
export function inspectFile(filename, buffer, absolutePath, rootPath = DEFAULT_ROOT) {
  const parsed = parseCorpusFilename(filename);
  const { encoding, validUtf8, hasBom, lineEndings, text } = analyzeBytes(buffer);
  const { updatedAt, bodyYear } = extractBodyMetadata(text);
  const filenameUnicode = detectSuspiciousUnicode(filename);
  const contentUnicode = detectSuspiciousUnicode(text);

  return {
    filename,
    relativePath: absolutePath ? relative(resolve(rootPath), absolutePath).split(sep).join('/') : filename,
    sizeBytes: buffer.length,
    sha256: createDigest(buffer),
    encoding,
    validUtf8,
    hasBom,
    lineEndings,
    ...parsed,
    bodyYear,
    updatedAt,
    yearMismatch: parsed.detectedYear !== null && bodyYear !== null && parsed.detectedYear !== bodyYear,
    suspiciousUnicode: {
      filename: filenameUnicode,
      content: contentUnicode,
      totalOccurrences: [...filenameUnicode, ...contentUnicode].reduce((sum, item) => sum + item.count, 0),
    },
    isDuplicateStem: false,
  };
}

function createDigest(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Recursively collect Markdown files from year-based corpus directories. */
function collectCorpusFiles(root) {
  const buckets = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const files = [];
  for (const bucket of buckets) {
    const bucketPath = join(root, bucket.name);
    for (const entry of readdirSync(bucketPath, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        files.push({ absolutePath: join(bucketPath, entry.name), bucket: bucket.name });
      }
    }
  }
  files.sort((a, b) => a.absolutePath.localeCompare(b.absolutePath, 'zh-Hans-CN'));
  return files;
}

/**
 * Generate the full deterministic inventory for a flat or year-based corpus directory.
 * @param {string} rootPath
 */
export function buildInventory(rootPath = DEFAULT_CORPUS_ROOT) {
  const root = resolve(rootPath);
  if (!existsSync(root)) {
    throw new InventoryError(`Corpus root does not exist: ${root}`, 'ROOT_NOT_FOUND');
  }
  if (!statSync(root).isDirectory()) {
    throw new InventoryError(`Corpus root is not a directory: ${root}`, 'ROOT_NOT_DIRECTORY');
  }

  const hasBuckets = readdirSync(root, { withFileTypes: true }).some((entry) => entry.isDirectory());
  const entries = hasBuckets
    ? collectCorpusFiles(root)
    : readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .map((entry) => ({ absolutePath: join(root, entry.name), bucket: null }));

  if (entries.length === 0) {
    throw new InventoryError(`No Markdown files found in: ${root}`, 'EMPTY_CORPUS');
  }

  const files = entries.map(({ absolutePath, bucket }) => {
    try {
      const inspected = inspectFile(basename(absolutePath), readFileSync(absolutePath), absolutePath, root);
      return bucket ? { ...inspected, bucket } : inspected;
    } catch (cause) {
      throw new InventoryError(`Failed to inspect ${basename(absolutePath)}: ${cause.message}`, 'FILE_READ_ERROR', cause);
    }
  });

  const byStem = new Map();
  const byNormalizedStem = new Map();
  for (const file of files) {
    if (!byStem.has(file.stem)) byStem.set(file.stem, []);
    byStem.get(file.stem).push(file.filename);
    if (!byNormalizedStem.has(file.normalizedStem)) byNormalizedStem.set(file.normalizedStem, []);
    byNormalizedStem.get(file.normalizedStem).push(file.filename);
  }

  const duplicateStemGroups = [...byNormalizedStem.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([key, names]) => {
      const sorted = names.sort();
      const exactNames = sorted.filter((name) => (byStem.get(name.replace(/\.md$/i, '')) || []).length > 1);
      return {
        normalizedStem: key,
        count: sorted.length,
        exactStemMatch: exactNames.length > 1,
        filenames: sorted,
      };
    })
    .sort((a, b) => a.normalizedStem.localeCompare(b.normalizedStem));

  const duplicateStemSet = new Set(duplicateStemGroups.flatMap((group) => group.filenames));
  for (const file of files) {
    file.isDuplicateStem = duplicateStemSet.has(file.filename);
  }

  const distribution = (pick) => {
    const counts = new Map();
    for (const file of files) {
      const key = pick(file);
      if (key === null || key === undefined) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Object.fromEntries([...counts.entries()].sort((a, b) => a[0] - b[0] || String(a[0]).localeCompare(String(b[0]))));
  };

  const unicodeSummary = new Map();
  for (const file of files) {
    for (const item of [...file.suspiciousUnicode.filename, ...file.suspiciousUnicode.content]) {
      const key = `${item.codePoint} ${item.label}`;
      const prev = unicodeSummary.get(key) || { codePoint: item.codePoint, label: item.label, category: item.category, fileCount: 0, occurrences: 0 };
      prev.fileCount += 1;
      prev.occurrences += item.count;
      unicodeSummary.set(key, prev);
    }
  }

  const sourceCounts = new Map();
  for (const file of files) {
    if (file.source) sourceCounts.set(file.source, (sourceCounts.get(file.source) || 0) + 1);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    root: '.',
    summary: {
      totalFiles: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
      filesWithYear: files.filter((file) => file.detectedYear !== null).length,
      filesWithSource: files.filter((file) => file.source !== null).length,
      filesWithTitle: files.filter((file) => file.title !== null).length,
      duplicateStemGroups: duplicateStemGroups.length,
      yearMismatchFiles: files.filter((file) => file.yearMismatch).length,
      recoveredFilenameFiles: files.filter((file) => file.recoveredFromInvisibleChars).length,
      filesWithSuspiciousUnicode: files.filter((file) => file.suspiciousUnicode.totalOccurrences > 0).length,
      suspiciousUnicodeOccurrences: files.reduce((sum, file) => sum + file.suspiciousUnicode.totalOccurrences, 0),
    },
    distributions: {
      years: distribution((file) => file.detectedYear),
      encodings: distribution((file) => file.encoding),
      lineEndings: distribution((file) => file.lineEndings),
      distinctSources: sourceCounts.size,
      repeatedSources: Object.fromEntries(
        [...sourceCounts.entries()].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN')),
      ),
    },
    duplicateStemGroups,
    suspiciousUnicodeSummary: [...unicodeSummary.values()].sort(
      (a, b) => b.occurrences - a.occurrences || a.codePoint.localeCompare(b.codePoint),
    ),
    files,
  };
}

/** Serialize an inventory to a stable JSON string. */
export function serializeInventory(inventory) {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}

/** CLI entry point. Returns an exit code. */
export function main(argv = process.argv.slice(2)) {
  let root = DEFAULT_CORPUS_ROOT;
  let out = DEFAULT_OUT;
  let check = false;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--quiet') quiet = true;
    else if (arg === '--root' || arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new InventoryError(`Missing value for ${arg}`, 'INVALID_ARGUMENT');
      }
      if (arg === '--root') root = resolve(value);
      else out = resolve(value);
      i += 1;
    } else {
      throw new InventoryError(`Unknown argument: ${arg}`, 'INVALID_ARGUMENT');
    }
  }

  const inventory = buildInventory(root);
  const serialized = serializeInventory(inventory);

  if (check) {
    if (!existsSync(out)) {
      throw new InventoryError(`Inventory file missing: ${out}`, 'CHECK_FAILED');
    }
    const current = readFileSync(out, 'utf8');
    if (current !== serialized) {
      throw new InventoryError(`Inventory is out of date: ${out}`, 'CHECK_FAILED');
    }
    if (!quiet) console.log(`Inventory up to date (${inventory.summary.totalFiles} files).`);
    return 0;
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, serialized, 'utf8');
  if (!quiet) {
    console.log(`Wrote inventory for ${inventory.summary.totalFiles} files to ${out}`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[inventory-corpus] ${error.message}`);
    process.exitCode = 1;
  }
}
