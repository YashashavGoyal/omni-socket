import { Socket } from 'socket.io';
import { presenceService } from './presence.service';
import { featureGuardService } from '../../../services/feature-guard/feature-guard.service';
import { rateLimiterService, securitySanitizer } from '../../../middleware';
import { formatErrorResponse } from '../../../shared/errors';
import { AckResponseFormatter, AckCallback } from '../../../shared/responses/ack-response.formatter';
import { PresenceUpdatePayload } from './IPresence';

export function registerPresenceHandlers(socket: Socket): void {
  const appId = socket.data.applicationId as string | undefined;
  const userId = socket.data.userId as string | undefined;
  const presenceEnabled = socket.data.features?.presence !== false;

  if (appId && userId && presenceEnabled) {
    presenceService.onUserConnect(appId, userId);
  }

  // Handle manual status update (e.g. user toggles to 'busy' or 'away')
  socket.on('presence:update', async (rawPayload: PresenceUpdatePayload, ack?: AckCallback) => {
    try {
      await rateLimiterService.assertDualTierRateLimitAsync(socket);
      await featureGuardService.assertFeature(socket, 'presence');

      const payload = securitySanitizer.sanitize(rawPayload);
      const updatedPresence = presenceService.updateStatus(socket, payload);

      const responseData = {
        event: 'presence:updated',
        presence: updatedPresence,
      };

      AckResponseFormatter.sendAck(ack, AckResponseFormatter.success(responseData));
    } catch (error) {
      const errorResponse = formatErrorResponse(error);
      socket.emit('presence:error', errorResponse);
      AckResponseFormatter.sendAck(
        ack,
        AckResponseFormatter.error(errorResponse.code, errorResponse.message)
      );
    }
  });

  // Handle heartbeat ping (supports both emit('presence:ping', cb) and emit('presence:ping', {}, cb))
  socket.on('presence:ping', async (...args: unknown[]) => {
    const maybeAck = args[args.length - 1];
    const ack = typeof maybeAck === 'function' ? (maybeAck as AckCallback) : undefined;
    try {
      await rateLimiterService.assertDualTierRateLimitAsync(socket);
      await featureGuardService.assertFeature(socket, 'presence');

      const updatedPresence = presenceService.recordHeartbeat(socket);

      const responseData = {
        event: 'presence:pong',
        lastSeenAt: updatedPresence?.lastSeenAt.toISOString(),
      };

      AckResponseFormatter.sendAck(ack, AckResponseFormatter.success(responseData));
    } catch (error) {
      const errorResponse = formatErrorResponse(error);
      socket.emit('presence:error', errorResponse);
      AckResponseFormatter.sendAck(
        ack,
        AckResponseFormatter.error(errorResponse.code, errorResponse.message)
      );
    }
  });
}
