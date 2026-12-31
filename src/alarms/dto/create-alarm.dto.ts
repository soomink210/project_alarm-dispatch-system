import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  ALARM_TYPE_DESCRIPTION,
  ALARM_TYPES,
  type AlarmType,
} from '../entities/alarm-status';

export class CreateAlarmDto {
  @ApiProperty({
    enum: ALARM_TYPES,
    description: ALARM_TYPE_DESCRIPTION,
    example: 'URGENT',
  })
  @IsIn(ALARM_TYPES, { message: '종류는 BULK 또는 URGENT여야 합니다.' })
  type!: AlarmType;

  @ApiProperty({
    maxLength: 100,
    description: `
- 제목 1~100자, 공백만 입력 불가
- 목록에서 알림을 구분하는 용도, 수신자에게는 발송되지 않음
`,
    example: '결제 안내',
  })
  @IsString({ message: '제목은 필수이며 문자열이어야 합니다.' })
  @MaxLength(100, { message: '제목은 100자까지 입력할 수 있습니다.' })
  @Matches(/\S/, { message: '제목은 비워둘 수 없습니다.' })
  title!: string;

  @ApiProperty({
    maxLength: 2000,
    description: '본문 1~2,000자, 공백만 입력 불가',
    example: '결제가 완료되었습니다.',
  })
  @IsString({ message: '본문은 필수이며 문자열이어야 합니다.' })
  @MaxLength(2000, { message: '본문은 2,000자까지 입력할 수 있습니다.' })
  @Matches(/\S/, { message: '본문은 비워둘 수 없습니다.' })
  body!: string;

  @ApiPropertyOptional({
    minItems: 1,
    maxItems: 100,
    description: `
- 수신자 ID 1~100명
- 긴급 알림: 필수
- 대량 알림: 입력하면 400
- 중복된 ID: 한 번만 저장하고 응답으로 안내
`,
    example: ['u_000001', 'u_000003', 'u_000003'],
  })
  @ValidateIf((dto: CreateAlarmDto) => dto.type === 'URGENT')
  @IsArray({ message: '긴급 알림은 수신자 ID 목록이 필요합니다.' })
  @ArrayMinSize(1, { message: '수신자를 1명 이상 지정해야 합니다.' })
  @ArrayMaxSize(100, { message: '수신자는 100명까지 지정할 수 있습니다.' })
  @IsString({ each: true, message: '수신자 ID는 문자열이어야 합니다.' })
  @Length(1, 100, { each: true, message: '수신자 ID는 1~100자여야 합니다.' })
  recipientIds?: string[];
}
