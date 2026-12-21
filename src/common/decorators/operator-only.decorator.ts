import { UseGuards } from '@nestjs/common';
import { OperatorGuard } from '../guards/operator.guard';

/** An operator from the console, or the server with its credential (port 9089). */
export const OperatorOnly = (): MethodDecorator & ClassDecorator => UseGuards(OperatorGuard);
