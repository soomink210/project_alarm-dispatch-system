import { ValidationPipe } from '@nestjs/common';
import { ApiException } from './api-exception';

export const validationPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: (errors) =>
    new ApiException(
      'VALIDATION_FAILED',
      errors.map((e) => ({
        field: e.property,
        reason: reasonOf(e.constraints),
      })),
    ),
});

function reasonOf(constraints: Record<string, string> = {}) {
  if ('whitelistValidation' in constraints) return '사용할 수 없는 필드입니다.';

  // 데코레이터는 아래부터 실행되므로, 맨 위에 적은 필수·타입 검사를 먼저 안내
  return Object.values(constraints).at(-1);
}
