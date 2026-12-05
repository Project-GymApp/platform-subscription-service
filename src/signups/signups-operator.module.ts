import { Module } from '@nestjs/common';
import { OperatorSignupsController } from './signups-operator.controller';
import { SignupsOperatorService } from './signups-operator.service';

@Module({ controllers: [OperatorSignupsController], providers: [SignupsOperatorService] })
export class OperatorSignupsModule {}
