/** Base class for all yamcp errors. The CLI prints `message` without a stack trace. */
export class YamcpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ConfigError extends YamcpError {}

export class SpecError extends YamcpError {}

/** Human-readable message for an unknown thrown value, unwrapping one `cause` level. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
  }
  return String(err);
}
