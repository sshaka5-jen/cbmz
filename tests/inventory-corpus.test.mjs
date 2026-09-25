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

describe('parseCorpusFilename', () => {
  it('parses year, title, and source from standard corpus filenames', () => {
    const parsed = parseCorpusFilename('2026安全手册：最准快3计划--珠宝财经.md');
    assert.equal(parsed.detectedYear, 2026);
    assert.equal(parsed.title, '安全手册：最准快3计划');
    assert.equal(parsed.source, '珠宝财经');
    assert.equal(parsed.hasYearPrefix, true);
    assert.equal(parsed.hasSourceSuffix, true);
    assert.equal(parsed.recoveredFromInvisibleChars, false);
  });

  it('parses spaced Douyin style filenames', () => {
    const parsed = parseCorpusFilename('2026 抖音官方公示网赌快3有规律吗--顺德财经.md');
    assert.equal(parsed.detectedYear, 2026);
    assert.equal(parsed.title, '抖音官方公示网赌快3有规律吗');
    assert.equal(parsed.source, '顺德财经');
  });

  it('recovers source separator containing a BOM', () => {
    const parsed = parseCorpusFilename('2026第一流量：快3群计划购彩-\uFEFF-国际时讯.md');
    assert.equal(parsed.detectedYear, 2026);
    assert.equal(parsed.title, '第一流量：快3群计划购彩');
    assert.equal(parsed.source, '国际时讯');
    assert.equal(parsed.recoveredFromInvisibleChars, true);
  });

  it('handles filenames missing a year prefix or source suffix', () => {
    const noYear = parseCorpusFilename('三分钟速览：快3计划--昌财财经.md');
    assert.equal(noYear.detectedYear, null);
    assert.equal(noYear.hasYearPrefix, false);
    assert.equal(noYear.title, '三分钟速览：快3计划');
    assert.equal(noYear.source, '昌财财经');

    const noSource = parseCorpusFilename('2026单文件.md');
    assert.equal(noSource.detectedYear, 2026);
    assert.equal(noSource.source, null);
    assert.equal(noSource.hasSourceSuffix, false);
  });

  it('rejects empty or non-string input', () => {
    assert.throws(() => parseCorpusFilename(''), InventoryError);
    assert.throws(() => parseCorpusFilename(null), InventoryError);
  });
});

describe('normalizeStem', () => {
  it('folds width, case, invisible characters, and separators for duplicate detection', () => {
    assert.equal(normalizeStem('2026ＡＢＣ：Foo-\uFEFF-Bar'), normalizeStem('2026abc foo--bar'));
    assert.equal(normalizeStem('2026 快3｜计划--财经'), '2026快3计划财经');
  });
});

describe('detectSuspiciousUnicode', () => {
  it('counts combining marks, math alphanumerics, and BOM per code point', () => {
    const found = detectSuspiciousUnicode('H\u0332\u0332 \u{1D5DB} \uFEFF');
    assert.deepEqual(
      found.map((item) => [item.codePoint, item.category, item.count]),
      [
        ['U+0332', 'combining', 2],
        ['U+1D5DB', 'math-alphanumeric', 1],
        ['U+FEFF', 'bom', 1],
      ],
    );
  });

  it('ignores ordinary ASCII and CJK text', () => {
    assert.deepEqual(detectSuspiciousUnicode('2026 快3计划--财经'), []);
  });

  it('detects zero-width and homoglyph characters', () => {
    const found = detectSuspiciousUnicode('A\u200B\u200B \u0430 \uFFFD');
    assert.deepEqual(found.map((item) => item.category), ['zero-width', 'confusable', 'replacement']);
    assert.equal(found[0].count, 2);
  });

  it('throws on non-string input', () => {
    assert.throws(() => detectSuspiciousUnicode(123), InventoryError);
  });
});

describe('analyzeBytes', () => {
  it('identifies UTF-8 with BOM and CRLF endings', () => {
    const result = analyzeBytes(Buffer.from('\uFEFFhello\r\nworld\r\n', 'utf8'));
    assert.equal(result.encoding, 'utf-8-bom');
    assert.equal(result.hasBom, true);
    assert.equal(result.validUtf8, true);
    assert.equal(result.lineEndings, 'crlf');
    assert.equal(result.text, '\uFEFFhello\r\nworld\r\n');
  });

  it('identifies LF-only, mixed, and empty line endings', () => {
    assert.equal(analyzeBytes(Buffer.from('a\nb\n')).lineEndings, 'lf');
    assert.equal(analyzeBytes(Buffer.from('a\r\nb\n')).lineEndings, 'mixed');
    assert.equal(analyzeBytes(Buffer.from('single')).lineEndings, 'none');
  });

  it('flags invalid UTF-8 bytes without throwing', () => {
    const result = analyzeBytes(Buffer.from([0xff, 0xfe, 0x41]));
    assert.equal(result.encoding, 'non-utf8');
    assert.equal(result.validUtf8, false);
  });

  it('rejects non-Buffer input', () => {
    assert.throws(() => analyzeBytes('text'), InventoryError);
  });
});

describe('extractBodyMetadata', () => {
  it('extracts the update timestamp from the corpus footer', () => {
    assert.deepEqual(extractBodyMetadata('更新时间：2026年09月06日15时28分20秒【譜寫新篇】'), {
      updatedAt: '2026-09-06T15:28:20',
      bodyYear: 2026,
    });
  });

  it('returns nulls when no timestamp is present', () => {
    assert.deepEqual(extractBodyMetadata('no timestamp here'), { updatedAt: null, bodyYear: null });
  });
});
