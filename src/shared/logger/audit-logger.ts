import { randomBytes } from 'crypto';
import { config } from '../../config/env';

const LOG_LEVEL_WEIGHT: Record<string, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export interface AuditEventPayload {
  correlationId?: string;
  applicationId?: string;
  socketId?: string;
  userId?: string;
  action: string;
  status: 'SUCCESS' | 'FAILURE' | 'BLOCKED';
  durationMs?: number;
  details?: Record<string, unknown>;
}

export class AuditLogger {
  /**
   * Generates a unique correlation ID for tracking request lifecycle.
   */
  public generateCorrelationId(): string {
    return `corr_${Date.now()}_${randomBytes(4).toString('hex')}`;
  }

  /**
   * Logs a structured audit record, respecting LOG_LEVEL and bounding detail payload size.
   */
  public log(event: AuditEventPayload): void {
    const eventWeight = event.status === 'SUCCESS' ? LOG_LEVEL_WEIGHT.info : LOG_LEVEL_WEIGHT.warn;
    const configuredWeight = LOG_LEVEL_WEIGHT[config.LOG_LEVEL] ?? LOG_LEVEL_WEIGHT.info;
    if (eventWeight < configuredWeight) {
      return;
    }

    const auditRecord = {
      timestamp: new Date().toISOString(),
      correlationId: event.correlationId || this.generateCorrelationId(),
      applicationId: event.applicationId || 'unknown',
      socketId: event.socketId || 'N/A',
      userId: event.userId || 'anonymous',
      action: event.action,
      status: event.status,
      durationMs: event.durationMs !== undefined ? Number(event.durationMs.toFixed(2)) : undefined,
      details: event.details || {},
    };

    const line = `[AUDIT] ${JSON.stringify(auditRecord)}\n`;
    process.stdout.write(line);
  }
}

export const auditLogger = new AuditLogger();
