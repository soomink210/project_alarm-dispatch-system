import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ApiException } from '../common/api-exception';
import { AlarmRecipient } from './alarm-recipient.entity';
import { Alarm } from './alarm.entity';
import type { CreateAlarmDto } from './create-alarm.dto';

@Injectable()
export class AlarmsService {
  constructor(private readonly db: DataSource) {}

  async create({ type, title, body, recipientIds }: CreateAlarmDto) {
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
}
