import { Module } from '@nestjs/common';
import { OperatorPlansController } from './operator-plans.controller';

@Module({ controllers: [OperatorPlansController] })
export class OperatorPlansModule {}
