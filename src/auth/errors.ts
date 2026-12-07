/** Deliberately generic — never reveals which verification step failed (see
 * docs/external-design/external-design.md §1.1: "失敗理由の詳細...は応答に含めず一律のメッセージとする"). */
export const AUTH_FAILURE_MESSAGE = 'Authentication failed';

export class AuthenticationError extends Error {
  readonly status = 401;
  constructor() {
    super(AUTH_FAILURE_MESSAGE);
    this.name = 'AuthenticationError';
  }
}

/** The replay cache is full: the request is refused rather than letting a pair be forgotten early. */
export class ReplayCacheFullError extends Error {
  readonly status = 503;
  constructor() {
    super('Server busy; retry later');
    this.name = 'ReplayCacheFullError';
  }
}

/** This source already holds its share of the replay cache (429; the middleware logs a summary). */
export class ReplayShareExceededError extends Error {
  readonly status = 429;
  constructor() {
    super('Rate limit exceeded');
    this.name = 'ReplayShareExceededError';
  }
}

export class RateLimitError extends Error {
  readonly status = 429;
  constructor() {
    super('Rate limit exceeded');
    this.name = 'RateLimitError';
  }
}
