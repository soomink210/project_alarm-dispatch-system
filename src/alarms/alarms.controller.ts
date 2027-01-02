import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ApiCancelAlarm,
  ApiCreateAlarm,
  ApiFindAlarm,
  ApiFindAlarms,
  ApiStartAlarm,
} from './alarms.docs';
import { AlarmsService } from './alarms.service';
import { CreateAlarmDto } from './dto/create-alarm.dto';
import { AlarmIdDto, FindAlarmsDto } from './dto/find-alarms.dto';

@ApiTags('알림')
@Controller('alarms')
export class AlarmsController {
  constructor(private readonly alarms: AlarmsService) {}

  @Post()
  @ApiCreateAlarm()
  create(
    @Body() dto: CreateAlarmDto,
    @Headers('Idempotency-Key') idempotencyKey?: string,
  ) {
    return this.alarms.create(dto, idempotencyKey);
  }

  @Get()
  @ApiFindAlarms()
  findAll(@Query() dto: FindAlarmsDto) {
    return this.alarms.findAll(dto);
  }

  @Get(':id')
  @ApiFindAlarm()
  findOne(@Param() { id }: AlarmIdDto) {
    return this.alarms.findOne(id);
  }

  @Post(':id/start')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiStartAlarm()
  start(@Param() { id }: AlarmIdDto) {
    return this.alarms.start(id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiCancelAlarm()
  cancel(@Param() { id }: AlarmIdDto) {
    return this.alarms.cancel(id);
  }
}
