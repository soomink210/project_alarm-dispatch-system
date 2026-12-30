export type AlarmType = 'BULK' | 'URGENT';

export type AlarmStatus =
  'DRAFT' | 'PREPARING' | 'SENDING' | 'COMPLETED' | 'CANCELING' | 'CANCELED';

export type RecipientStatus =
  'PENDING' | 'SENDING' | 'UNKNOWN' | 'SENT' | 'FAILED' | 'CANCELED';

export type DuplicateStatus = 'NONE' | 'SUSPECTED' | 'CONFIRMED';
