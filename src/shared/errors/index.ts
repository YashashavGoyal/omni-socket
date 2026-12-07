import { AppError } from './app-error';
import { ERROR_CODES, ERROR_MESSAGES } from './error.constants';
import { config } from '../../config/env';

export * from './error.constants';
export * from './app-error';
export * from './domain-errors';
export * from './fastify-error.handler';

export function formatErrorResponse(error: unknown) {
  if (error instanceof AppError) {
    return error.toJSON();
  }

  const isProd = config.NODE_ENV === 'production';

  return {
    status: 'error',
    code: ERROR_CODES.INTERNAL_SERVER_ERROR,
    message: !isProd && error instanceof Error ? error.message : ERROR_MESSAGES.INTERNAL_SERVER_ERROR,
  };
}
