import { HttpException } from '@nestjs/common';
import { ERROR_CODES, type ErrorCode } from './error-codes';

export class ApiException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    readonly details: unknown = null,
  ) {
    const { status, message } = ERROR_CODES[code];
    super(message, status);
  }
}
