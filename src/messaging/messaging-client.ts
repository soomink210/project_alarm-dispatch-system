import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { WorkerEnv } from '../config/env';
import {
  resultOfError,
  resultOfResponse,
  type SendResult,
} from './send-result';
import { type SentMessage, SentMessageList } from './sent-message-list';
import { UserPage } from './user-page';

export const TIMEOUT_MS = 10_000;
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

  constructor(config: ConfigService<WorkerEnv, true>) {
    this.baseUrl = config.get('MESSAGING_API_URL', { infer: true });
  }

  async findUsers(cursor: string | null): Promise<UserIdPage> {
    const url = new URL('/v1/users', this.baseUrl);
    url.searchParams.set('limit', String(PAGE_SIZE));
    if (cursor) url.searchParams.set('cursor', cursor);

    const page = await this.get(url, UserPage, '사용자 목록');
    return {
      userIds: page.users.map((user) => user.id),
      nextCursor: page.nextCursor,
    };
  }

  // 조회에 실패하면 빈 목록이 아닌 에러, 내역이 없는 것으로 보면 중복 발송됨
  async findSentMessages(
    alarmId: string,
    userId: string,
  ): Promise<SentMessage[]> {
    const url = new URL('/v1/messages', this.baseUrl);
    url.searchParams.set('clientRef', clientRefOf(alarmId, userId));

    const { messages } = await this.get(url, SentMessageList, '발송 내역');
    return messages;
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
          clientRef: clientRefOf(alarmId, userId),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return await resultOfResponse(response);
    } catch (error) {
      return resultOfError(error);
    }
  }

  private async get<T extends object>(
    url: URL,
    type: ClassConstructor<T>,
    name: string,
  ): Promise<T> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${name} 조회 실패 (HTTP ${response.status})`);
    }

    const body: unknown = plainToInstance(type, await response.json());
    if (!(body instanceof type) || validateSync(body).length > 0) {
      throw new Error(`${name} 응답 형식이 올바르지 않음`);
    }
    return body;
  }
}

const clientRefOf = (alarmId: string, userId: string) => `${alarmId}:${userId}`;
