import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { Env } from '../config/env';
import {
  resultOfError,
  resultOfResponse,
  type SendResult,
} from './send-result';
import { UserPage } from './user-page';

const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 1000;

export interface UserIdPage {
  userIds: string[];
  nextCursor: string | null;
}

export interface Message {
  alarmId: string;
  userId: string;
  body: string;
}

@Injectable()
export class MessagingClient {
  private readonly baseUrl: string;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config.get('MESSAGING_API_URL', { infer: true });
  }

  async findUsers(cursor: string | null): Promise<UserIdPage> {
    const url = new URL('/v1/users', this.baseUrl);
    url.searchParams.set('limit', String(PAGE_SIZE));
    if (cursor) url.searchParams.set('cursor', cursor);

    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`사용자 목록 조회 실패 (HTTP ${response.status})`);
    }

    const page = plainToInstance(UserPage, await response.json());
    if (!(page instanceof UserPage) || validateSync(page).length > 0) {
      throw new Error('사용자 목록 응답 형식이 올바르지 않음');
    }
    return {
      userIds: page.users.map((user) => user.id),
      nextCursor: page.nextCursor,
    };
  }

  async send({ alarmId, userId, body }: Message): Promise<SendResult> {
    try {
      const response = await fetch(new URL('/v1/messages', this.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          alarmId,
          recipientId: userId,
          body,
          clientRef: `${alarmId}:${userId}`,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return await resultOfResponse(response);
    } catch (error) {
      return resultOfError(error);
    }
  }
}
