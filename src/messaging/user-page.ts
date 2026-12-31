import { Type } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

class User {
  @IsString()
  @IsNotEmpty()
  id!: string;
}

export class UserPage {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => User)
  users!: User[];

  // 값이 빠진 응답을 마지막 페이지로 보면 나머지 수신자가 누락되므로 null만 허용
  @ValidateIf((page: UserPage) => page.nextCursor !== null)
  @IsString()
  @IsNotEmpty()
  nextCursor!: string | null;
}
