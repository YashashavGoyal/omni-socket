import crypto from 'crypto';
import { asc, count, eq } from 'drizzle-orm';
import { db } from '../../../db';
import { applications } from '../../../db/schema';
import { ApplicationRecord, IApplicationRepository, PaginatedAppsResult } from '../IApplication';
import { ConflictError, InternalServerError, ERROR_MESSAGES } from '../../../shared/errors';

export class DrizzleApplicationRepository implements IApplicationRepository {
  public async findById(id: string): Promise<ApplicationRecord | null> {
    if (!db) return null;

    const results = await db
      .select()
      .from(applications)
      .where(eq(applications.id, id))
      .limit(1);

    if (results.length === 0) return null;

    const row = results[0];
    return {
      id: row.id,
      applicationId: row.applicationId,
      name: row.name,
      apiKeyHash: row.apiKeyHash,
      enabled: row.enabled,
      features: row.features,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  public async findByApplicationId(applicationId: string): Promise<ApplicationRecord | null> {
    if (!db) return null;

    const results = await db
      .select()
      .from(applications)
      .where(eq(applications.applicationId, applicationId))
      .limit(1);

    if (results.length === 0) return null;

    const row = results[0];
    return {
      id: row.id,
      applicationId: row.applicationId,
      name: row.name,
      apiKeyHash: row.apiKeyHash,
      enabled: row.enabled,
      features: row.features,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  public async createApp(
    appData: Omit<ApplicationRecord, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<ApplicationRecord> {
    if (!db) {
      throw new InternalServerError(ERROR_MESSAGES.DATABASE_NOT_CONNECTED);
    }

    const now = new Date();
    const id = crypto.randomUUID();

    const newRecord = {
      id,
      applicationId: appData.applicationId,
      name: appData.name,
      apiKeyHash: appData.apiKeyHash,
      enabled: appData.enabled,
      features: appData.features || { presence: true, rooms: true, events: true },
      createdAt: now,
      updatedAt: now,
    };

    try {
      const [inserted] = await db.insert(applications).values(newRecord).returning();

      return {
        id: inserted.id,
        applicationId: inserted.applicationId,
        name: inserted.name,
        apiKeyHash: inserted.apiKeyHash,
        enabled: inserted.enabled,
        features: inserted.features,
        createdAt: inserted.createdAt,
        updatedAt: inserted.updatedAt,
      };
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new ConflictError(`Application slug '${appData.applicationId}' already exists`);
      }
      throw err;
    }
  }

  public async listApps(): Promise<ApplicationRecord[]> {
    if (!db) return [];

    const rows = await db
      .select()
      .from(applications)
      .orderBy(asc(applications.createdAt), asc(applications.id));

    return rows.map((row) => ({
      id: row.id,
      applicationId: row.applicationId,
      name: row.name,
      apiKeyHash: row.apiKeyHash,
      enabled: row.enabled,
      features: row.features,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  public async listAppsPaginated(page: number, limit: number): Promise<PaginatedAppsResult> {
    if (!db) {
      return { items: [], total: 0, page, limit, totalPages: 1 };
    }

    const offset = (page - 1) * limit;
    const [countRows, rows] = await Promise.all([
      db.select({ total: count() }).from(applications),
      db
        .select()
        .from(applications)
        .orderBy(asc(applications.createdAt), asc(applications.id))
        .limit(limit)
        .offset(offset),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    return {
      items: rows.map((row) => ({
        id: row.id,
        applicationId: row.applicationId,
        name: row.name,
        apiKeyHash: row.apiKeyHash,
        enabled: row.enabled,
        features: row.features,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
      total,
      page,
      limit,
      totalPages,
    };
  }

  public async updateApp(
    id: string,
    updates: Partial<Omit<ApplicationRecord, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<ApplicationRecord | null> {
    if (!db) {
      throw new InternalServerError(ERROR_MESSAGES.DATABASE_NOT_CONNECTED);
    }

    const existing = await this.findById(id);
    if (!existing) return null;

    const now = new Date();
    const setPayload: Record<string, any> = {
      updatedAt: now,
    };

    if (updates.name !== undefined) {
      setPayload.name = updates.name;
    }
    if (updates.applicationId !== undefined) {
      setPayload.applicationId = updates.applicationId;
    }
    if (updates.enabled !== undefined) {
      setPayload.enabled = updates.enabled;
    }
    if (updates.features !== undefined) {
      setPayload.features = { ...existing.features, ...updates.features };
    }

    try {
      const [updatedRow] = await db
        .update(applications)
        .set(setPayload)
        .where(eq(applications.id, id))
        .returning();

      if (!updatedRow) return null;

      return {
        id: updatedRow.id,
        applicationId: updatedRow.applicationId,
        name: updatedRow.name,
        apiKeyHash: updatedRow.apiKeyHash,
        enabled: updatedRow.enabled,
        features: updatedRow.features,
        createdAt: updatedRow.createdAt,
        updatedAt: updatedRow.updatedAt,
      };
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new ConflictError(`Application slug '${updates.applicationId}' is already taken`);
      }
      throw err;
    }
  }

  public async rotateApiKey(id: string, newApiKeyHash: string): Promise<boolean> {
    if (!db) {
      throw new InternalServerError(ERROR_MESSAGES.DATABASE_NOT_CONNECTED);
    }

    const rows = await db
      .update(applications)
      .set({
        apiKeyHash: newApiKeyHash,
        updatedAt: new Date(),
      })
      .where(eq(applications.id, id))
      .returning({ id: applications.id });

    return rows.length > 0;
  }

  public async deleteApp(id: string): Promise<boolean> {
    if (!db) {
      throw new InternalServerError(ERROR_MESSAGES.DATABASE_NOT_CONNECTED);
    }

    const rows = await db
      .delete(applications)
      .where(eq(applications.id, id))
      .returning({ id: applications.id });

    return rows.length > 0;
  }

  public getScopedRoomKey(applicationId: string, roomId: string): string {
    return `${applicationId}:${roomId}`;
  }
}
