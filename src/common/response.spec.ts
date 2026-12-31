import { Body, Controller, Get, INestApplication, Post } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { IsNotEmpty } from 'class-validator';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ApiException } from './api-exception';
import { ErrorFilter } from './error.filter';
import { ResponseInterceptor } from './response.interceptor';
import { validationPipe } from './validation.pipe';

class SampleDto {
  @IsNotEmpty()
  title!: string;
}

@Controller('sample')
class SampleController {
  @Post()
  create(@Body() dto: SampleDto) {
    return dto;
  }

  @Get('custom-error')
  customError() {
    throw new ApiException('VALIDATION_FAILED', { a: 1 });
  }

  @Get('crash')
  crash() {
    throw new Error('secret');
  }
}

describe('응답 형식', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SampleController],
      providers: [
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_PIPE, useValue: validationPipe },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(() => app.close());

  it('성공하면 data에 결과를 담는다', () =>
    request(app.getHttpServer())
      .post('/sample')
      .send({ title: '제목' })
      .expect(201, { success: true, data: { title: '제목' } }));

  it('직접 만든 에러는 code와 details를 그대로 응답한다', () =>
    request(app.getHttpServer())
      .get('/sample/custom-error')
      .expect(400, {
        success: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: '요청 값을 확인하세요.',
          details: { a: 1 },
        },
      }));

  it('검증에 실패하면 어떤 값이 왜 틀렸는지 응답한다', async () => {
    const response = await request(app.getHttpServer())
      .post('/sample')
      .send({ title: '', unknown: 1 })
      .expect(400);

    expect(response.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [{ field: 'unknown' }, { field: 'title' }],
      },
    });
  });

  it.each([
    ['없는 주소', 'get', '/none', '', 404, 'NOT_FOUND'],
    ['깨진 JSON', 'post', '/sample', '{', 400, 'BAD_REQUEST'],
    [
      '너무 큰 요청',
      'post',
      '/sample',
      `{"title":"${'a'.repeat(200_000)}"}`,
      413,
      'PAYLOAD_TOO_LARGE',
    ],
  ] as const)(
    '%s도 같은 형식으로 응답한다',
    async (_, method, path, payload, status, code) => {
      const response = await request(app.getHttpServer())
        [method](path)
        .set('Content-Type', 'application/json')
        .send(payload)
        .expect(status);

      expect(response.body).toMatchObject({
        success: false,
        error: { code, details: null },
      });
    },
  );

  it('예상하지 못한 에러의 내용은 응답에 노출하지 않는다', async () => {
    const { text } = await request(app.getHttpServer())
      .get('/sample/crash')
      .expect(500);

    expect(text).toContain('INTERNAL_SERVER_ERROR');
    expect(text).not.toContain('secret');
  });
});
