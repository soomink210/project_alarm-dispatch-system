import { Controller, Get } from '@nestjs/common';

@Controller('health')
export class HealthController {
  // DB가 멈췄을 때 api를 재시작해도 해결되지 않으므로 DB 상태는 확인하지 않음
  @Get()
  check() {
    return { status: 'ok' };
  }
}
