import { createHash, timingSafeEqual } from "node:crypto";
import type { HttpAuthConfig } from "../config/schema.js";
import { resolveEnv } from "../config/schema.js";
import { ConfigError } from "../errors.js";

export interface HttpCaller {
  /** Stable, non-secret identifier used in audit logs (the env var name). */
  id: string;
  scopes: string[];
}

interface ResolvedToken extends HttpCaller {
  digest: Buffer;
}

/**
 * Resolves configured bearer tokens from the environment at startup so a
 * missing secret fails fast, and warns about scopes that grant nothing.
 */
export class HttpAuthenticator {
  private readonly tokens: ResolvedToken[];

  constructor(private readonly config: HttpAuthConfig) {
    this.tokens = config.tokens.map((t) => ({
      id: t.tokenEnv,
      scopes: t.scopes,
      digest: sha256(resolveEnv(t.tokenEnv)),
    }));

    // Object.hasOwn, not `in`: a scope named "constructor"/"toString" must not
    // satisfy the check via Object.prototype.
    const unmappedScopes = config.tokens
      .flatMap((t) => t.scopes)
      .filter((scope) => !Object.hasOwn(config.scopeMap, scope));
    if (unmappedScopes.length > 0) {
      throw new ConfigError(
        `auth.http references scopes with no scopeMap entry: ${[...new Set(unmappedScopes)].join(", ")}`,
      );
    }
  }

  get scopeMap(): Record<string, string[]> {
    return this.config.scopeMap;
  }

  /**
   * Authenticates an `Authorization` header value. Comparison is constant-time
   * over SHA-256 digests, so neither token length nor content leaks via timing.
   */
  authenticate(authorizationHeader: string | undefined): HttpCaller | undefined {
    const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader ?? "");
    if (!match) return undefined;
    const presented = sha256(match[1]);
    for (const token of this.tokens) {
      if (timingSafeEqual(presented, token.digest)) {
        return { id: token.id, scopes: token.scopes };
      }
    }
    return undefined;
  }
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
