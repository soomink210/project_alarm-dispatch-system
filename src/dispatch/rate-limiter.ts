import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { WorkerEnv } from '../config/env';

@Injectable()
export class RateLimiter {
  private readonly perSecond: number;

  constructor(
    private readonly db: DataSource,
    config: ConfigService<WorkerEnv, true>,
  ) {
    this.perSecond = config.get('MESSAGES_PER_SECOND', { infer: true });
  }

  async waitForTurn(signal: AbortSignal): Promise<void> {
    // now()는 쿼리 시작 시각이라, 다른 워커를 기다린 시간이 빠지지 않도록 clock_timestamp() 사용
    const [[turn]] = await this.db.query<[[{ waitMs: number }], number]>(
      `
      UPDATE rate_limits
      SET next_slot_at = greatest(next_slot_at, clock_timestamp())
        + make_interval(secs => 1.0 / $1)
      WHERE name = 'message'
      RETURNING (extract(epoch FROM next_slot_at - clock_timestamp())
        - 1.0 / $1)::float8 * 1000 AS "waitMs"
      `,
      [this.perSecond],
    );
    if (turn.waitMs > 0) {
      await sleep(turn.waitMs, undefined, { signal }).catch(() => undefined);
    }
  }

  async pause(seconds: number): Promise<void> {
    await this.db.query(
      `
      UPDATE rate_limits
      SET next_slot_at = greatest(
        next_slot_at, clock_timestamp() + make_interval(secs => $1))
      WHERE name = 'message'
      `,
      [seconds],
    );
  }
}
