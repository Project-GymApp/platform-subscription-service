import { UseGuards } from '@nestjs/common';
import { OperatorGuard } from '../guards/operator.guard';

/** The operator credential and nothing else (port 9089). */
export const OperatorOnly = (): MethodDecorator & ClassDecorator => UseGuards(OperatorGuard);
