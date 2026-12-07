export interface ApplicationFeatures {
  presence?: boolean;
  rooms?: boolean;
  events?: boolean;
  [key: string]: boolean | undefined;
}

export interface ApplicationRecord {
  id: string;            // Primary UUID Identifier
  applicationId: string; // Unique tenant slug (e.g. 'ourtime')
  name: string;          // Human-readable application display name
  apiKeyHash: string;    // Hashed secret key for authentication
  enabled: boolean;      // Status flag
  features?: ApplicationFeatures; // Tenant service entitlement feature flags
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedAppsResult {
  items: ApplicationRecord[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface IApplicationRepository {
  findById(id: string): Promise<ApplicationRecord | null>;
  findByApplicationId(applicationId: string): Promise<ApplicationRecord | null>;
  createApp(app: Omit<ApplicationRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<ApplicationRecord>;
  listApps(): Promise<ApplicationRecord[]>;
  listAppsPaginated(page: number, limit: number): Promise<PaginatedAppsResult>;
  updateApp(
    id: string,
    updates: Partial<Omit<ApplicationRecord, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<ApplicationRecord | null>;
  rotateApiKey(id: string, newApiKeyHash: string): Promise<boolean>;
  deleteApp(id: string): Promise<boolean>;
  getScopedRoomKey(applicationId: string, roomId: string): string;
}
