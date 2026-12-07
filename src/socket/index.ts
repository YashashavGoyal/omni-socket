import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { FastifyInstance } from 'fastify';
import { config } from '../config/env';
import { authenticateHandshake } from './middleware/auth.middleware';
import { registerRoomHandlers } from './handlers/room/room.handler';
import { registerEventHandlers } from './handlers/event/event.handler';
import { registerPresenceHandlers } from './handlers/presence/presence.handler';
import { presenceService } from './handlers/presence/presence.service';
import { connectionRegistry } from './connection/connection-registry';
import { redisService } from '../services/redis/redis.service';

import { parseCorsOrigins, rateLimiterService } from '../middleware';

export let io: SocketIOServer;

/**
 * Disconnects all active sockets belonging to a tenant application (e.g. on key rotation, disable, or deletion).
 */
export function disconnectAppSockets(applicationId: string, reason = 'Application credentials invalidated'): void {
  if (!io) return;
  const socketIds = connectionRegistry.getSocketsByApp(applicationId);
  for (const socketId of socketIds) {
    const targetSocket = io.sockets.sockets.get(socketId);
    if (targetSocket) {
      targetSocket.emit('server:shutdown', {
        status: 'revoked',
        message: reason,
        timestamp: new Date().toISOString(),
      });
      targetSocket.disconnect(true);
    } else {
      connectionRegistry.unregister(socketId);
    }
  }
}

export function setupSocketIO(fastifyServer: FastifyInstance): SocketIOServer {
  io = new SocketIOServer(fastifyServer.server, {
    cors: {
      origin: parseCorsOrigins(config.CORS_ORIGIN),
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 1e6, // Safety Limit: 1MB Max WebSocket Payload Size
  });

  if (redisService.isRedisEnabled()) {
    io.adapter(createAdapter(redisService.getPubClient(), redisService.getSubClient()));
    fastifyServer.log.info('[Socket.IO] Redis Pub/Sub adapter initialized for cross-node broadcasting');
  }

  // Intercept connection handshakes with generic authentication
  io.use(authenticateHandshake);

  io.on('connection', (socket) => {
    const appId = socket.data.applicationId as string | undefined;
    const userId = socket.data.userId as string | undefined;
    const presenceEnabled = socket.data.features?.presence !== false;

    fastifyServer.log.info(
      `[Socket.IO] Authenticated client connected: ${socket.id} | App: ${appId} | User: ${userId || 'anonymous'}`
    );

    // Register module event handlers
    registerRoomHandlers(socket);
    registerEventHandlers(socket);
    registerPresenceHandlers(socket);

    socket.on('disconnect', (reason) => {
      connectionRegistry.unregister(socket.id);
      rateLimiterService.clearSocket(socket.id);

      if (appId && userId && presenceEnabled) {
        presenceService.onUserDisconnect(appId, userId);
      }

      fastifyServer.log.info(
        `[Socket.IO] Client disconnected: ${socket.id} (Reason: ${reason}) | Remaining connections: ${connectionRegistry.getActiveConnectionCount()}`
      );
    });
  });

  return io;
}
