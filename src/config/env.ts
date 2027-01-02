// NestJS 밖에서 단독으로 쓸 때도 @Type이 동작하도록 불러옴
import 'reflect-metadata';
import {
  type ClassConstructor,
  plainToInstance,
  Type,
} from 'class-transformer';
import { IsInt, Matches, Max, Min, validateSync } from 'class-validator';

// 마이그레이션은 DB 주소만 있으면 실행 가능
export class DatabaseEnv {
  @Matches(/^postgres(ql)?:\/\/.+/, {
    message: 'DATABASE_URL은 postgresql:// 로 시작해야 합니다.',
  })
  DATABASE_URL!: string;
}

export class ApiEnv extends DatabaseEnv {
  // 환경변수는 항상 문자열이기에 숫자로 변경 후 검증
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;
}

export class WorkerEnv extends DatabaseEnv {
  @Matches(/^https?:\/\/.+/, {
    message: 'MESSAGING_API_URL은 http:// 또는 https:// 로 시작해야 합니다.',
  })
  MESSAGING_API_URL!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  MESSAGES_PER_SECOND: number = 48;
}

export function validateEnv<T extends DatabaseEnv>(
  type: ClassConstructor<T>,
  raw: Record<string, unknown>,
): T {
  const env = plainToInstance(type, raw);
  const errors = validateSync(env);

  if (errors.length > 0) {
    // DB 비밀번호가 로그에 남지 않도록 입력값은 출력하지 않음
    const reasons = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    throw new Error(`환경변수를 확인하세요.\n- ${reasons.join('\n- ')}`);
  }

  return env;
}
