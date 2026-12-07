import { Socket } from 'socket.io';
import { authorizationService } from '../../../services/auth/authorization.service';
import { connectionRegistry } from '../../connection/connection-registry';
import { ForbiddenError, ValidationError, ERROR_MESSAGES } from '../../../shared/errors';
import { ClientTokenGrants } from '../../../services/auth/IAuth';
import { EmitEventPayload, RoutedEventMessage } from './IEvent';

export class EventService {
  /**
   * Ensures room-restricted tokens cannot bypass allowedRooms via user or application broadcasts.
   */
  private assertUnrestrictedTargetAccess(socket: Socket, targetType: string): void {
    const grants = socket.data.grants as ClientTokenGrants | undefined;
    if (grants && Array.isArray(grants.allowedRooms) && !grants.allowedRooms.includes('*')) {
      throw new ForbiddenError(
        `Forbidden: Token grants with restricted allowedRooms do not permit '${targetType}' broadcasts`
      );
    }
  }

  /**
   * Routes a generic custom event to room, user, socket, or application target.
   */
  public emitEvent(socket: Socket, payload: EmitEventPayload): void {
    authorizationService.assertCanPublish(socket);

    if (
      !payload ||
      typeof payload.targetType !== 'string' ||
      typeof payload.targetId !== 'string' ||
      typeof payload.eventName !== 'string'
    ) {
      throw new ValidationError('Invalid emit payload: targetType, targetId, and eventName must be non-empty strings');
    }

    const targetId = payload.targetId.trim();
    const eventName = payload.eventName.trim();
    if (!targetId || !eventName) {
      throw new ValidationError('Invalid emit payload: targetType, targetId, and eventName are required');
    }

    authorizationService.assertAllowedEventName(eventName);

    const senderAppId = socket.data.applicationId as string;
    const senderUserId = socket.data.userId as string | undefined;

    const eventMessage: RoutedEventMessage = {
      event: eventName,
      payload: payload.payload,
      sender: {
        socketId: socket.id,
        applicationId: senderAppId,
        userId: senderUserId,
      },
      timestamp: new Date().toISOString(),
    };

    switch (payload.targetType) {
      case 'room': {
        const scopedRoomKey = authorizationService.assertRoomAccess(socket, targetId);
        if (payload.includeSelf) {
          socket.nsp.to(scopedRoomKey).emit(eventName, eventMessage);
        } else {
          socket.to(scopedRoomKey).emit(eventName, eventMessage);
        }
        break;
      }

      case 'user': {
        this.assertUnrestrictedTargetAccess(socket, 'user');
        // Broadcast to scoped user room across all cluster instances
        const userRoomKey = `user:${senderAppId}:${targetId}`;
        if (payload.includeSelf) {
          socket.nsp.to(userRoomKey).emit(eventName, eventMessage);
        } else {
          socket.to(userRoomKey).emit(eventName, eventMessage);
        }
        break;
      }

      case 'socket': {
        const targetContext = connectionRegistry.getBySocketId(targetId);
        if (!targetContext || targetContext.applicationId !== senderAppId) {
          throw new ForbiddenError(ERROR_MESSAGES.FORBIDDEN_RESOURCE, {
            clientApplicationId: senderAppId,
            targetSocketId: targetId,
          });
        }
        socket.nsp.to(targetId).emit(eventName, eventMessage);
        break;
      }

      case 'application': {
        this.assertUnrestrictedTargetAccess(socket, 'application');
        // Broadcast across the entire tenant application space
        const appRoomKey = `app:${senderAppId}`;
        if (payload.includeSelf) {
          socket.nsp.to(appRoomKey).emit(eventName, eventMessage);
        } else {
          socket.to(appRoomKey).emit(eventName, eventMessage);
        }
        break;
      }

      default:
        throw new ValidationError(`Unsupported targetType: ${payload.targetType}`);
    }
  }
}

export const eventService = new EventService();
