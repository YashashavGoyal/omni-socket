import { Socket } from 'socket.io';
import { TooManyRequestsError } from '../shared/errors';
import { config } from '../config/env';
import { redisService } from '../services/redis/redis.service';

const REDIS_RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

export class RateLimiterService {
  private windows = new Map<string, RateLimitWindow>();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private checkCounter = 0;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      this.cleanupExpiredWindows();
    }, 60_000);
    this.cleanupTimer.unref();
  }

  /**
   * Stops the periodic cleanup timer (used during graceful shutdown).
   */
  public stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Immediately removes a disconnected socket's rate-limit entry to prevent memory growth.
   */
  public clearSocket(socketId: string): void {
    this.windows.delete(`socket:${socketId}`);
  }

  /**
   * Asserts rate limit for a given key (e.g. socket.id or applicationId).
   * @param key Unique key to rate limit
   * @param maxRequests Maximum allowed requests in window
   * @param windowMs Window duration in milliseconds (default: config.RATE_LIMIT_SOCKET_WINDOW_MS)
   */
  public checkRateLimit(
    key: string,
    maxRequests: number = config.RATE_LIMIT_SOCKET_MAX,
    windowMs: number = config.RATE_LIMIT_SOCKET_WINDOW_MS
  ): void {
    const now = Date.now();
    this.checkCounter += 1;
    if (this.checkCounter % 1000 === 0 && this.windows.size > 1000) {
      this.cleanupExpiredWindows();
    }

    const windowData = this.windows.get(key);

    if (!windowData || now > windowData.resetAt) {
      this.windows.set(key, {
        count: 1,
        resetAt: now + windowMs,
      });
      return;
    }

    if (windowData.count >= maxRequests) {
      throw new TooManyRequestsError('Rate limit exceeded: Too many requests. Please slow down.', {
        key,
        maxRequests,
        resetInMs: windowData.resetAt - now,
      });
    }

    windowData.count += 1;
  }

  /**
   * Distributed-aware rate limit check: uses Redis atomic counter when REDIS_ENABLED=true,
   * falling back to in-memory windows otherwise.
   */
  public async checkRateLimitAsync(
    key: string,
    maxRequests: number = config.RATE_LIMIT_SOCKET_MAX,
    windowMs: number = config.RATE_LIMIT_SOCKET_WINDOW_MS
  ): Promise<void> {
    if (redisService.isRedisEnabled()) {
      const redisClient = redisService.getDataClient();
      if (redisClient) {
        try {
          const redisKey = `omni:ratelimit:${key}`;
          const result = (await redisClient.eval(
            REDIS_RATE_LIMIT_LUA,
            1,
            redisKey,
            String(windowMs)
          )) as [number, number];
          const count = Number(result?.[0] ?? 0);
          const ttlMs = Number(result?.[1] ?? windowMs);

          if (count > maxRequests) {
            throw new TooManyRequestsError('Rate limit exceeded: Too many requests. Please slow down.', {
              key,
              maxRequests,
              resetInMs: Math.max(0, ttlMs),
            });
          }
          return;
        } catch (err) {
          if (err instanceof TooManyRequestsError) {
            throw err;
          }
          console.warn('[RateLimiter] Redis rate limit check failed, falling back to local memory:', err);
        }
      }
    }

    this.checkRateLimit(key, maxRequests, windowMs);
  }

  /**
   * Enforces dual-tier rate limiting: Socket level (connection tab) + Tenant Application level.
   */
  public assertDualTierRateLimit(
    socket: Socket,
    socketMax: number = config.RATE_LIMIT_SOCKET_MAX,
    appMax: number = config.RATE_LIMIT_APP_MAX,
    socketWindowMs: number = config.RATE_LIMIT_SOCKET_WINDOW_MS,
    appWindowMs: number = config.RATE_LIMIT_APP_WINDOW_MS
  ): void {
    // 1. Per-Socket Connection Limit
    this.checkRateLimit(`socket:${socket.id}`, socketMax, socketWindowMs);

    // 2. Per-Tenant Application Bandwidth Limit
    const appId = socket.data.applicationId as string | undefined;
    if (appId) {
      this.checkRateLimit(`app:${appId}`, appMax, appWindowMs);
    }
  }

  /**
   * Enforces dual-tier rate limiting using Redis when enabled, or local memory otherwise.
   */
  public async assertDualTierRateLimitAsync(
    socket: Socket,
    socketMax: number = config.RATE_LIMIT_SOCKET_MAX,
    appMax: number = config.RATE_LIMIT_APP_MAX,
    socketWindowMs: number = config.RATE_LIMIT_SOCKET_WINDOW_MS,
    appWindowMs: number = config.RATE_LIMIT_APP_WINDOW_MS
  ): Promise<void> {
    await this.checkRateLimitAsync(`socket:${socket.id}`, socketMax, socketWindowMs);

    const appId = socket.data.applicationId as string | undefined;
    if (appId) {
      await this.checkRateLimitAsync(`app:${appId}`, appMax, appWindowMs);
    }
  }

  /**
   * Cleanup expired rate limit windows to prevent memory growth.
   */
  public cleanupExpiredWindows(): void {
    const now = Date.now();
    for (const [key, windowData] of this.windows.entries()) {
      if (now > windowData.resetAt) {
        this.windows.delete(key);
      }
    }
  }
}

export const rateLimiterService = new RateLimiterService();
