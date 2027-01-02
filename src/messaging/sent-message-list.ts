import { Type } from 'class-transformer';
import {
  IsArray,
  IsDate,
  IsNotEmpty,
  IsString,
  ValidateNested,
} from 'class-validator';

export class SentMessage {
  @IsString()
  @IsNotEmpty()
  messageId!: string;

  @Type(() => Date)
  @IsDate()
  sentAt!: Date;
}

export class SentMessageList {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SentMessage)
  messages!: SentMessage[];
}
