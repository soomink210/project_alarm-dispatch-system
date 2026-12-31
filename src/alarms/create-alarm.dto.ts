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
import type { AlarmType } from './alarm-status';

export class CreateAlarmDto {
  @IsIn(['BULK', 'URGENT'], { message: '종류는 BULK 또는 URGENT여야 합니다.' })
  type!: AlarmType;

  @IsString({ message: '제목은 필수이며 문자열이어야 합니다.' })
  @MaxLength(100, { message: '제목은 100자까지 입력할 수 있습니다.' })
  @Matches(/\S/, { message: '제목은 비워둘 수 없습니다.' })
  title!: string;

  @IsString({ message: '본문은 필수이며 문자열이어야 합니다.' })
  @MaxLength(2000, { message: '본문은 2,000자까지 입력할 수 있습니다.' })
  @Matches(/\S/, { message: '본문은 비워둘 수 없습니다.' })
  body!: string;

  @ValidateIf((dto: CreateAlarmDto) => dto.type === 'URGENT')
  @IsArray({ message: '긴급 알림은 수신자 ID 목록이 필요합니다.' })
  @ArrayMinSize(1, { message: '수신자를 1명 이상 지정해야 합니다.' })
  @ArrayMaxSize(100, { message: '수신자는 100명까지 지정할 수 있습니다.' })
  @IsString({ each: true, message: '수신자 ID는 문자열이어야 합니다.' })
  @Length(1, 100, { each: true, message: '수신자 ID는 1~100자여야 합니다.' })
  recipientIds?: string[];
}
