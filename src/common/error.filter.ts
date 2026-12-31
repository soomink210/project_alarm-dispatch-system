import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiException } from './api-exception';
import { ERROR_CODES } from './error-codes';

@Catch()
export class ErrorFilter implements ExceptionFilter<Error> {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(exception: Error, host: ArgumentsHost) {
    const status = statusOf(exception);
    const error = errorOf(exception, status);
    if (status >= 500) this.logger.error(exception);

    host
      .switchToHttp()
      .getResponse<Response>()
      .status(status)
      .json({ success: false, error });
  }
}

function statusOf(exception: Error): number {
  if (exception instanceof HttpException) return exception.getStatus();

  // 요청 크기 초과처럼 Express가 만든 에러는 HttpException이 아니라 status 값만 있음
  if ('status' in exception && typeof exception.status === 'number') {
    return exception.status;
  }
  return HttpStatus.INTERNAL_SERVER_ERROR;
}

function errorOf(exception: Error, status: number) {
  if (exception instanceof ApiException) {
    const { code, message, details } = exception;
    return { code, message, details };
  }
  if (status >= 500) {
    return {
      code: 'INTERNAL_SERVER_ERROR',
      message: ERROR_CODES.INTERNAL_SERVER_ERROR.message,
      details: null,
    };
  }
  return {
    code: HttpStatus[status],
    message: exception.message,
    details: null,
  };
}
