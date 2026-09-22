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

export class RateLimitError extends Error {
  readonly status = 429;
  constructor() {
    super('Rate limit exceeded');
    this.name = 'RateLimitError';
  }
}
