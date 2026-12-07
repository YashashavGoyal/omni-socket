import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import Fastify, { FastifyInstance } from 'fastify';
import { config } from '../src/config/env';
import {
  fastifyErrorHandler,
  ERROR_CODES,
  TooManyRequestsError,
} from '../src/shared/errors';
import { registerHttpSecurityAndCors, securitySanitizer, rateLimiterService } from '../src/middleware';
import { registerTenantRoutes } from '../src/api/apps';
import { registerAdminRoutes } from '../src/api/admin';
import { registerAuthRoutes } from '../src/api/auth';
import { authorizationService } from '../src/services/auth/authorization.service';
import { applicationService } from '../src/services/application/application.service';
import { applicationRepository } from '../src/services/application/application.repository';
import { featureGuardService } from '../src/services/feature-guard/feature-guard.service';
import { connectionRegistry } from '../src/socket/connection/connection-registry';
import { presenceService } from '../src/socket/handlers/presence/presence.service';
import { eventService } from '../src/socket/handlers/event/event.service';
import { roomService } from '../src/socket/handlers/room/room.service';
import { redisService } from '../src/services/redis/redis.service';

describe('QA Audit Regression Suite', () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    server = Fastify({ logger: false });
    server.setErrorHandler(fastifyErrorHandler);
    registerHttpSecurityAndCors(server);
    registerTenantRoutes(server);
    registerAdminRoutes(server);
    registerAuthRoutes(server);
    await server.ready();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  describe('HTTP Security Headers, CORS & Pagination', () => {
    it('sets security headers and handles OPTIONS CORS preflight', async () => {
      const optRes = await server.inject({
        method: 'OPTIONS',
        url: '/api/v1/apps',
        headers: { origin: 'https://example.com' },
      });

      expect(optRes.statusCode).toBe(204);
      expect(optRes.headers['access-control-allow-origin']).toBe('*');
      expect(optRes.headers['x-content-type-options']).toBe('nosniff');
      expect(optRes.headers['x-frame-options']).toBe('DENY');
      expect(optRes.headers['content-security-policy']).toContain('https://fonts.googleapis.com');
    });

    it('paginates /api/v1/apps and /api/v1/admin/stats consistently', async () => {
      const appsRes = await server.inject({
        method: 'GET',
        url: '/api/v1/apps?page=1&limit=1',
        headers: { 'x-admin-key': config.ADMIN_API_KEY },
      });
      expect(appsRes.statusCode).toBe(200);
      const appsBody = JSON.parse(appsRes.body);
      expect(appsBody.data).toHaveLength(1);
      expect(appsBody.pagination.limit).toBe(1);
      expect(appsBody.pagination.total).toBeGreaterThanOrEqual(2);

      const statsRes = await server.inject({
        method: 'GET',
        url: '/api/v1/admin/stats?page=1&limit=1',
        headers: { 'x-admin-key': config.ADMIN_API_KEY },
      });
      expect(statsRes.statusCode).toBe(200);
      const statsBody = JSON.parse(statsRes.body);
      expect(statsBody.applications).toHaveLength(1);
      expect(statsBody.pagination.limit).toBe(1);
      expect(statsBody.summary.totalApplications).toBe(statsBody.pagination.total);
    });

    it('rejects blank names, reserved slugs, empty PATCH, whitespace userId, and oversized metadata with unified validation shape', async () => {
      const blankRes = await server.inject({
        method: 'POST',
        url: '/api/v1/apps',
        headers: { 'x-admin-key': config.ADMIN_API_KEY },
        payload: { name: '   ' },
      });
      expect(blankRes.statusCode).toBe(400);
      const blankBody = JSON.parse(blankRes.body);
      expect(blankBody.code).toBe(ERROR_CODES.VALIDATION_ERROR);
      expect(Array.isArray(blankBody.details?.errors)).toBe(true);

      const reservedRes = await server.inject({
        method: 'POST',
        url: '/api/v1/apps',
        headers: { 'x-admin-key': config.ADMIN_API_KEY },
        payload: { name: 'Reserved', applicationId: 'app' },
      });
      expect(reservedRes.statusCode).toBe(400);

      const created = await applicationService.registerApp({ name: 'Regression Temp App' });
      try {
        const emptyPatch = await server.inject({
          method: 'PATCH',
          url: `/api/v1/apps/${created.record.id}`,
          headers: { 'x-admin-key': config.ADMIN_API_KEY },
          payload: {},
        });
        expect(emptyPatch.statusCode).toBe(400);
        expect(Array.isArray(JSON.parse(emptyPatch.body).details?.errors)).toBe(true);

        const wsTok = await server.inject({
          method: 'POST',
          url: '/api/v1/auth/tokens',
          headers: {
            'x-application-id': created.record.applicationId,
            'x-api-key': created.apiKey,
          },
          payload: { userId: '   ' },
        });
        expect(wsTok.statusCode).toBe(400);
        expect(Array.isArray(JSON.parse(wsTok.body).details?.errors)).toBe(true);

        const hugeMeta = await server.inject({
          method: 'POST',
          url: '/api/v1/auth/tokens',
          headers: {
            'x-application-id': created.record.applicationId,
            'x-api-key': created.apiKey,
          },
          payload: { userId: 'u1', metadata: { blob: 'x'.repeat(9000) } },
        });
        expect(hugeMeta.statusCode).toBe(400);
      } finally {
        await applicationService.deleteApp(created.record.id);
      }
    });
  });

  describe('Tenant Isolation, Authorization & FeatureGuard Caching', () => {
    it('supports colon room IDs, denies allowedRooms: [], and blocks cross-tenant socket/array injection', () => {
      const colonSocket = { data: { applicationId: 'app1', grants: { allowedRooms: ['room:101'] } } } as any;
      expect(authorizationService.canAccessRoom(colonSocket, 'room:101')).toBe(true);
      expect(authorizationService.assertRoomAccess(colonSocket, 'app1:room:101')).toBe('app1:room:101');

      const emptyRoomsSocket = { data: { applicationId: 'app1', grants: { allowedRooms: [] } } } as any;
      expect(authorizationService.canAccessRoom(emptyRoomsSocket, 'secret')).toBe(false);

      const attacker = {
        id: 'sock_a',
        data: { applicationId: 'ourtime', userId: 'u1', grants: { canPublish: true } },
        nsp: { to: () => ({ emit: () => {} }) },
        to: () => ({ emit: () => {} }),
      } as any;

      expect(() =>
        eventService.emitEvent(attacker, {
          targetType: 'socket',
          targetId: ['app:demo-chat'] as any,
          eventName: 'hijack',
          payload: {},
        })
      ).toThrow(/non-empty strings/);

      expect(() =>
        eventService.emitEvent(attacker, {
          targetType: 'socket',
          targetId: 'app:demo-chat',
          eventName: 'hijack',
          payload: {},
        })
      ).toThrow(/permission/);

      expect(() =>
        roomService.broadcastToRoom(attacker, {
          roomId: 'lobby',
          event: 'server:shutdown',
          data: {},
        })
      ).toThrow(/reserved/);
    });

    it('isolates same userId across tenants and evicts offline presence on disconnect', () => {
      connectionRegistry.register({ socketId: 'reg_a1', applicationId: 'appA', userId: 'alice', connectedAt: new Date() });
      connectionRegistry.register({ socketId: 'reg_b1', applicationId: 'appB', userId: 'alice', connectedAt: new Date() });
      presenceService.onUserConnect('appA', 'alice');
      presenceService.onUserConnect('appB', 'alice');

      connectionRegistry.unregister('reg_a1');
      const discA = presenceService.onUserDisconnect('appA', 'alice');
      expect(discA.isFullyOffline).toBe(true);
      expect(discA.record.status).toBe('offline');
      expect(presenceService.getPresence('appA', 'alice')).toBeNull();
      expect(presenceService.getPresence('appB', 'alice')?.status).toBe('online');

      connectionRegistry.unregister('reg_b1');
      presenceService.onUserDisconnect('appB', 'alice');
    });

    it('caches FeatureGuard app lookups and returns 403 on missing/disabled apps', async () => {
      const spy = vi.spyOn(applicationRepository, 'findByApplicationId');
      applicationService.invalidateSlugCache();

      for (let i = 0; i < 5; i++) {
        await featureGuardService.assertFeature({ data: { applicationId: 'ourtime' } } as any, 'rooms');
      }
      expect(spy).toHaveBeenCalledTimes(1);

      await expect(
        featureGuardService.assertFeature({ data: { applicationId: 'nonexistent-app' } } as any, 'rooms')
      ).rejects.toMatchObject({ statusCode: 403, code: ERROR_CODES.FORBIDDEN });
    });
  });

  describe('Sanitizer & Distributed Redis Rate Limiter', () => {
    it('preserves Buffer, Date, and math comparisons while stripping iterative and unclosed XSS', () => {
      const buf = Buffer.from('hello');
      expect(Buffer.isBuffer(securitySanitizer.sanitize(buf))).toBe(true);
      expect(securitySanitizer.sanitize(new Date()) instanceof Date).toBe(true);
      expect(securitySanitizer.sanitize('x < 10 and y > 5')).toBe('x < 10 and y > 5');
      expect(securitySanitizer.sanitize('javajavascript:script:alert(1)')).toBe('alert(1)');
      expect(securitySanitizer.sanitize('<img src=x onerror=alert(1)')).toBe('');
    });

    it('uses Redis atomic evaluation when Redis is enabled and enforces TooManyRequestsError', async () => {
      const evalMock = vi.fn().mockResolvedValueOnce([1, 10000]).mockResolvedValueOnce([31, 9500]);
      vi.spyOn(redisService, 'isRedisEnabled').mockReturnValue(true);
      vi.spyOn(redisService, 'getDataClient').mockReturnValue({ eval: evalMock } as any);

      await rateLimiterService.checkRateLimitAsync('socket:redis_test', 30, 10000);
      await expect(
        rateLimiterService.checkRateLimitAsync('socket:redis_test', 30, 10000)
      ).rejects.toThrow(TooManyRequestsError);
      expect(evalMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('Admin UI Pagination Controls', () => {
    it('serves pagination controls and navigates pages against /api/v1/admin/stats', async () => {
      const htmlPath = path.join(process.cwd(), 'public', 'admin', 'index.html');
      const html = fs.readFileSync(htmlPath, 'utf-8');
      expect(html).toContain('prevPageBtn');
      expect(html).toContain('nextPageBtn');
      expect(html).toContain('pageSizeSelect');
      expect(html).toContain('paginationInfo');

      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).toBeTruthy();
      const scriptSource = scriptMatch![1];

      // Register enough apps so pageSize=25 spans 2 pages (26+ apps total)
      const createdIds: string[] = [];
      for (let i = 0; i < 25; i++) {
        const res = await applicationService.registerApp({ name: `UI Page App ${i}` });
        createdIds.push(res.record.id);
      }

      try {
        const elements = new Map<string, any>();
        const makeEl = (id: string) => {
          const listeners: Record<string, Function[]> = {};
          const el: any = {
            id,
            value: id === 'pageSizeSelect' ? '25' : '',
            textContent: '',
            innerHTML: '',
            disabled: false,
            checked: true,
            style: {},
            previousElementSibling: { style: {} },
            classList: { add: () => {}, remove: () => {} },
            addEventListener: (ev: string, fn: Function) => {
              listeners[ev] = listeners[ev] || [];
              listeners[ev].push(fn);
            },
            trigger: (ev: string, eventObj: any = {}) => {
              (listeners[ev] || []).forEach((fn) => fn(eventObj));
            },
          };
          elements.set(id, el);
          return el;
        };

        const ids = [
          'authBtn', 'refreshBtn', 'logoutBtn', 'openCreateBtn', 'cancelCreateBtn',
          'submitCreateBtn', 'cancelEditBtn', 'submitEditBtn', 'closeKeyBtn',
          'prevPageBtn', 'nextPageBtn', 'pageSizeSelect', 'paginationInfo',
          'masterKeyInput', 'tenantTableBody', 'authOverlay', 'authError',
          'metricActiveSockets', 'metricTotalRooms', 'metricTotalApps', 'metricUptime',
          'adminVersionBadge', 'headerStatus', 'subsystemsContainer', 'memoryContainer',
        ];
        ids.forEach(makeEl);

        const docListeners: Record<string, Function[]> = {};
        const fetchUrls: string[] = [];

        const sandbox: any = {
          console,
          sessionStorage: {
            getItem: (k: string) => (k === 'omni_admin_key' ? config.ADMIN_API_KEY : null),
            setItem: () => {},
            removeItem: () => {},
          },
          document: {
            getElementById: (id: string) => elements.get(id) || makeEl(id),
            querySelectorAll: () => [],
            addEventListener: (ev: string, fn: Function) => {
              docListeners[ev] = docListeners[ev] || [];
              docListeners[ev].push(fn);
            },
          },
          fetch: async (url: string, init?: any) => {
            fetchUrls.push(url);
            const res = await server.inject({
              method: (init?.method || 'GET') as any,
              url,
              headers: init?.headers,
            });
            return {
              ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode,
              text: async () => res.body,
              json: async () => JSON.parse(res.body),
            };
          },
          alert: () => {},
          confirm: () => true,
        };

        vm.runInNewContext(scriptSource, sandbox);
        (docListeners['DOMContentLoaded'] || []).forEach((fn) => fn());
        await new Promise((r) => setTimeout(r, 30));

        // Initial load fetches page=1&limit=50 (1 page for 27 total apps)
        expect(fetchUrls[0]).toBe('/api/v1/admin/stats?page=1&limit=50');

        // Switch pageSize to 25 -> fetches page=1&limit=25 across 2 pages
        elements.get('pageSizeSelect').value = '25';
        elements.get('pageSizeSelect').trigger('change', { target: elements.get('pageSizeSelect') });
        await new Promise((r) => setTimeout(r, 30));

        expect(fetchUrls[1]).toBe('/api/v1/admin/stats?page=1&limit=25');
        expect(elements.get('paginationInfo').textContent).toMatch(/^Page 1 of 2 \(\d+ total\)$/);
        expect(elements.get('prevPageBtn').disabled).toBe(true);
        expect(elements.get('nextPageBtn').disabled).toBe(false);

        // Click Next -> fetches page=2&limit=25
        elements.get('nextPageBtn').trigger('click');
        await new Promise((r) => setTimeout(r, 30));

        expect(fetchUrls[2]).toBe('/api/v1/admin/stats?page=2&limit=25');
        expect(elements.get('paginationInfo').textContent).toMatch(/^Page 2 of 2 \(\d+ total\)$/);
        expect(elements.get('prevPageBtn').disabled).toBe(false);
        expect(elements.get('nextPageBtn').disabled).toBe(true);

        // Click Prev -> fetches page=1&limit=25
        elements.get('prevPageBtn').trigger('click');
        await new Promise((r) => setTimeout(r, 30));

        expect(fetchUrls[3]).toBe('/api/v1/admin/stats?page=1&limit=25');
        expect(elements.get('prevPageBtn').disabled).toBe(true);
        expect(elements.get('nextPageBtn').disabled).toBe(false);
      } finally {
        for (const id of createdIds) {
          await applicationService.deleteApp(id);
        }
      }
    });
  });
});
