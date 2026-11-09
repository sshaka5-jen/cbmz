/**
 * Structured error object carrying stable codes, context and recovery metadata.
 */
import { ERROR_MESSAGES, isErrorCode, isFatalCode, severityForCode } from './error-codes.mjs';

/** Normalize arbitrary context into a JSON-serializable plain object. */
export function sanitizeContext(context) {
  if (!context || typeof context !== 'object') return {};
  const result = {};
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
    if (value instanceof Error) {
      result[key] = { name: value.name, message: value.message, code: value.code ?? null };
    } else if (value === null || typeof value !== 'object') {
      result[key] = value;
    } else {
      try {
        result[key] = JSON.parse(JSON.stringify(value));
      } catch {
        result[key] = String(value);
      }
    }
  }
  return result;
}
