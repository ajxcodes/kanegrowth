/** Typed failures for the dedicated external FX HTTP client and provider parsers. */

export type FxHttpErrorCode = 'protocol' | 'timeout' | 'network' | 'http' | 'size' | 'invalid-json'

export interface FxHttpErrorOptions {
  status?: number
  retryAfterMs?: number
  code: FxHttpErrorCode
  cause?: unknown
}

export class FxHttpError extends Error {
  readonly code: FxHttpErrorCode
  readonly status?: number
  readonly retryAfterMs?: number
  readonly cause?: unknown

  constructor(message: string, options: FxHttpErrorOptions) {
    super(message)
    this.name = 'FxHttpError'
    this.code = options.code
    this.status = options.status
    this.retryAfterMs = options.retryAfterMs
    this.cause = options.cause
  }
}

export class FxParseError extends Error {
  constructor(message = 'FX provider returned a malformed payload') {
    super(message)
    this.name = 'FxParseError'
  }
}
