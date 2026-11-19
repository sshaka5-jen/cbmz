/** Public entry point for structured errors and boundary validation. */
export {
  ARTICLE_ERROR_CODES,
  ARTICLE_WARNING_CODES,
  ERROR_CODES,
  ERROR_MESSAGES,
  FATAL_CODES,
  SEVERITIES,
  isErrorCode,
  isFatalCode,
  severityForCode,
} from './error-codes.mjs';
export { CbmzError, formatError, pathTraversalError, sanitizeContext } from './CbmzError.mjs';
export {
  BOUNDARY_LIMITS,
  checkPathWithinRoot,
  classifyIssueCode,
  formatCodeList,
  validateBoundary,
} from './boundary.mjs';
export { ExecutionMode, executeBoundaryChecks, runWithMode } from './execution-mode.mjs';
