import { HttpStatus } from '@nestjs/common';

export const ERROR_CODES = {
  VALIDATION_FAILED: {
    status: HttpStatus.BAD_REQUEST,
    message: '요청 값을 확인하세요.',
  },
  ALARM_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: '알림을 찾을 수 없습니다.',
  },
  INTERNAL_SERVER_ERROR: {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: '서버 오류가 발생했습니다.',
  },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
