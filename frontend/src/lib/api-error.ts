export class ApiRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
  }
}

/** `fetch` got no answer at all. Its own text ("Failed to fetch") is the browser's, so this one carries ours. */
export class NoAnswerError extends TypeError {
  constructor(message: string, cause: unknown) {
    super(message, { cause })
    this.name = 'NoAnswerError'
  }
}

/**
 * The request got no answer from the server behind it: a network error (fetch's TypeError)
 * or a gateway's 502, 503 or 504. Distinct from a refusal such as a 401 for a wrong password.
 */
export function isUnreachableError(e: unknown): boolean {
  if (e instanceof ApiRequestError) return e.status === 502 || e.status === 503 || e.status === 504
  return e instanceof TypeError
}
