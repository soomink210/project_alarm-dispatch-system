import { HttpStatus } from '@nestjs/common';

export const ERROR_CODES = {
  VALIDATION_FAILED: {
    status: HttpStatus.BAD_REQUEST,
    message: '요청 값을 확인하세요.',
  },
  IDEMPOTENCY_KEY_REUSED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: '이미 다른 내용의 요청에 사용한 멱등키입니다.',
  },
  ALARM_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: '알림을 찾을 수 없습니다.',
  },
  ALARM_NOT_STARTABLE: {
    status: HttpStatus.CONFLICT,
    message: '발송 전인 알림만 시작할 수 있습니다.',
  },
  ALARM_NOT_CANCELABLE: {
    status: HttpStatus.CONFLICT,
    message: '이미 완료되었거나 취소된 알림은 취소할 수 없습니다.',
  },
  INTERNAL_SERVER_ERROR: {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: '서버 오류가 발생했습니다.',
  },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
