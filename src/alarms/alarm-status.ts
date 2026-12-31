export type AlarmType = 'BULK' | 'URGENT';

export const ALARM_STATUSES = [
  'DRAFT',
  'PREPARING',
  'SENDING',
  'COMPLETED',
  'CANCELING',
  'CANCELED',
] as const;

export type AlarmStatus = (typeof ALARM_STATUSES)[number];

export type RecipientStatus =
  'PENDING' | 'SENDING' | 'UNKNOWN' | 'SENT' | 'FAILED' | 'CANCELED';

export type DuplicateStatus = 'NONE' | 'SUSPECTED' | 'CONFIRMED';
