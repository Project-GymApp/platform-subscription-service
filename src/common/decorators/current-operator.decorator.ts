import { type ExecutionContext, createParamDecorator } from '@nestjs/common';
import type { Operator, OperatorRequest } from '../interfaces/operator.interface';

export const CurrentOperator = createParamDecorator((_: unknown, context: ExecutionContext): Operator => context.switchToHttp().getRequest<OperatorRequest>().operator);
