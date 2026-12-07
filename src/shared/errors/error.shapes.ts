import { RESPONSE_STATUS, ErrorCode, ERROR_CODES } from './error.constants';

export interface ValidationIssueItem {
  field: string;
  message: string;
}

export interface ApiErrorShape {
  status: typeof RESPONSE_STATUS.ERROR;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Normalizes Zod validation issues into a single consistent details payload across all REST endpoints.
 */
export function formatZodIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>
): { errors: ValidationIssueItem[] } {
  return {
    errors: issues.map((issue) => ({
      field: issue.path.map(String).join('.') || 'body',
      message: issue.message,
    })),
  };
}

/**
 * Builds a standardized error envelope matching AppError.toJSON().
 */
export function buildErrorEnvelope(
  code: ErrorCode = ERROR_CODES.INTERNAL_SERVER_ERROR,
  message: string,
  details?: Record<string, unknown>
): ApiErrorShape {
  return {
    status: RESPONSE_STATUS.ERROR,
    code,
    message,
    ...(details && { details }),
  };
}
