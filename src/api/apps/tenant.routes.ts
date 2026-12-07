import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { applicationService } from '../../services/application/application.service';
import { adminAuthMiddleware } from '../../middleware';
import { formatZodIssues, ValidationError } from '../../shared/errors';
import { disconnectAppSockets } from '../../socket';

const createAppSchema = z.object({
  name: z.string().trim().min(2).max(100),
  applicationId: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, {
      message: 'applicationId slug must contain only lowercase alphanumeric characters and hyphens',
    })
    .optional(),
  enabled: z.boolean().optional(),
  features: z
    .object({
      presence: z.boolean().optional(),
      rooms: z.boolean().optional(),
      events: z.boolean().optional(),
    })
    .optional(),
});

const updateAppSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    applicationId: z
      .string()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9-]+$/, {
        message: 'applicationId slug must contain only lowercase alphanumeric characters and hyphens',
      })
      .optional(),
    enabled: z.boolean().optional(),
    features: z
      .object({
        presence: z.boolean().optional(),
        rooms: z.boolean().optional(),
        events: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one updatable field must be provided',
  });

export function registerTenantRoutes(server: FastifyInstance): void {
  // Guard all /api/v1/apps routes with admin auth middleware
  server.register(async function (tenantRoutes) {
    tenantRoutes.addHook('preHandler', adminAuthMiddleware);

    // 1. List registered apps (paginated via ?page=1&limit=50)
    tenantRoutes.get('/api/v1/apps', async (request: FastifyRequest, reply: FastifyReply) => {
      const query = (request.query || {}) as { page?: string; limit?: string };
      const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit || '50', 10) || 50));
      const result = await applicationService.listAppsPaginated(page, limit);

      return reply.send({
        status: 'success',
        count: result.total,
        data: result.items,
        pagination: {
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: result.totalPages,
        },
      });
    });

    // 2. Get single app by primary UUID id
    tenantRoutes.get('/api/v1/apps/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const app = await applicationService.getApp(id);

      return reply.send({
        status: 'success',
        data: app,
      });
    });

    // 3. Register a new tenant application
    tenantRoutes.post('/api/v1/apps', async (request: FastifyRequest, reply: FastifyReply) => {
      const parseResult = createAppSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new ValidationError('Invalid application registration payload', formatZodIssues(parseResult.error.issues));
      }

      const result = await applicationService.registerApp(parseResult.data);

      return reply.status(201).send({
        status: 'success',
        message: 'Application registered successfully. Store the API key safely as it will not be shown again.',
        data: {
          ...result.record,
          apiKey: result.apiKey,
        },
      });
    });

    // 4. Update tenant application, name, slug (applicationId), or feature flags
    tenantRoutes.patch('/api/v1/apps/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const parseResult = updateAppSchema.safeParse(request.body);
      if (!parseResult.success) {
        throw new ValidationError('Invalid application update payload', formatZodIssues(parseResult.error.issues));
      }

      const previousApp = await applicationService.getApp(id);
      const updated = await applicationService.updateApp(id, parseResult.data);

      if (updated.enabled === false || updated.applicationId !== previousApp.applicationId) {
        disconnectAppSockets(previousApp.applicationId, 'Application configuration updated or disabled');
      }

      return reply.send({
        status: 'success',
        message: 'Application updated successfully',
        data: updated,
      });
    });

    // 5. Rotate tenant API key
    tenantRoutes.post('/api/v1/apps/:id/rotate-key', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const result = await applicationService.rotateApiKey(id);
      disconnectAppSockets(result.applicationId, 'Application API key was rotated');

      return reply.send({
        status: 'success',
        message: 'API key rotated successfully. Store the new API key safely.',
        data: result,
      });
    });

    // 6. Delete tenant application by primary UUID id
    tenantRoutes.delete('/api/v1/apps/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const app = await applicationService.getApp(id);
      await applicationService.deleteApp(id);
      disconnectAppSockets(app.applicationId, 'Application has been deleted');

      return reply.send({
        status: 'success',
        message: `Application with ID '${id}' deleted successfully`,
      });
    });
  });
}
