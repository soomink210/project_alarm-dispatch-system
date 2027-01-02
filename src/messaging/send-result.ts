export type SendResult =
  | { type: 'SENT'; messageId: string }
  | { type: 'REJECTED'; errorCode: string }
  | { type: 'SERVER_ERROR'; errorCode: string }
  | { type: 'RATE_LIMITED'; retryAfterSeconds: number }
  | { type: 'NOT_CONNECTED'; errorCode: string }
  | { type: 'UNKNOWN'; errorCode: string };

// 연결되기 전에 실패한 에러, 요청이 전달되지 않은 것이 확실함
const NOT_CONNECTED_CODES = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
];

export async function resultOfResponse(
  response: Response,
): Promise<SendResult> {
  const { status, headers } = response;
  const body: unknown = await response.json().catch(() => null);
  const errorCode = textOf(body, 'code') ?? `HTTP_${status}`;

  if (status === 202) {
    const messageId = textOf(body, 'messageId');
    if (messageId) return { type: 'SENT', messageId };
  }
  if (status === 429) {
    const retryAfterSeconds = Number(headers.get('retry-after')) || 1;
    return { type: 'RATE_LIMITED', retryAfterSeconds };
  }
  if (status === 500 || status === 503) {
    return { type: 'SERVER_ERROR', errorCode };
  }
  if (status >= 400 && status < 500) return { type: 'REJECTED', errorCode };

  return { type: 'UNKNOWN', errorCode };
}

export function resultOfError(error: unknown): SendResult {
  const errorCode =
    textOf(error, 'code') ??
    textOf((error as Error).cause, 'code') ??
    (error as Error).name;

  return NOT_CONNECTED_CODES.includes(errorCode)
    ? { type: 'NOT_CONNECTED', errorCode }
    : { type: 'UNKNOWN', errorCode };
}

function textOf(value: unknown, key: string): string | undefined {
  const text = (value as Record<string, unknown> | null | undefined)?.[key];
  return typeof text === 'string' && text !== '' ? text : undefined;
}
