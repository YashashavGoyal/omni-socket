import { Socket } from 'socket.io';
import { applicationService } from '../application/application.service';
import { ForbiddenError, ValidationError, ERROR_MESSAGES } from '../../shared/errors';
import { ClientTokenGrants } from './IAuth';

const RESERVED_SYSTEM_EVENTS = new Set([
  'connect',
  'disconnect',
  'disconnecting',
  'connect_error',
  'error',
  'server:shutdown',
  'room:joined',
  'room:left',
  'room:error',
  'event:error',
  'presence:changed',
  'presence:updated',
  'presence:pong',
  'presence:error',
]);

export class AuthorizationService {
  /**
   * Prevents clients from spoofing reserved internal/system socket events.
   */
  public assertAllowedEventName(eventName: string): void {
    const normalized = eventName.trim().toLowerCase();
    if (RESERVED_SYSTEM_EVENTS.has(normalized)) {
      throw new ValidationError(`Event name '${eventName}' is reserved for internal protocol use`);
    }
  }

  /**
   * Checks if a socket is authorized to access a given room.
   */
  public canAccessRoom(socket: Socket, targetRoomId: string): boolean {
    const socketAppId = socket.data.applicationId as string | undefined;

    if (!socketAppId || typeof targetRoomId !== 'string') {
      return false;
    }

    const trimmedTarget = targetRoomId.trim();
    if (!trimmedTarget) {
      return false;
    }

    const appPrefix = `${socketAppId}:`;
    const isSelfScoped = trimmedTarget.startsWith(appPrefix);
    const unscopedTarget = isSelfScoped ? trimmedTarget.slice(appPrefix.length) : trimmedTarget;

    if (!unscopedTarget) {
      return false;
    }

    // Check grants if present
    const grants = socket.data.grants as ClientTokenGrants | undefined;
    if (grants && Array.isArray(grants.allowedRooms)) {
      if (grants.allowedRooms.length === 0) {
        return false;
      }

      const isAllowed = grants.allowedRooms.some(
        (room) => room === trimmedTarget || room === unscopedTarget || room === '*'
      );
      if (!isAllowed) {
        return false;
      }
    }

    // Block explicit cross-tenant/reserved namespace prefixes (e.g. "app:other", "user:other:u1")
    const firstColonIdx = trimmedTarget.indexOf(':');
    if (firstColonIdx !== -1 && !isSelfScoped) {
      const prefix = trimmedTarget.slice(0, firstColonIdx);
      if (prefix === 'app' || prefix === 'user' || prefix === 'socket') {
        return false;
      }
    }

    return true;
  }

  /**
   * Asserts room access, throwing ForbiddenError if unauthorized.
   */
  public assertRoomAccess(socket: Socket, targetRoomId: string): string {
    const trimmedTarget = typeof targetRoomId === 'string' ? targetRoomId.trim() : '';
    const isAuthorized = this.canAccessRoom(socket, trimmedTarget);

    if (!isAuthorized) {
      const grants = socket.data.grants as ClientTokenGrants | undefined;
      const message =
        grants && Array.isArray(grants.allowedRooms)
          ? ERROR_MESSAGES.TOKEN_ROOM_FORBIDDEN
          : ERROR_MESSAGES.FORBIDDEN_RESOURCE;

      throw new ForbiddenError(message, {
        clientApplicationId: socket.data.applicationId,
        targetRoomId,
      });
    }

    const socketAppId = socket.data.applicationId as string;
    if (trimmedTarget.startsWith(`${socketAppId}:`)) {
      return trimmedTarget;
    }
    return applicationService.getScopedRoomKey(socketAppId, trimmedTarget);
  }

  /**
   * Asserts whether a socket has permission to publish / broadcast messages based on token grants.
   */
  public assertCanPublish(socket: Socket): void {
    const grants = socket.data.grants as ClientTokenGrants | undefined;
    if (grants && grants.canPublish === false) {
      throw new ForbiddenError(ERROR_MESSAGES.TOKEN_PUBLISH_FORBIDDEN, {
        clientApplicationId: socket.data.applicationId,
        userId: socket.data.userId,
      });
    }
  }

  /**
   * Asserts whether a socket has permission to subscribe / receive broadcasts based on token grants.
   */
  public assertCanSubscribe(socket: Socket): void {
    const grants = socket.data.grants as ClientTokenGrants | undefined;
    if (grants && grants.canSubscribe === false) {
      throw new ForbiddenError('Forbidden: Token grants do not permit subscribing to rooms or events', {
        clientApplicationId: socket.data.applicationId,
        userId: socket.data.userId,
      });
    }
  }
}

export const authorizationService = new AuthorizationService();
