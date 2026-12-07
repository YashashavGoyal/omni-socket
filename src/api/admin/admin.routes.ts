import fs from 'fs';
import path from 'path';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { adminAuthMiddleware } from '../../middleware';
import { applicationService } from '../../services/application/application.service';
import { healthService } from '../health/health.service';
import { config } from '../../config/env';

const adminHtmlPath = path.join(process.cwd(), 'public', 'admin', 'index.html');
let adminHtmlCache: string | null = null;

function getAdminHtml(): string {
  if (!adminHtmlCache) {
    adminHtmlCache = fs.readFileSync(adminHtmlPath, 'utf-8');
  }
  return adminHtmlCache;
}

export function registerAdminRoutes(server: FastifyInstance): void {
  // 1. Aggregated Admin Stats API (supports ?page=1&limit=50 pagination)
  server.get(
    '/api/v1/admin/stats',
    { preHandler: [adminAuthMiddleware] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const query = (request.query || {}) as { page?: string; limit?: string };
      const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit || '50', 10) || 50));
      const [paginatedApps, readiness] = await Promise.all([
        applicationService.listAppsPaginated(page, limit),
        healthService.getReadiness(),
      ]);
      const metrics = healthService.getMetrics();

      return reply.send({
        status: 'success',
        timestamp: new Date().toISOString(),
        summary: {
          totalApplications: paginatedApps.total,
          activeSockets: metrics.connections.activeSockets,
          totalRooms: metrics.rooms.totalRooms,
          uptimeSeconds: metrics.uptimeSeconds,
        },
        memory: metrics.memory,
        readiness,
        applications: paginatedApps.items,
        pagination: {
          page: paginatedApps.page,
          limit: paginatedApps.limit,
          total: paginatedApps.total,
          totalPages: paginatedApps.totalPages,
        },
      });
    }
  );

  // 2. Serve OmniSocket Master Admin UI at configured obscure path
  if (config.ADMIN_PANEL_PATH) {
    server.get(config.ADMIN_PANEL_PATH, async (request: FastifyRequest, reply: FastifyReply) => {
      const html = getAdminHtml();
      return reply.header('Content-Type', 'text/html; charset=utf-8').send(html);
    });
  }
}
