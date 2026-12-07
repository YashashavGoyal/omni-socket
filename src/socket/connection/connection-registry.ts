import { ConnectionContext } from './IConnection';

export class ConnectionRegistry {
  private connectionsBySocketId = new Map<string, ConnectionContext>();
  private socketsByAppUser = new Map<string, Set<string>>();

  private getAppUserKey(applicationId: string, userId: string): string {
    return `${applicationId}:${userId}`;
  }

  /**
   * Registers an active connection session.
   */
  public register(context: ConnectionContext): void {
    this.connectionsBySocketId.set(context.socketId, context);

    if (context.applicationId && context.userId) {
      const key = this.getAppUserKey(context.applicationId, context.userId);
      if (!this.socketsByAppUser.has(key)) {
        this.socketsByAppUser.set(key, new Set());
      }
      this.socketsByAppUser.get(key)!.add(context.socketId);
    }
  }

  /**
   * Unregisters a connection session when a socket disconnects.
   */
  public unregister(socketId: string): ConnectionContext | undefined {
    const context = this.connectionsBySocketId.get(socketId);
    if (!context) return undefined;

    this.connectionsBySocketId.delete(socketId);

    if (context.applicationId && context.userId) {
      const key = this.getAppUserKey(context.applicationId, context.userId);
      const userSockets = this.socketsByAppUser.get(key);
      if (userSockets) {
        userSockets.delete(socketId);
        if (userSockets.size === 0) {
          this.socketsByAppUser.delete(key);
        }
      }
    }

    return context;
  }

  /**
   * Get context by socket ID.
   */
  public getBySocketId(socketId: string): ConnectionContext | undefined {
    return this.connectionsBySocketId.get(socketId);
  }

  /**
   * Get all active socket IDs for a given user scoped to a tenant application.
   */
  public getSocketsByAppAndUser(applicationId: string, userId: string): string[] {
    const sockets = this.socketsByAppUser.get(this.getAppUserKey(applicationId, userId));
    return sockets ? Array.from(sockets) : [];
  }

  /**
   * Get all active socket IDs for a given user (optionally scoped by applicationId).
   */
  public getSocketsByUserId(userId: string, applicationId?: string): string[] {
    if (applicationId) {
      return this.getSocketsByAppAndUser(applicationId, userId);
    }
    const matched: string[] = [];
    for (const ctx of this.connectionsBySocketId.values()) {
      if (ctx.userId === userId) {
        matched.push(ctx.socketId);
      }
    }
    return matched;
  }

  /**
   * Get all active socket IDs belonging to a tenant application.
   */
  public getSocketsByApp(applicationId: string): string[] {
    const matched: string[] = [];
    for (const ctx of this.connectionsBySocketId.values()) {
      if (ctx.applicationId === applicationId) {
        matched.push(ctx.socketId);
      }
    }
    return matched;
  }

  /**
   * Get total number of active connections.
   */
  public getActiveConnectionCount(): number {
    return this.connectionsBySocketId.size;
  }

  /**
   * Get total number of unique active tenant-scoped users.
   */
  public getActiveUserCount(): number {
    return this.socketsByAppUser.size;
  }

  /**
   * Health check verifying internal connection registry state.
   */
  public isHealthy(): boolean {
    return this.connectionsBySocketId !== undefined && this.socketsByAppUser !== undefined;
  }
}

export const connectionRegistry = new ConnectionRegistry();
