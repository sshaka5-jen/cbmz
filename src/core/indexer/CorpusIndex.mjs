/**
 * Deterministic corpus index assembly and persistence helpers.
 *
 * A CorpusIndex is a plain JSON-serializable structure containing compact
 * document metadata/body, an inverted keyword index, and date/source/status
 * facet indexes. Identical input article sets always produce identical bytes.
 */
import { INDEX_SCHEMA_VERSION, compareStrings } from './tokenizer.mjs';
import { KeywordIndex, IndexError } from './KeywordIndex.mjs';
import { buildDateIndex, buildSourceIndex, buildStatusIndex } from './DateSourceIndex.mjs';

export const INDEX_GENERATED_BY = 'scripts/build-index.mjs';
export { INDEX_SCHEMA_VERSION };

/** Compact indexed document shape (keeps search snippets self-contained). */
export function compactDocument(article) {
  if (!article || typeof article.id !== 'string' || typeof article.body !== 'string') {
    throw new IndexError('Cannot index an invalid article record', 'INVALID_ARTICLE');
  }
  return {
    id: article.id,
    title: article.title ?? '',
    date: article.date ?? null,
    updatedAt: article.updatedAt ?? null,
    dateSource: article.dateSource ?? 'none',
    datePrecision: article.datePrecision ?? 'none',
    source: article.source ?? null,
    status: article.status ?? 'valid',
    relativePath: article.relativePath ?? '',
    normalizedFilename: article.normalizedFilename ?? '',
    body: article.body,
  };
}

export class CorpusIndex {
  constructor({ documents, keywordIndex, dateIndex, sourceIndex, statusIndex, stats }) {
    this.schemaVersion = INDEX_SCHEMA_VERSION;
    this.generatedBy = INDEX_GENERATED_BY;
    this.documents = documents;
    this.keywordIndex = keywordIndex;
    this.dateIndex = dateIndex;
    this.sourceIndex = sourceIndex;
    this.statusIndex = statusIndex;
    this.stats = stats;
  }

  static fromArticles(articles) {
    if (!Array.isArray(articles)) {
      throw new IndexError('fromArticles expects an array of articles', 'INVALID_INPUT');
    }
    const sorted = articles
      .map(compactDocument)
      .sort((a, b) => compareStrings(a.id, b.id));
    const seen = new Set();
    for (const doc of sorted) {
      if (seen.has(doc.id)) {
        throw new IndexError(`Duplicate document id in corpus: ${doc.id}`, 'DUPLICATE_ID');
      }
      seen.add(doc.id);
    }

    const keywordIndex = new KeywordIndex();
    for (const doc of sorted) {
      keywordIndex.addDocument(doc.id, doc.title, doc.body);
    }
    const dateIndex = buildDateIndex(sorted);
    const sourceIndex = buildSourceIndex(sorted);
    const statusIndex = buildStatusIndex(sorted);
    const dates = sorted.map((doc) => doc.date).filter((date) => typeof date === 'string').sort(compareStrings);
    const titleLengths = [...keywordIndex.titleLengths.values()];
    const bodyLengths = [...keywordIndex.bodyLengths.values()];
    const stats = {
      documentCount: sorted.length,
      distinctTerms: keywordIndex.postings.size,
      totalPostings: [...keywordIndex.postings.values()].reduce((sum, list) => sum + list.length, 0),
      distinctSources: Object.keys(sourceIndex).length,
      distinctDates: Object.keys(dateIndex).length,
      avgTitleLength: titleLengths.length > 0
        ? Math.round((titleLengths.reduce((sum, value) => sum + value, 0) / titleLengths.length) * 1e6) / 1e6
        : 0,
      avgBodyLength: bodyLengths.length > 0
        ? Math.round((bodyLengths.reduce((sum, value) => sum + value, 0) / bodyLengths.length) * 1e6) / 1e6
        : 0,
      earliestDate: dates[0] ?? null,
      latestDate: dates.length > 0 ? dates[dates.length - 1] : null,
    };
    return new CorpusIndex({ documents: sorted, keywordIndex, dateIndex, sourceIndex, statusIndex, stats });
  }

  static fromJSON(data) {
    if (!data || typeof data !== 'object') {
      throw new IndexError('Index data must be an object', 'INVALID_INDEX');
    }
    if (data.schemaVersion !== INDEX_SCHEMA_VERSION) {
      throw new IndexError(`Unsupported index schemaVersion: ${data.schemaVersion}`, 'SCHEMA_MISMATCH');
    }
    for (const field of ['documents', 'dateIndex', 'sourceIndex', 'statusIndex', 'stats']) {
      if (!data[field] || typeof data[field] !== 'object') {
        throw new IndexError(`Invalid index: missing ${field}`, 'INVALID_INDEX');
      }
    }
    if (!Array.isArray(data.documents)) {
      throw new IndexError('Invalid index: documents must be an array', 'INVALID_INDEX');
    }
    const documents = data.documents.slice().sort((a, b) => compareStrings(a.id, b.id));
    const keywordIndex = KeywordIndex.fromJSON({ postings: data.keywordIndex?.postings });
    return new CorpusIndex({
      documents,
      keywordIndex,
      dateIndex: data.dateIndex,
      sourceIndex: data.sourceIndex,
      statusIndex: data.statusIndex,
      stats: data.stats,
    });
  }

  getDocument(id) {
    return this.documents.find((doc) => doc.id === id) ?? null;
  }

  toJSON() {
    return {
      schemaVersion: this.schemaVersion,
      generatedBy: this.generatedBy,
      stats: this.stats,
      documents: this.documents,
      keywordIndex: this.keywordIndex.toJSON(),
      dateIndex: this.dateIndex,
      sourceIndex: this.sourceIndex,
      statusIndex: this.statusIndex,
    };
  }
}

/** Deterministic JSON serialization for index artifacts. */
export function serializeIndex(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}
