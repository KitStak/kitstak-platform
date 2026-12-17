// Never publish fetch errors, request paths, credentials or response bodies in CI.
type Side = 'baseline' | 'candidate';
type Phase = 'sign-in' | 'organization' | 'session' | 'probe';

function transport(error: unknown) {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return 'timeout';
    if (error.name === 'AbortError') return 'aborted';
    const cause = error.cause;
    if (cause && typeof cause === 'object' && 'code' in cause) {
      switch (cause.code) {
        case 'ECONNREFUSED':
          return 'refused';
        case 'ECONNRESET':
          return 'reset';
        case 'UND_ERR_SOCKET':
          return 'socket';
        case 'ETIMEDOUT':
        case 'UND_ERR_CONNECT_TIMEOUT':
        case 'UND_ERR_HEADERS_TIMEOUT':
        case 'UND_ERR_BODY_TIMEOUT':
          return 'timeout';
      }
    }
  }
  return 'unknown';
}

class HttpFailure extends Error {
  constructor(
    message: string,
    readonly diagnostic: string,
  ) {
    super(message);
  }
}

export function httpDiagnostic(error: unknown) {
  return error instanceof HttpFailure ? error.diagnostic : '';
}

export function httpStep(side: Side, phase: Phase) {
  const context = `phase=${phase} side=${side}`;
  return {
    async request(url: string, options: RequestInit) {
      try {
        return await fetch(url, options);
      } catch (error) {
        throw new HttpFailure('HTTP request failed', `${context} transport=${transport(error)}`);
      }
    },
    invalid(message: string, status: number) {
      const valid = Number.isInteger(status) && status >= 100 && status <= 599;
      return new HttpFailure(message, valid ? `${context} status=${status}` : context);
    },
  };
}
