/**
 * In-memory inverted keyword index with deterministic serialization.
 *
 * Postings are compact objects `{ id, titleTf, bodyTf }` sorted by document ID.
 * The index stores no filesystem paths and is safe to persist as JSON.
 */
import { compareStrings, termFrequencies } from './tokenizer.mjs';

export class IndexError extends Error {
  constructor(message, code = 'INDEX_ERROR', cause) {
    super(message, { cause });
    this.name = 'IndexError';
    this.code = code;
  }
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

export class KeywordIndex {
  constructor() {
    /** @type {Map<string, Array<{id: string, titleTf: number, bodyTf: number}>>} */
    this.postings = new Map();
    /** @type {Map<string, number>} */
    this.titleLengths = new Map();
    /** @type {Map<string, number>} */
    this.bodyLengths = new Map();
  }

  /**
   * Add a document's title and body tokens.
   * Re-adding the same ID replaces the previous posting set.
   */
  addDocument(id, title, body) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new IndexError('Document id must be a non-empty string', 'INVALID_INPUT');
    }
    const titleTf = termFrequencies(title);
    const bodyTf = termFrequencies(body);
    let titleLength = 0;
    let bodyLength = 0;
    for (const count of titleTf.values()) titleLength += count;
    for (const count of bodyTf.values()) bodyLength += count;
    this.removeDocument(id);
    this.titleLengths.set(id, titleLength);
    this.bodyLengths.set(id, bodyLength);

    const terms = new Set([...titleTf.keys(), ...bodyTf.keys()]);
    for (const term of terms) {
      const list = this.postings.get(term) ?? [];
      list.push({ id, titleTf: titleTf.get(term) ?? 0, bodyTf: bodyTf.get(term) ?? 0 });
      this.postings.set(term, list);
    }
    return this;
  }

  /** Remove a document from all postings and length tables. */
  removeDocument(id) {
    this.titleLengths.delete(id);
    this.bodyLengths.delete(id);
    for (const [term, list] of this.postings) {
      const next = list.filter((posting) => posting.id !== id);
      if (next.length === 0) this.postings.delete(term);
      else this.postings.set(term, next);
    }
    return this;
  }

  getPostings(term) {
    return this.postings.get(term) ?? [];
  }

  documentFrequency(term) {
    return this.getPostings(term).length;
  }

  titleLength(id) {
    return this.titleLengths.get(id) ?? 0;
  }

  bodyLength(id) {
    return this.bodyLengths.get(id) ?? 0;
  }

  /** Return a sorted, JSON-serializable snapshot. */
  toJSON() {
    const postings = {};
    for (const term of [...this.postings.keys()].sort(compareStrings)) {
      postings[term] = this.getPostings(term)
        .slice()
        .sort((a, b) => compareStrings(a.id, b.id));
    }
    return { postings };
  }

  static fromJSON(data) {
    if (!data || typeof data !== 'object' || !data.postings || typeof data.postings !== 'object') {
      throw new IndexError('Invalid keyword index: missing postings object', 'INVALID_INDEX');
    }
    const index = new KeywordIndex();
    for (const [term, list] of Object.entries(data.postings)) {
      if (!Array.isArray(list)) {
        throw new IndexError(`Invalid postings for term: ${term}`, 'INVALID_INDEX');
      }
      for (const posting of list) {
        if (!posting || typeof posting.id !== 'string'
          || !isNonNegativeInteger(posting.titleTf)
          || !isNonNegativeInteger(posting.bodyTf)
          || (posting.titleTf === 0 && posting.bodyTf === 0)) {
          throw new IndexError(`Invalid posting for term: ${term}`, 'INVALID_INDEX');
        }
        const entries = index.postings.get(term) ?? [];
        entries.push({ id: posting.id, titleTf: posting.titleTf, bodyTf: posting.bodyTf });
        index.postings.set(term, entries);
      }
    }
    return index;
  }
}
