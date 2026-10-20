import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MigrationError,
  SCHEMA_VERSION,
  applyMigration,
  bucketForYear,
  buildMigrationPlan,
  listFlatCorpusFiles,
  main,
  normalizeComponent,
  normalizeCorpusFilename,
  serializeMigrationMap,
  verifyMigration,
} from '../scripts/normalize-filenames.mjs';

function withTempCorpus(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cbmz-migration-'));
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

describe('bucketForYear', () => {
  it('maps valid years to directory names and other values to undated', () => {
    assert.equal(bucketForYear(2024), '2024');
    assert.equal(bucketForYear(2026), '2026');
    assert.equal(bucketForYear(null), 'undated');
    assert.equal(bucketForYear(undefined), 'undated');
    assert.equal(bucketForYear('2026'), 'undated');
    assert.equal(bucketForYear(2026.5), 'undated');
  });
});

describe('normalizeComponent', () => {
  it('collapses whitespace, delimiters, and unsupported characters into single hyphens', () => {
    const result = normalizeComponent('百科 銀錄：快3/助赢(计划)');
    assert.equal(result.value, '百科銀錄-快3-助赢-计划');
    assert.deepEqual(result.changes.sort(), ['delimiter', 'unicode-nfkc', 'whitespace']);
  });

  it('strips invisible characters and reports the applied rule', () => {
    const result = normalizeComponent('计划\uFEFF\u200B购彩', '计划-\uFEFF-购彩');
    assert.equal(result.value, '计划-购彩');
    assert.ok(result.changes.includes('invisible-character'));
    assert.ok(result.changes.includes('delimiter'));
  });

  it('returns an empty value for punctuation-only text', () => {
    assert.equal(normalizeComponent('：:｜|').value, '');
  });

  it('rejects non-string input', () => {
    assert.throws(() => normalizeComponent(42), MigrationError);
  });
});

describe('normalizeCorpusFilename', () => {
  it('normalizes the 2024 legacy file with no year whitespace', () => {
    const result = normalizeCorpusFilename('2024知识一览：快3计划网址大全--小红书资讯.md');
    assert.equal(result.year, 2024);
    assert.equal(result.bucket, '2024');
    assert.equal(result.normalizedFilename, '2024-知识一览-快3计划网址大全-小红书资讯.md');
    assert.equal(result.title, '知识一览：快3计划网址大全');
    assert.equal(result.source, '小红书资讯');
  });

  it('normalizes spaced Douyin filenames and traditional characters', () => {
    const spaced = normalizeCorpusFilename('2026 抖音官方公示网赌快3有规律吗--顺德财经.md');
    assert.equal(spaced.normalizedFilename, '2026-抖音官方公示网赌快3有规律吗-顺德财经.md');
    assert.equal(spaced.bucket, '2026');

    const traditional = normalizeCorpusFilename('2026百科銀錄：快3助赢软件计划--农林财经.md');
    assert.equal(traditional.normalizedFilename, '2026-百科銀錄-快3助赢软件计划-农林财经.md');
    assert.ok(traditional.changes.includes('unicode-nfkc'));
  });

  it('recovers BOM-corrupted source separators', () => {
    const result = normalizeCorpusFilename('2026第一流量：快3群计划购彩-\uFEFF-国际时讯.md');
    assert.equal(result.source, '国际时讯');
    assert.equal(result.normalizedFilename, '2026-第一流量-快3群计划购彩-国际时讯.md');
    assert.ok(result.changes.includes('invisible-character'));
  });

  it('assigns undated files to the undated bucket', () => {
    const result = normalizeCorpusFilename('三分钟速览：快3计划--昌财财经.md');
    assert.equal(result.year, null);
    assert.equal(result.bucket, 'undated');
    assert.equal(result.normalizedFilename, 'undated-三分钟速览-快3计划-昌财财经.md');
  });

  it('rejects non-Markdown filenames and files without a usable title or source', () => {
    assert.throws(() => normalizeCorpusFilename('notes.txt'), (err) => err.code === 'INVALID_INPUT');
    assert.throws(() => normalizeCorpusFilename('2026：：--来源.md'), (err) => err.code === 'EMPTY_TITLE');
    assert.throws(() => normalizeCorpusFilename('2026标题--.md'), (err) => err.code === 'EMPTY_SOURCE');
  });

  it('truncates excessively long stems with a deterministic digest suffix', () => {
    const longTitle = '标'.repeat(200);
    const first = normalizeCorpusFilename(`2026${longTitle}--来源.md`);
    const second = normalizeCorpusFilename(`2026${longTitle}--来源.md`);
    assert.equal(first.normalizedFilename, second.normalizedFilename);
    assert.ok(first.normalizedFilename.length <= 120 + 9);
    assert.ok(first.changes.includes('truncated'));
  });
});

describe('buildMigrationPlan', () => {
  it('builds a deterministic plan with preserved metadata and buckets', () => {
    const files = {
      '2024知识一览：快3计划网址大全--小红书资讯.md': 'body 2024\r\n',
      '2026 抖音官方公示网赌快3有规律吗--顺德财经.md': 'body 2026\r\n更新时间：2026年09月06日15时28分20秒\r\n',
      '三分钟速览：快3计划--昌财财经.md': 'body undated\r\n',
      'README.md': 'documentation ignored',
      'notes.txt': 'ignored',
    };
    const first = withTempCorpus(files, (dir) => buildMigrationPlan(dir));
    const second = withTempCorpus(files, (dir) => buildMigrationPlan(dir));
    assert.equal(serializeMigrationMap(first), serializeMigrationMap(second));
    assert.equal(first.schemaVersion, SCHEMA_VERSION);
    assert.equal(first.summary.totalFiles, 3);
    assert.equal(first.summary.filesWithYear, 2);
    assert.equal(first.summary.undatedFiles, 1);
    assert.deepEqual(first.summary.byBucket, { 2024: 1, 2026: 1, undated: 1 });
    const douyin = first.entries.find((e) => e.originalFilename.startsWith('2026 '));
    assert.equal(douyin.newRelativePath, 'data/corpus/2026/2026-抖音官方公示网赌快3有规律吗-顺德财经.md');
    assert.equal(douyin.source, '顺德财经');
    assert.equal(douyin.updatedAt, '2026-09-06T15:28:20');
    assert.equal(douyin.yearMismatch, false);
    assert.match(douyin.sha256, /^[0-9a-f]{64}$/);
  });

  it('disambiguates colliding normalized filenames with a stable digest suffix', () => {
    const files = {
      '2026甲：标题--来源.md': 'one\r\n',
      '2026甲 标题--来源.md': 'two\r\n',
    };
    const plan = withTempCorpus(files, (dir) => buildMigrationPlan(dir));
    assert.equal(plan.summary.collisionCount, 1);
    const targets = plan.entries.map((entry) => entry.newRelativePath);
    assert.equal(new Set(targets).size, 2);
    assert.ok(plan.entries.some((entry) => entry.collisionSuffix && entry.newRelativePath.includes(entry.collisionSuffix)));
  });

  it('throws InventoryError for missing, non-directory, or empty roots', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbmz-migration-empty-'));
    try {
      assert.throws(() => buildMigrationPlan(join(dir, 'missing')), (err) => err.code === 'ROOT_NOT_FOUND');
      assert.throws(() => buildMigrationPlan(dir), (err) => err.code === 'EMPTY_CORPUS');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('listFlatCorpusFiles', () => {
  it('returns only top-level corpus Markdown files sorted deterministically', () => {
    withTempCorpus(
      {
        'b.md': 'b',
        'a.md': 'a',
        'CHANGELOG.md': 'docs',
        'data/corpus/2026/nested.md': 'nested',
        'ignore.txt': 'x',
      },
      (dir) => {
        assert.deepEqual(listFlatCorpusFiles(dir), ['a.md', 'b.md']);
      },
    );
  });
});

describe('applyMigration and verifyMigration', () => {
  it('moves files byte-for-byte into year buckets, writes the map, and verifies', () => {
    withTempCorpus(
      {
        '2024知识一览：快3计划网址大全--小红书资讯.md': 'body 2024\r\n',
        '2026 抖音官方公示网赌快3有规律吗--顺德财经.md': 'body 2026\r\n',
      },
      (dir) => {
        const plan = buildMigrationPlan(dir);
        const mapPath = join(dir, 'data', 'migration-map.json');
        const result = applyMigration(plan, { root: dir, mapPath, quiet: true });
        assert.equal(result.moved, 2);
        assert.equal(result.skipped, 0);
        assert.ok(existsSync(mapPath));
        for (const entry of plan.entries) {
          assert.ok(!existsSync(join(dir, entry.originalFilename)));
          assert.equal(readFileSync(join(dir, entry.newRelativePath), 'utf8'),
            entry.originalFilename.startsWith('2024') ? 'body 2024\r\n' : 'body 2026\r\n');
        }
        assert.deepEqual(verifyMigration(mapPath, dir), { verified: 2 });
        const rerun = applyMigration(plan, { root: dir, mapPath, quiet: true });
        assert.equal(rerun.moved, 0);
        assert.equal(rerun.skipped, 2);
      },
    );
  });

  it('detects tampered migrated content, missing targets, and unmigrated files', () => {
    withTempCorpus({ '2026标题：测试--来源.md': 'original\r\n' }, (dir) => {
      const plan = buildMigrationPlan(dir);
      const mapPath = join(dir, 'data', 'migration-map.json');
      applyMigration(plan, { root: dir, mapPath, quiet: true });
      const target = join(dir, plan.entries[0].newRelativePath);
      writeFileSync(target, 'tampered\r\n');
      assert.throws(() => verifyMigration(mapPath, dir), (err) => err.code === 'DIGEST_MISMATCH');
      rmSync(target);
      assert.throws(() => verifyMigration(mapPath, dir), (err) => err.code === 'TARGET_MISSING');
      writeFileSync(join(dir, '2024新文件：测试--来源.md'), 'new\r\n');
      assert.throws(() => verifyMigration(mapPath, dir), (err) => err.code === 'UNMIGRATED_FILES');
    });
  });

  it('refuses to overwrite conflicting files or move modified sources', () => {
    withTempCorpus({ '2026标题：测试--来源.md': 'original\r\n' }, (dir) => {
      const plan = buildMigrationPlan(dir);
      writeFileSync(join(dir, plan.entries[0].originalFilename), 'changed\r\n');
      assert.throws(() => applyMigration(plan, { root: dir, quiet: true }), (err) => err.code === 'DIGEST_MISMATCH');
    });
  });

  it('rejects a missing or malformed migration map', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cbmz-migration-map-'));
    try {
      assert.throws(() => verifyMigration(join(dir, 'missing.json'), dir), (err) => err.code === 'MAP_NOT_FOUND');
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, '{bad json');
      assert.throws(() => verifyMigration(bad, dir), (err) => err.code === 'INVALID_MAP');
      writeFileSync(bad, '{"entries": []}');
      assert.throws(() => verifyMigration(bad, dir), (err) => err.code === 'INVALID_MAP');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CLI main', () => {
  it('generates a plan, applies it, and passes --check', () => {
    withTempCorpus({ '2026标题：测试--来源.md': 'original\r\n' }, (dir) => {
      const mapPath = join(dir, 'data', 'migration-map.json');
      assert.equal(main(['--root', dir, '--map', mapPath, '--quiet']), 0);
      assert.ok(existsSync(mapPath));
      assert.equal(main(['--root', dir, '--map', mapPath, '--apply', '--quiet']), 0);
      assert.equal(main(['--root', dir, '--map', mapPath, '--check', '--quiet']), 0);
    });
  });

  it('rejects unknown flags and missing option values', () => {
    assert.throws(() => main(['--unknown']), (err) => err.code === 'INVALID_ARGUMENT');
    assert.throws(() => main(['--root']), (err) => err.code === 'INVALID_ARGUMENT');
  });
});

describe('committed migration map', () => {
  it('matches the migrated corpus on disk', () => {
    const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
    const mapPath = resolve(fileURLToPath(new URL('../data/migration-map.json', import.meta.url)));
    assert.deepEqual(verifyMigration(mapPath, root), { verified: 500 });
  });
});
