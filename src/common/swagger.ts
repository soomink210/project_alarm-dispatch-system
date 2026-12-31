import {
  applyDecorators,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiResponse,
  DocumentBuilder,
  getSchemaPath,
  SwaggerModule,
} from '@nestjs/swagger';
import { ERROR_CODES, type ErrorCode } from './error-codes';

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder().setTitle('알림 발송 API').build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config), {
    swaggerOptions: { defaultModelExpandDepth: 5 },
  });
}

export function ApiSuccess(status: number, model: Type) {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status,
      description: '성공',
      schema: {
        required: ['success', 'data'],
        properties: {
          success: { type: 'boolean', example: true },
          data: { $ref: getSchemaPath(model) },
        },
      },
    }),
  );
}

export function ApiError(code: ErrorCode, details: unknown = null) {
  const { status, message } = ERROR_CODES[code];
  return ApiResponse({
    status,
    description: message,
    content: {
      'application/json': {
        example: { success: false, error: { code, message, details } },
      },
    },
  });
}
