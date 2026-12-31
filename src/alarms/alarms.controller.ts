import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { AlarmsService } from './alarms.service';
import { CreateAlarmDto } from './create-alarm.dto';
import { AlarmIdDto, FindAlarmsDto } from './find-alarms.dto';

@Controller('alarms')
export class AlarmsController {
  constructor(private readonly alarms: AlarmsService) {}

  @Post()
  create(@Body() dto: CreateAlarmDto) {
    return this.alarms.create(dto);
  }

  @Get()
  findAll(@Query() dto: FindAlarmsDto) {
    return this.alarms.findAll(dto);
  }

  @Get(':id')
  findOne(@Param() { id }: AlarmIdDto) {
    return this.alarms.findOne(id);
  }
}
