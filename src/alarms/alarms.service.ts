import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ApiException } from '../common/api-exception';
import type { ErrorCode } from '../common/error-codes';
import { AlarmRecipient } from './entities/alarm-recipient.entity';
import { Alarm } from './entities/alarm.entity';
import type {
  AlarmDetail,
  AlarmPage,
  AlarmSummary,
  ChangedAlarm,
  CreatedAlarm,
  FailureCount,
} from './dto/alarm-response';
import type { AlarmStatus } from './entities/alarm-status';
import type { CreateAlarmDto } from './dto/create-alarm.dto';
import type { FindAlarmsDto } from './dto/find-alarms.dto';

@Injectable()
export class AlarmsService {
  constructor(private readonly db: DataSource) {}

  async create(
    { type, title, body, recipientIds }: CreateAlarmDto,
    idempotencyKey?: string,
  ): Promise<CreatedAlarm> {
    // 일부에게만 보내려던 요청이 전체 발송으로 처리되지 않도록 거부
    if (type === 'BULK' && recipientIds !== undefined) {
      throw new ApiException('VALIDATION_FAILED', [
        {
          field: 'recipientIds',
          reason: '대량 알림에는 수신자를 지정할 수 없습니다.',
        },
      ]);
    }

    if (
      idempotencyKey !== undefined &&
      (idempotencyKey === '' || idempotencyKey.length > 255)
    ) {
      throw new ApiException('VALIDATION_FAILED', [
        { field: 'Idempotency-Key', reason: '멱등키는 1~255자여야 합니다.' },
      ]);
    }

    const requestedIds = recipientIds ?? [];
    const userIds = [...new Set(requestedIds)];

    const requestHash = createHash('sha256')
      .update(JSON.stringify([type, title, body, requestedIds]))
      .digest('hex');

    const alarm = await this.db.transaction(async (manager) => {
      // 조회 후 저장하면 동시 요청이 모두 저장될 수 있어, UNIQUE로 하나만 저장
      const result = await manager
        .createQueryBuilder()
        .insert()
        .into(Alarm)
        .values({
          type,
          title,
          body,
          totalCount: userIds.length,
          ...(idempotencyKey && { idempotencyKey, requestHash }),
        })
        .orIgnore()
        .returning(['id', 'createdAt'])
        .execute();
      const [saved] = result.raw as { id: string; created_at: Date }[];
      if (!saved) {
        const existing = await manager.findOneByOrFail(Alarm, {
          idempotencyKey,
        });
        if (existing.requestHash !== requestHash) {
          throw new ApiException('IDEMPOTENCY_KEY_REUSED');
        }
        return existing;
      }
      await manager.insert(
        AlarmRecipient,
        userIds.map((userId) => ({ alarmId: saved.id, userId })),
      );
      return { id: saved.id, createdAt: saved.created_at };
    });

    return {
      id: alarm.id,
      type,
      title,
      body,
      // 재시도에도 처음과 같은 응답을 주기 위해, 지금 상태가 아닌 생성 시점의 상태로 응답
      status: 'DRAFT',
      createdAt: alarm.createdAt,
      recipients:
        type === 'URGENT'
          ? {
              requested: requestedIds.length,
              saved: userIds.length,
              duplicatedIds: userIds.filter(
                (id) =>
                  requestedIds.indexOf(id) !== requestedIds.lastIndexOf(id),
              ),
            }
          : null,
    };
  }

  async findAll({ status, cursor, limit }: FindAlarmsDto): Promise<AlarmPage> {
    const query = this.db
      .getRepository(Alarm)
      .createQueryBuilder('alarm')
      .orderBy('alarm.createdAt', 'DESC')
      .addOrderBy('alarm.id', 'DESC')
      .limit(limit + 1);

    if (status) query.andWhere('alarm.status = :status', { status });
    if (cursor) {
      // Date는 밀리초까지만 담아서, 커서에 시각을 넣으면 같은 밀리초의 알림이 누락됨
      query.andWhere(
        '(alarm.createdAt, alarm.id) < ((SELECT created_at FROM alarms WHERE id = :cursor), :cursor)',
        { cursor },
      );
    }

    const alarms = await query.getMany();
    const page = alarms.slice(0, limit);
    return {
      alarms: page.map(summaryOf),
      nextCursor: alarms.length > limit ? page[limit - 1].id : null,
    };
  }

