import { setTimeout as sleep } from 'node:timers/promises';
import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { MessageSender } from './message-sender';
import { RecipientLoader } from './recipient-loader';

const IDLE_MS = 1000;

@Injectable()
export class Dispatcher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(Dispatcher.name);
  private readonly shutdown = new AbortController();
  private running?: Promise<void>;

  constructor(
    private readonly loader: RecipientLoader,
    private readonly sender: MessageSender,
  ) {}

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

    // 수신자를 저장하는 동안에도 긴급 알림이 나가도록 따로 반복
    await Promise.all([
      this.repeat(() => this.loader.prepareNext(signal)),
      this.repeat(() => this.sender.sendNext(signal)),
    ]);
    await this.sender.waitForDeliveries();
  }

  private async repeat(work: () => Promise<boolean>) {
    const { signal } = this.shutdown;

    while (!signal.aborted) {
      const worked = await this.attempt(work);
      if (worked) continue;
      await sleep(IDLE_MS, undefined, { signal }).catch(() => undefined);
    }
  }

  // DB가 잠시 끊겨도 워커가 멈추지 않고 다음 반복에서 다시 시도
  private async attempt(work: () => Promise<boolean>): Promise<boolean> {
    try {
      return await work();
    } catch (error) {
      this.logger.error(error);
      return false;
    }
  }
}
