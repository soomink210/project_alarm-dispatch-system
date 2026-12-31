import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  ALARM_STATUS_DESCRIPTION,
  ALARM_STATUSES,
  type AlarmStatus,
} from '../entities/alarm-status';

export class AlarmIdDto {
  @ApiProperty({ format: 'uuid', description: '알림 ID' })
  @IsUUID(undefined, { message: '알림 ID 형식이 올바르지 않습니다.' })
  id!: string;
}

export class FindAlarmsDto {
  @ApiPropertyOptional({
    enum: ALARM_STATUSES,
    description: `생략 시 전체\n${ALARM_STATUS_DESCRIPTION}`,
  })
  @IsOptional()
  @IsIn(ALARM_STATUSES, { message: '정의되지 않은 상태입니다.' })
  status?: AlarmStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: '이전 응답의 nextCursor. 첫 요청은 생략',
  })
  @IsOptional()
  @IsUUID(undefined, { message: '이전 응답의 nextCursor 값이어야 합니다.' })
  cursor?: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: 100,
    default: 20,
    description: '한 번에 조회할 개수 1~100, 기본 20',
  })
  @Type(() => Number)
  @IsInt({ message: '조회 개수는 정수여야 합니다.' })
  @Min(1, { message: '조회 개수는 1 이상이어야 합니다.' })
  @Max(100, { message: '조회 개수는 100 이하여야 합니다.' })
  limit = 20;
}
