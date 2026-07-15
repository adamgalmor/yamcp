/** Base class for all yamcp errors. The CLI prints `message` without a stack trace. */
export class YamcpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ConfigError extends YamcpError {}

export class SpecError extends YamcpError {}
