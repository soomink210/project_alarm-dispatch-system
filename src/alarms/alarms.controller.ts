import { Body, Controller, Post } from '@nestjs/common';
import { AlarmsService } from './alarms.service';
import { CreateAlarmDto } from './create-alarm.dto';

@Controller('alarms')
export class AlarmsController {
  constructor(private readonly alarms: AlarmsService) {}

  @Post()
  create(@Body() dto: CreateAlarmDto) {
    return this.alarms.create(dto);
  }
}
