import { setTimeout as sleep } from 'node:timers/promises';
import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';

const IDLE_MS = 1000;

@Injectable()
export class Dispatcher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(Dispatcher.name);
  private readonly shutdown = new AbortController();
  private running?: Promise<void>;

  onApplicationBootstrap() {
    // 반복 작업이 끝나길 기다리면 앱 시작이 완료되지 않으므로 await하지 않음
    this.running = this.run();
  }

  async beforeApplicationShutdown() {
    this.shutdown.abort();
    await this.running;
    this.logger.log('워커 종료 완료');
  }

  private async run() {
    const { signal } = this.shutdown;
    this.logger.log('워커 시작');

    while (!signal.aborted) {
      // 종료 요청이 오면 남은 대기 시간을 기다리지 않음
      await sleep(IDLE_MS, undefined, { signal }).catch(() => undefined);
    }
  }
}
