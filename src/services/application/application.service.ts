import crypto from 'crypto';
import { cryptoService } from '../../shared/crypto/crypto.service';
import { ApplicationFeatures, ApplicationRecord } from './IApplication';
import { applicationRepository } from './application.repository';
import { isDbConnected, sqlClient } from '../../db';
import { NotFoundError, ConflictError, ValidationError, ERROR_MESSAGES } from '../../shared/errors';

export type SanitizedApplicationRecord = Omit<ApplicationRecord, 'apiKeyHash'>;

const RESERVED_APP_SLUGS = new Set(['app', 'user', 'socket', 'system', 'admin']);
const SLUG_CACHE_TTL_MS = 5000;

interface CachedAppEntry {
  record: ApplicationRecord | null;
  expiresAt: number;
}

export interface CreateAppInput {
  name: string;
  applicationId?: string;
  enabled?: boolean;
  features?: ApplicationFeatures;
}

export interface UpdateAppInput {
  name?: string;
  applicationId?: string;
  enabled?: boolean;
  features?: ApplicationFeatures;
}

export interface CreatedAppResult {
  record: SanitizedApplicationRecord;
  apiKey: string;
}

export class ApplicationService {
  private slugCache = new Map<string, CachedAppEntry>();

  /**
   * Invalidates cached tenant lookup entries (called on mutations).
   */
  public invalidateSlugCache(applicationId?: string): void {
    if (applicationId) {
      this.slugCache.delete(applicationId);
    } else {
      this.slugCache.clear();
    }
  }

  /**
   * Cached lookup of raw ApplicationRecord by slug to avoid hitting Postgres on every socket event.
   */
  private async findRawBySlugCached(applicationId: string): Promise<ApplicationRecord | null> {
    const now = Date.now();
    const cached = this.slugCache.get(applicationId);
    if (cached && cached.expiresAt > now) {
      return cached.record;
    }

    const record = await applicationRepository.findByApplicationId(applicationId);
    this.slugCache.set(applicationId, { record, expiresAt: now + SLUG_CACHE_TTL_MS });
    return record;
  }

  /**
   * Helper method to strip sensitive credentials (apiKeyHash) from an application record.
   */
  private sanitize(app: ApplicationRecord): SanitizedApplicationRecord {
    const { apiKeyHash, ...sanitized } = app;
    return sanitized;
  }

  /**
   * Validates client credentials during Socket.IO handshake authentication (uses applicationId slug).
   */
  public async validateAppCredentials(applicationId: string, rawApiKey: string): Promise<boolean> {
    const app = await this.findRawBySlugCached(applicationId);
    if (!app || !app.enabled) {
      return false;
    }

    return cryptoService.verifyHash(rawApiKey, app.apiKeyHash);
  }

  /**
   * Returns sanitized enabled application by slug (cached), or null if missing/disabled.
   */
  public async findEnabledAppBySlug(applicationId: string): Promise<SanitizedApplicationRecord | null> {
    const app = await this.findRawBySlugCached(applicationId);
    if (!app || !app.enabled) {
      return null;
    }
    return this.sanitize(app);
  }

  /**
   * Retrieves an application by its primary UUID id.
   */
  public async getApp(id: string): Promise<SanitizedApplicationRecord> {
    const app = await applicationRepository.findById(id);
    if (!app) {
      throw new NotFoundError(`Application with ID '${id}' not found`);
    }
    return this.sanitize(app);
  }

  /**
   * Retrieves an application by its public applicationId slug.
   */
  public async getAppBySlug(applicationId: string): Promise<SanitizedApplicationRecord> {
    const app = await applicationRepository.findByApplicationId(applicationId);
    if (!app) {
      throw new NotFoundError(`Application with slug '${applicationId}' not found`);
    }
    return this.sanitize(app);
  }

  /**
   * Internal helper to fetch raw ApplicationRecord (including apiKeyHash).
   */
  private async getRawApp(id: string): Promise<ApplicationRecord> {
    const app = await applicationRepository.findById(id);
    if (!app) {
      throw new NotFoundError(`Application with ID '${id}' not found`);
    }
    return app;
  }

