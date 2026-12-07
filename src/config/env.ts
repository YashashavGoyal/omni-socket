import dotenv from 'dotenv';
import crypto from 'crypto';
import { z } from 'zod';

dotenv.config();

const optionalNonEmptyString = (minLen: number, minMsg: string) =>
  z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().min(minLen, { message: minMsg }).optional()
  );

const envBoolean = z.preprocess((val) => {
  if (typeof val === 'boolean') return val;
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    if (normalized === '' || normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
  }
  return val;
}, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(4000),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  CORS_ORIGIN: z.string().default('*'),

  // Master Admin Authentication Key
  ADMIN_API_KEY: optionalNonEmptyString(16, 'ADMIN_API_KEY must be at least 16 characters long'),

  // Token Signing Secret (for Ephemeral Client Connection Tokens)
  TOKEN_SIGNING_SECRET: optionalNonEmptyString(16, 'TOKEN_SIGNING_SECRET must be at least 16 characters long'),

  // Obfuscated Master Admin Dashboard Route Path (strictly non-empty, must start with /)
  ADMIN_PANEL_PATH: z.string().trim().default('/omni-portal-k'),

  // Database Configuration
  DATABASE_URL: z.string().default(''),

  // Dual-Tier Rate Limiting Configuration
  RATE_LIMIT_SOCKET_WINDOW_MS: z.coerce.number().int().positive().default(10000),
  RATE_LIMIT_SOCKET_MAX: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_APP_WINDOW_MS: z.coerce.number().int().positive().default(10000),
  RATE_LIMIT_APP_MAX: z.coerce.number().int().positive().default(1000),

  // Presence & Heartbeat Defaults
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(30000),

  // Redis Horizontal Scaling Configuration
  REDIS_ENABLED: envBoolean.default(false),
  REDIS_URL: z.string().default(''),
}).superRefine((data, ctx) => {
  if (data.NODE_ENV === 'production' && !data.ADMIN_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'ADMIN_API_KEY environment variable is strictly required in production mode!',
      path: ['ADMIN_API_KEY'],
    });
  }
  if (data.NODE_ENV === 'production' && !data.TOKEN_SIGNING_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'TOKEN_SIGNING_SECRET environment variable is strictly required in production mode!',
      path: ['TOKEN_SIGNING_SECRET'],
    });
  }
  if (!data.ADMIN_PANEL_PATH || !data.ADMIN_PANEL_PATH.startsWith('/')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'ADMIN_PANEL_PATH must be a non-empty path starting with /',
      path: ['ADMIN_PANEL_PATH'],
    });
  }
  if (data.REDIS_ENABLED && !data.REDIS_URL.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'REDIS_URL is strictly required when REDIS_ENABLED=true',
      path: ['REDIS_URL'],
    });
  }
}).transform((data) => {
  const adminApiKey = data.ADMIN_API_KEY || `omni_dev_${crypto.randomBytes(8).toString('hex')}`;
  const tokenSigningSecret =
    data.TOKEN_SIGNING_SECRET || data.ADMIN_API_KEY || `omni_dev_${crypto.randomBytes(16).toString('hex')}`;

  return {
    ...data,
    ADMIN_API_KEY: adminApiKey,
    TOKEN_SIGNING_SECRET: tokenSigningSecret,
  };
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error('❌ Invalid environment variables:', JSON.stringify(parsedEnv.error.format(), null, 2));
  process.exit(1);
}

export const config = parsedEnv.data;
export type AppConfig = z.infer<typeof envSchema>;

if (config.NODE_ENV !== 'production' && !process.env.ADMIN_API_KEY) {
  console.log(`🔑 [Security Notice] ADMIN_API_KEY not set in .env. Auto-generated session key: ${config.ADMIN_API_KEY}`);
}