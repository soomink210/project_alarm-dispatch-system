import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation } from '@nestjs/swagger';
import { ApiError, ApiSuccess } from '../common/swagger';
import {
  AlarmDetail,
  AlarmPage,
  ChangedAlarm,
  CreatedAlarm,
} from './dto/alarm-response';
import { CreateAlarmDto } from './dto/create-alarm.dto';

const ApiInvalidId = () =>
  ApiError('VALIDATION_FAILED', [
    { field: 'id', reason: '알림 ID 형식이 올바르지 않습니다.' },
  ]);

export const ApiCreateAlarm = () =>
  applyDecorators(
    ApiOperation({
      summary: '알림 생성',
      description: `
- 알림을 DRAFT 상태로 저장, 발송은 시작되지 않음
- 대량 알림: 전체 사용자
- 긴급 알림: recipientIds로 지정한 사용자
- 수신자 ID의 존재 여부는 확인하지 않음, 없는 ID는 발송 시 실패로 기록
- 응답을 받지 못해 다시 요청할 때 같은 Idempotency-Key를 보내면 알림이 하나만 생성됨
`,
    }),
    ApiHeader({
      name: 'Idempotency-Key',
      required: false,
      description: `
- 1~255자, 요청마다 새로 만든 UUID 권장
- 같은 키, 같은 내용: 처음 요청과 같은 응답
- 같은 키, 다른 내용: 422
- 키가 없으면 요청할 때마다 새로 생성
`,
      schema: { type: 'string', maxLength: 255 },
    }),
    ApiBody({
      type: CreateAlarmDto,
      examples: {
        BULK: {
          summary: '대량 알림 (전체 사용자)',
          value: {
            type: 'BULK',
            title: '추석 이벤트 안내',
            body: '추석 이벤트가 시작되었습니다.',
          },
        },
        URGENT: {
          summary: '긴급 알림 (지정한 사용자)',
          value: {
            type: 'URGENT',
            title: '결제 안내',
            body: '결제가 완료되었습니다.',
            recipientIds: ['u_000001', 'u_000003', 'u_000003'],
          },
        },
      },
    }),
    ApiSuccess(201, CreatedAlarm),
    ApiError('VALIDATION_FAILED', [
      { field: 'title', reason: '제목은 100자까지 입력할 수 있습니다.' },
    ]),
    ApiError('IDEMPOTENCY_KEY_REUSED'),
  );

export const ApiFindAlarms = () =>
  applyDecorators(
    ApiOperation({
      summary: '알림 목록 조회',
      description: `
- 최신순 정렬
- 다음 페이지: 응답의 nextCursor를 cursor에 넣어 요청
- 조회 중 새 알림이 생겨도 중복·누락 없음
- 발송 중인 알림의 건수는 실제보다 몇 초 늦을 수 있음, 완료되거나 취소되면 일치
`,
    }),
    ApiSuccess(200, AlarmPage),
    ApiError('VALIDATION_FAILED', [
      { field: 'limit', reason: '조회 개수는 100 이하여야 합니다.' },
    ]),
  );

export const ApiFindAlarm = () =>
  applyDecorators(
    ApiOperation({
      summary: '알림 단건 조회',
      description: `
- 상태, 발송 건수, 실패 이유별 인원, 본문 조회
- 발송 건수는 실제보다 몇 초 늦을 수 있음, 실패 건수는 조회 시점 기준
`,
    }),
    ApiSuccess(200, AlarmDetail),
    ApiInvalidId(),
    ApiError('ALARM_NOT_FOUND'),
  );

export const ApiStartAlarm = () =>
  applyDecorators(
    ApiOperation({
      summary: '발송 시작',
      description: `
- 발송 전(DRAFT) 알림만 가능
- 대량 알림: PREPARING으로 변경, 전체 사용자를 수신자로 저장한 뒤 발송
- 긴급 알림: SENDING으로 변경, 생성할 때 저장한 수신자에게 바로 발송
- 요청만 접수, 진행 상황은 단건 조회로 확인
- 응답을 받지 못해 다시 요청하면 409, details의 status로 시작 여부 확인
`,
    }),
    ApiSuccess(202, ChangedAlarm),
    ApiInvalidId(),
    ApiError('ALARM_NOT_FOUND'),
    ApiError('ALARM_NOT_STARTABLE', { status: 'SENDING' }),
  );

export const ApiCancelAlarm = () =>
  applyDecorators(
    ApiOperation({
      summary: '발송 취소',
      description: `
- 발송 전: 바로 CANCELED로 변경
- 준비 중, 발송 중: CANCELING으로 변경, 보낸 요청의 결과를 확인한 뒤 CANCELED로 변경
- 이미 발송된 메시지는 취소되지 않음
- 취소한 알림은 다시 시작할 수 없음
`,
    }),
    ApiSuccess(202, ChangedAlarm),
    ApiInvalidId(),
    ApiError('ALARM_NOT_FOUND'),
    ApiError('ALARM_NOT_CANCELABLE', { status: 'COMPLETED' }),
  );
