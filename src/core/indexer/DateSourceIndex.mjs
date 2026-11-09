/**
 * Deterministic date and source facet indexes derived from Article records.
 *
 * Date buckets include year (`YYYY`), month (`YYYY-MM`), exact day
 * (`YYYY-MM-DD`), and `undated` for records without a usable date. Source
 * buckets use the normalized source label or `undated`.
 */
import { compareStrings } from './tokenizer.mjs';

export const UNDATED = 'undated';

/** Build a sorted map of bucket name -> sorted array of document IDs. */
export function buildFacetIndex(records, keyExtractor) {
  const buckets = new Map();
  for (const record of records) {
    const keys = keyExtractor(record);
    for (const key of keys) {
      const ids = buckets.get(key) ?? [];
      ids.push(record.id);
      buckets.set(key, ids);
    }
  }
  const sorted = {};
  for (const key of [...buckets.keys()].sort(compareStrings)) {
    sorted[key] = [...new Set(buckets.get(key))].sort(compareStrings);
  }
  return sorted;
}

/** Return date facet keys for a normalized Article record. */
export function dateBucketsFor(record) {
  const date = typeof record?.date === 'string' ? record.date : null;
  if (!date) return [UNDATED];
  const [year, month, day] = date.split('-');
  return [year, `${year}-${month}`, date];
}

/** Return source facet keys for a normalized Article record. */
export function sourceBucketsFor(record) {
  return [typeof record?.source === 'string' && record.source.length > 0 ? record.source : UNDATED];
}

/** Build the date facet index from Article records. */
export function buildDateIndex(records) {
  return buildFacetIndex(records, dateBucketsFor);
}

/** Build the source facet index from Article records. */
export function buildSourceIndex(records) {
  return buildFacetIndex(records, sourceBucketsFor);
}

/** Build the status facet index from Article records. */
export function buildStatusIndex(records) {
  return buildFacetIndex(records, (record) => [record?.status ?? 'unknown']);
}

/** Return the intersection of ID sets from a facet index, sorted deterministically. */
export function facetIntersection(facetIndex, keys) {
  if (!keys || keys.length === 0) return null;
  let result = null;
  for (const key of keys) {
    const ids = facetIndex[key];
    if (!Array.isArray(ids)) return [];
    const set = result === null ? new Set(ids) : new Set(ids.filter((id) => result.has(id)));
    result = set;
  }
  return result === null ? null : [...result].sort(compareStrings);
}

/** Return the union of ID sets from a facet index, sorted deterministically. */
export function facetUnion(facetIndex, keys) {
  if (!keys || keys.length === 0) return null;
  const result = new Set();
  for (const key of keys) {
    const ids = facetIndex[key];
    if (!Array.isArray(ids)) continue;
    for (const id of ids) result.add(id);
  }
  return [...result].sort(compareStrings);
}
