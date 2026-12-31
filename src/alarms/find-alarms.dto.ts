import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { ALARM_STATUSES, type AlarmStatus } from './alarm-status';

export class AlarmIdDto {
  @IsUUID(undefined, { message: '알림 ID 형식이 올바르지 않습니다.' })
  id!: string;
}

export class FindAlarmsDto {
  @IsOptional()
  @IsIn(ALARM_STATUSES, { message: '정의되지 않은 상태입니다.' })
  status?: AlarmStatus;

  @IsOptional()
  @IsUUID(undefined, { message: '이전 응답의 nextCursor 값이어야 합니다.' })
  cursor?: string;

  @Type(() => Number)
  @IsInt({ message: '조회 개수는 정수여야 합니다.' })
  @Min(1, { message: '조회 개수는 1 이상이어야 합니다.' })
  @Max(100, { message: '조회 개수는 100 이하여야 합니다.' })
  limit = 20;
}
