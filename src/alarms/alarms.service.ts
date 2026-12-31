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
} from './dto/alarm-response';
import type { AlarmStatus } from './entities/alarm-status';
import type { CreateAlarmDto } from './dto/create-alarm.dto';
import type { FindAlarmsDto } from './dto/find-alarms.dto';

@Injectable()
export class AlarmsService {
  constructor(private readonly db: DataSource) {}

  async create({
    type,
    title,
    body,
    recipientIds,
  }: CreateAlarmDto): Promise<CreatedAlarm> {
    // 일부에게만 보내려던 요청이 전체 발송으로 처리되지 않도록 거부
    if (type === 'BULK' && recipientIds !== undefined) {
      throw new ApiException('VALIDATION_FAILED', [
        {
          field: 'recipientIds',
          reason: '대량 알림에는 수신자를 지정할 수 없습니다.',
        },
      ]);
    }

    const requestedIds = recipientIds ?? [];
    const userIds = [...new Set(requestedIds)];

    const alarm = await this.db.transaction(async (manager) => {
      const saved = await manager.save(Alarm, {
        type,
        title,
        body,
        totalCount: userIds.length,
      });
      await manager.insert(
        AlarmRecipient,
        userIds.map((userId) => ({ alarmId: saved.id, userId })),
      );
      return saved;
    });

    return {
      id: alarm.id,
      type,
      title,
      body,
      status: alarm.status,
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

    return { ...summaryOf(alarm), body: alarm.body };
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
    finishedAt: alarm.finishedAt,
  };
}
