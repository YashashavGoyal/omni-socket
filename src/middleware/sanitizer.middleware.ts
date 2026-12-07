import { ValidationError } from '../shared/errors';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 10;
const MAX_STRING_LENGTH = 65536; // 64 KB limit per text field

export class SecuritySanitizer {
  /**
   * Recursively sanitizes any client payload (objects, strings, arrays).
   * Prevents prototype pollution, XSS tags, control characters, and stack exhaustion.
   */
  public sanitize<T>(input: T, currentDepth: number = 0): T {
    if (input === null || input === undefined) {
      return input;
    }

    if (currentDepth > MAX_DEPTH) {
      throw new ValidationError(`Payload nesting depth exceeds maximum allowed limit of ${MAX_DEPTH}`);
    }

    // 1. Handle Strings (Strip dangerous scripts & control chars)
    if (typeof input === 'string') {
      return this.sanitizeString(input) as unknown as T;
    }

    // 2. Handle Arrays
    if (Array.isArray(input)) {
      return input.map((item) => this.sanitize(item, currentDepth + 1)) as unknown as T;
    }

    // Preserve binary buffers and built-in value objects without mangling them into plain objects
    if (
      Buffer.isBuffer(input) ||
      ArrayBuffer.isView(input) ||
      input instanceof Date ||
      input instanceof RegExp
    ) {
      return input;
    }

    // 3. Handle Objects (Check prototype pollution & sanitize keys/values)
    if (typeof input === 'object') {
      const sanitizedObj: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(input)) {
        if (DANGEROUS_KEYS.has(key)) {
          throw new ValidationError(`Security violation: Dangerous prototype key '${key}' detected`);
        }

        const cleanKey = this.sanitizeString(key);
        sanitizedObj[cleanKey] = this.sanitize(value, currentDepth + 1);
      }

      return sanitizedObj as T;
    }

    // 4. Return primitives (numbers, booleans) directly
    return input;
  }

  /**
   * Strips HTML tags, script injection tokens, and invisible control characters.
   */
  private sanitizeString(str: string): string {
    if (str.length > MAX_STRING_LENGTH) {
      throw new ValidationError(`String payload length exceeds maximum limit of ${MAX_STRING_LENGTH} characters`);
    }

    let cleaned = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ''); // Strip ASCII control characters
    let prev: string;
    do {
      prev = cleaned;
      cleaned = cleaned
        .replace(/<script\b[\s\S]*?<\/script>/gi, '') // Strip <script> blocks
        .replace(/<\/?[a-zA-Z!/?][^>]*>?/g, '') // Strip HTML tags (including unclosed tags) while preserving math '<'
        .replace(/javascript:/gi, '') // Neutralize javascript: URIs
        .replace(/vbscript:/gi, ''); // Neutralize vbscript: URIs
    } while (cleaned !== prev);

    return cleaned;
  }
}

export const securitySanitizer = new SecuritySanitizer();
