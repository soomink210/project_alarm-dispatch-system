import { ApiProperty } from '@nestjs/swagger';
import {
  ALARM_STATUS_DESCRIPTION,
  ALARM_STATUSES,
  ALARM_TYPE_DESCRIPTION,
  ALARM_TYPES,
  FAILURE_CODE_DESCRIPTION,
  FAILURE_CODES,
  type AlarmStatus,
  type AlarmType,
  type FailureCode,
} from '../entities/alarm-status';

class AlarmCounts {
  @ApiProperty({
    description: '전체 수신자 수. 대량 알림은 발송 시작 전까지 0',
    example: 100000,
  })
  total!: number;

  @ApiProperty({ description: '발송 성공', example: 98900 })
  sent!: number;

  @ApiProperty({ description: '발송 실패', example: 1000 })
  failed!: number;

  @ApiProperty({ description: '취소되어 보내지 않음', example: 0 })
  canceled!: number;

  @ApiProperty({ description: '중복 발송이 확인된 수신자 수', example: 0 })
  duplicated!: number;
}

export class AlarmSummary {
  @ApiProperty({ format: 'uuid', description: '알림 ID' })
  id!: string;

  @ApiProperty({ enum: ALARM_TYPES, description: ALARM_TYPE_DESCRIPTION })
  type!: AlarmType;

  @ApiProperty({ description: '제목', example: '추석 이벤트 안내' })
  title!: string;

  @ApiProperty({ enum: ALARM_STATUSES, description: ALARM_STATUS_DESCRIPTION })
  status!: AlarmStatus;

  @ApiProperty({ description: '발송 건수' })
  counts!: AlarmCounts;

  @ApiProperty({ description: '생성 시각(UTC)' })
  createdAt!: Date;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: '발송 시작 시각(UTC). 시작 전이면 null',
  })
  startedAt!: Date | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: '취소를 요청한 시각(UTC). 취소하지 않았으면 null',
  })
  cancelRequestedAt!: Date | null;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: '완료 또는 취소된 시각(UTC). 끝나지 않았으면 null',
  })
  finishedAt!: Date | null;
}

export class FailureCount {
  @ApiProperty({
    enum: FAILURE_CODES,
    description: FAILURE_CODE_DESCRIPTION,
  })
  code!: FailureCode;

  @ApiProperty({ description: '인원', example: 1000 })
  count!: number;
}

export class AlarmDetail extends AlarmSummary {
  @ApiProperty({
    description: '본문',
    example: '추석 이벤트가 시작되었습니다.',
  })
  body!: string;

  @ApiProperty({
    type: [FailureCount],
    description: '실패 이유별 인원(많은 순). 실패가 없으면 빈 배열',
  })
  failures!: FailureCount[];
}

export class AlarmPage {
  @ApiProperty({
    type: [AlarmSummary],
    description: '알림 목록(최신순), 본문은 단건 조회에서 제공',
  })
  alarms!: AlarmSummary[];

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '다음 페이지 커서. 마지막 페이지면 null',
  })
  nextCursor!: string | null;
}

class SavedRecipients {
  @ApiProperty({ description: '요청한 인원(중복 포함)', example: 3 })
  requested!: number;

  @ApiProperty({ description: '중복을 제외하고 저장한 인원', example: 2 })
  saved!: number;

  @ApiProperty({
    description: '중복으로 입력된 수신자 ID',
    example: ['u_000003'],
  })
  duplicatedIds!: string[];
}

export class CreatedAlarm {
  @ApiProperty({ format: 'uuid', description: '알림 ID' })
  id!: string;

  @ApiProperty({ enum: ALARM_TYPES, description: ALARM_TYPE_DESCRIPTION })
  type!: AlarmType;

  @ApiProperty({ description: '제목', example: '결제 안내' })
  title!: string;

  @ApiProperty({ description: '본문', example: '결제가 완료되었습니다.' })
  body!: string;

  @ApiProperty({ enum: ALARM_STATUSES, description: ALARM_STATUS_DESCRIPTION })
  status!: AlarmStatus;

  @ApiProperty({ description: '생성 시각(UTC)' })
  createdAt!: Date;

  @ApiProperty({
    type: SavedRecipients,
    nullable: true,
    description:
      '긴급 알림의 수신자 저장 결과. 대량 알림은 발송 시작 후 수신자가 정해지므로 null',
  })
  recipients!: SavedRecipients | null;
}

export class ChangedAlarm {
  @ApiProperty({ format: 'uuid', description: '알림 ID' })
  id!: string;

  @ApiProperty({
    enum: ALARM_STATUSES,
    description: `변경된 상태\n${ALARM_STATUS_DESCRIPTION}`,
  })
  status!: AlarmStatus;
}
