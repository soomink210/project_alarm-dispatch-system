import { setTimeout as sleep } from 'node:timers/promises';
import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { RecipientLoader } from './recipient-loader';

const IDLE_MS = 1000;

@Injectable()
export class Dispatcher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(Dispatcher.name);
  private readonly shutdown = new AbortController();
  private running?: Promise<void>;

  constructor(private readonly loader: RecipientLoader) {}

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
      const worked = await this.prepareNext(signal);
      if (worked) continue;
      await sleep(IDLE_MS, undefined, { signal }).catch(() => undefined);
    }
  }

  // DB가 잠시 끊겨도 워커가 멈추지 않고 다음 반복에서 다시 시도
  private async prepareNext(signal: AbortSignal): Promise<boolean> {
    try {
      return await this.loader.prepareNext(signal);
    } catch (error) {
      this.logger.error(error);
      return false;
    }
  }
}
