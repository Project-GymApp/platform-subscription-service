import { Module } from '@nestjs/common';
import { OperatorSignupsController } from './signups-operator.controller';

@Module({ controllers: [OperatorSignupsController] })
export class OperatorSignupsModule {}