  async findOne(id: string): Promise<AlarmDetail> {
    const alarm = await this.db.getRepository(Alarm).findOneBy({ id });
    if (!alarm) throw new ApiException('ALARM_NOT_FOUND');

    // 외부 API의 코드를 그대로 노출하지 않도록 변환, 원래 코드는 원인 확인용으로 DB에 유지
    const failures = await this.db.query<FailureCount[]>(
      `
      SELECT
        CASE error_code
          WHEN 'RECIPIENT_BLOCKED' THEN 'RECIPIENT_BLOCKED'
          WHEN 'UNKNOWN_RECIPIENT' THEN 'RECIPIENT_NOT_FOUND'
          WHEN 'RESULT_UNCONFIRMED' THEN 'RESULT_UNCONFIRMED'
          ELSE 'SEND_FAILED'
        END AS code,
        count(*)::int AS count
      FROM alarm_recipients
      WHERE alarm_id = $1 AND status = 'FAILED'
      GROUP BY code
      ORDER BY count DESC, code
      `,
      [id],
    );
    const summary = summaryOf(alarm);
    // 저장된 실패 건수는 몇 초 늦어 이유별 합과 다를 수 있으므로, 방금 센 값으로 응답
    const failed = failures.reduce((sum, { count }) => sum + count, 0);
    return {
      ...summary,
      counts: { ...summary.counts, failed },
      body: alarm.body,
      failures,
    };
  }

  start(id: string): Promise<ChangedAlarm> {
    return changeStatus(this.db.manager, id, ['DRAFT'], 'ALARM_NOT_STARTABLE', {
      status: () => "CASE type WHEN 'BULK' THEN 'PREPARING' ELSE 'SENDING' END",
      startedAt: () => 'now()',
    });
  }

  cancel(id: string): Promise<ChangedAlarm> {
    return this.db.transaction(async (manager) => {
      const alarm = await changeStatus(
        manager,
        id,
        ['DRAFT', 'PREPARING', 'SENDING'],
        'ALARM_NOT_CANCELABLE',
        {
          status: () =>
            "CASE status WHEN 'DRAFT' THEN 'CANCELED' ELSE 'CANCELING' END",
          cancelRequestedAt: () => 'now()',
          finishedAt: () => "CASE status WHEN 'DRAFT' THEN now() END",
          canceledCount: () =>
            "CASE status WHEN 'DRAFT' THEN total_count ELSE canceled_count END",
        },
      );
      // 시작 전 알림은 워커가 처리하지 않으므로 수신자까지 여기서 취소
      if (alarm.status === 'CANCELED') {
        await manager.update(
          AlarmRecipient,
          { alarmId: id },
          { status: 'CANCELED' },
        );
      }
      return alarm;
    });
  }
}

async function changeStatus(
  manager: EntityManager,
  id: string,
  from: AlarmStatus[],
  errorCode: ErrorCode,
  values: QueryDeepPartialEntity<Alarm>,
): Promise<ChangedAlarm> {
  // 조회 후 변경하면 그 사이 다른 요청이 끼어들 수 있어, 조건 확인과 변경을 한 번에 실행
  const result = await manager
    .createQueryBuilder()
    .update(Alarm)
    .set(values)
    .where({ id, status: In(from) })
    .returning(['id', 'status'])
    .execute();
  const [changed] = result.raw as ChangedAlarm[];
  if (changed) return changed;

  const alarm = await manager.findOneBy(Alarm, { id });
  if (!alarm) throw new ApiException('ALARM_NOT_FOUND');
  throw new ApiException(errorCode, { status: alarm.status });
}

function summaryOf(alarm: Alarm): AlarmSummary {
  return {
    id: alarm.id,
    type: alarm.type,
    title: alarm.title,
    status: alarm.status,
    counts: {
      total: alarm.totalCount,
      sent: alarm.sentCount,
      failed: alarm.failedCount,
      canceled: alarm.canceledCount,
      duplicated: alarm.duplicateCount,
    },
    createdAt: alarm.createdAt,
    startedAt: alarm.startedAt,
    cancelRequestedAt: alarm.cancelRequestedAt,
    finishedAt: alarm.finishedAt,
  };
}
