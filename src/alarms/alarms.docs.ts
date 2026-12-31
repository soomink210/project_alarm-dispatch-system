import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOperation } from '@nestjs/swagger';
import { ApiError, ApiSuccess } from '../common/swagger';
import { AlarmDetail, AlarmPage, CreatedAlarm } from './alarm-response';
import { CreateAlarmDto } from './create-alarm.dto';

export const ApiCreateAlarm = () =>
  applyDecorators(
    ApiOperation({
      summary: '알림 생성',
      description: `
- 알림을 DRAFT 상태로 저장, 발송은 시작되지 않음
- 대량 알림: 전체 사용자
- 긴급 알림: recipientIds로 지정한 사용자
- 수신자 ID의 존재 여부는 확인하지 않음, 없는 ID는 발송 시 실패로 기록
`,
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
  );

export const ApiFindAlarms = () =>
  applyDecorators(
    ApiOperation({
      summary: '알림 목록 조회',
      description: `
- 최신순 정렬
- 다음 페이지: 응답의 nextCursor를 cursor에 넣어 요청
- 조회 중 새 알림이 생겨도 중복·누락 없음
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
- 상태, 발송 건수, 본문 조회
- 발송 건수는 실제보다 몇 초 늦을 수 있음
`,
    }),
    ApiSuccess(200, AlarmDetail),
    ApiError('VALIDATION_FAILED', [
      { field: 'id', reason: '알림 ID 형식이 올바르지 않습니다.' },
    ]),
    ApiError('ALARM_NOT_FOUND'),
  );
