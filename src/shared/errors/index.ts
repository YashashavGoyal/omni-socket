import { AppError } from './app-error';
import { ERROR_CODES, ERROR_MESSAGES } from './error.constants';
import { buildErrorEnvelope, ApiErrorShape } from './error.shapes';
import { config } from '../../config/env';

export * from './error.constants';
export * from './error.shapes';
export * from './app-error';
export * from './domain-errors';
export * from './fastify-error.handler';

export function formatErrorResponse(error: unknown): ApiErrorShape {
  if (error instanceof AppError) {
    return error.toJSON() as ApiErrorShape;
  }

  const isProd = config.NODE_ENV === 'production';
  const message =
    !isProd && error instanceof Error ? error.message : ERROR_MESSAGES.INTERNAL_SERVER_ERROR;

  return buildErrorEnvelope(ERROR_CODES.INTERNAL_SERVER_ERROR, message);
}
