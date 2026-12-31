export const ALARM_TYPES = ['BULK', 'URGENT'] as const;

export type AlarmType = (typeof ALARM_TYPES)[number];

export const ALARM_TYPE_DESCRIPTION = `
- BULK: 대량 알림, 전체 사용자
- URGENT: 긴급 알림, 지정한 사용자 최대 100명
`;

export const ALARM_STATUSES = [
  'DRAFT',
  'PREPARING',
  'SENDING',
  'COMPLETED',
  'CANCELING',
  'CANCELED',
] as const;

export type AlarmStatus = (typeof ALARM_STATUSES)[number];

export const ALARM_STATUS_DESCRIPTION = `
- DRAFT: 발송 전
- PREPARING: 전체 사용자를 수신자로 저장 중 (대량 알림만)
- SENDING: 발송 중
- COMPLETED: 발송 완료, 일부 실패 포함
- CANCELING: 취소 처리 중
- CANCELED: 취소됨
`;

export type RecipientStatus =
  'PENDING' | 'SENDING' | 'UNKNOWN' | 'SENT' | 'FAILED' | 'CANCELED';

export type DuplicateStatus = 'NONE' | 'SUSPECTED' | 'CONFIRMED';