  /**
   * Registers a new tenant application.
   * - Uses user-provided applicationId slug if available (validating uniqueness).
   * - Or auto-generates a human-friendly slug / app_... identifier if omitted.
   */
  public async registerApp(input: CreateAppInput): Promise<CreatedAppResult> {
    let applicationId: string;

    if (input.applicationId) {
      if (RESERVED_APP_SLUGS.has(input.applicationId)) {
        throw new ValidationError(`Application slug '${input.applicationId}' is reserved and cannot be used`);
      }
      const existing = await applicationRepository.findByApplicationId(input.applicationId);
      if (existing) {
        throw new ConflictError(`Application slug '${input.applicationId}' already exists`);
      }
      applicationId = input.applicationId;
    } else {
      const baseSlug =
        input.name
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');

      if (!baseSlug) {
        throw new ValidationError(ERROR_MESSAGES.INVALID_APP_NAME);
      }

      const safeBaseSlug = RESERVED_APP_SLUGS.has(baseSlug) ? `${baseSlug}-app` : baseSlug;
      const existing = await applicationRepository.findByApplicationId(safeBaseSlug);
      if (existing) {
        applicationId = `${safeBaseSlug}-${crypto.randomBytes(3).toString('hex')}`;
      } else {
        applicationId = safeBaseSlug;
      }
    }

    const rawApiKey = cryptoService.generateApiKey();
    const apiKeyHash = cryptoService.hash(rawApiKey);

    const record = await applicationRepository.createApp({
      applicationId,
      name: input.name.trim(),
      apiKeyHash,
      enabled: input.enabled ?? true,
      features: input.features || { presence: true, rooms: true, events: true },
    });

    this.invalidateSlugCache(record.applicationId);
    return { record: this.sanitize(record), apiKey: rawApiKey };
  }

  public async listApps(): Promise<SanitizedApplicationRecord[]> {
    const apps = await applicationRepository.listApps();
    return apps.map((app) => this.sanitize(app));
  }

  public async listAppsPaginated(
    page: number = 1,
    limit: number = 50
  ): Promise<{
    items: SanitizedApplicationRecord[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const safePage = Math.max(1, Math.floor(page));
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const result = await applicationRepository.listAppsPaginated(safePage, safeLimit);
    return {
      ...result,
      items: result.items.map((app) => this.sanitize(app)),
    };
  }

  /**
   * Updates an application by its primary UUID id. Supports changing the applicationId slug.
   */
  public async updateApp(id: string, updates: UpdateAppInput): Promise<SanitizedApplicationRecord> {
    const existing = await this.getRawApp(id);

    if (updates.applicationId && updates.applicationId !== existing.applicationId) {
      if (RESERVED_APP_SLUGS.has(updates.applicationId)) {
        throw new ValidationError(`Application slug '${updates.applicationId}' is reserved and cannot be used`);
      }
      const taken = await applicationRepository.findByApplicationId(updates.applicationId);
      if (taken) {
        throw new ConflictError(`Application slug '${updates.applicationId}' is already taken`);
      }
    }

    const updated = await applicationRepository.updateApp(id, updates);
    this.invalidateSlugCache(existing.applicationId);
    if (updated) {
      this.invalidateSlugCache(updated.applicationId);
    }
    return this.sanitize(updated!);
  }

  public async rotateApiKey(id: string): Promise<{ id: string; applicationId: string; newApiKey: string }> {
    const app = await this.getRawApp(id);

    const newApiKey = cryptoService.generateApiKey();
    const newApiKeyHash = cryptoService.hash(newApiKey);

    await applicationRepository.rotateApiKey(id, newApiKeyHash);
    this.invalidateSlugCache(app.applicationId);

    return { id, applicationId: app.applicationId, newApiKey };
  }

  public async deleteApp(id: string): Promise<boolean> {
    const app = await this.getRawApp(id);
    const deleted = await applicationRepository.deleteApp(id);
    this.invalidateSlugCache(app.applicationId);
    return deleted;
  }

  public getScopedRoomKey(applicationId: string, roomId: string): string {
    return applicationRepository.getScopedRoomKey(applicationId, roomId);
  }

  /**
   * Dynamic health check verifying repository accessibility without full-table scans.
   */
  public async isHealthy(): Promise<boolean> {
    try {
      if (sqlClient) {
        return await isDbConnected();
      }
      await applicationRepository.findByApplicationId('ourtime');
      return true;
    } catch {
      return false;
    }
  }
}

export const applicationService = new ApplicationService();
