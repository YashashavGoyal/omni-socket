import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config/env';

/**
 * Parses CORS_ORIGIN into either '*' or an array of allowed origins (matching Socket.IO behavior).
 */
export function parseCorsOrigins(rawOrigin: string = config.CORS_ORIGIN): string | string[] {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*') {
    return '*';
  }
  const list = trimmed
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return list.length > 0 ? list : '*';
}

function resolveAllowedOriginHeader(requestOrigin: string | undefined, configured: string | string[]): string | null {
  if (configured === '*') {
    return '*';
  }
  if (requestOrigin && configured.includes(requestOrigin)) {
    return requestOrigin;
  }
  return null;
}

/**
 * Registers CORS (using config.CORS_ORIGIN) and HTTP security headers on Fastify.
 */
export function registerHttpSecurityAndCors(server: FastifyInstance): void {
  const allowedOrigins = parseCorsOrigins();

  server.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const requestOrigin = request.headers.origin;
    const allowOrigin = resolveAllowedOriginHeader(requestOrigin, allowedOrigins);

    if (allowOrigin) {
      reply.header('Access-Control-Allow-Origin', allowOrigin);
      if (allowOrigin !== '*') {
        reply.header('Vary', 'Origin');
      }
    }

    if (request.method === 'OPTIONS') {
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      reply.header(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-admin-key, x-application-id, x-api-key'
      );
      reply.header('Access-Control-Max-Age', '86400');
      return reply.status(204).send();
    }
  });

  server.addHook('onSend', async (_request: FastifyRequest, reply: FastifyReply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-XSS-Protection', '0');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:;"
    );

    if (config.NODE_ENV === 'production') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    return payload;
  });
}
