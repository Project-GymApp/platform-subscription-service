import { type ExecutionContext, createParamDecorator } from '@nestjs/common';
import type { Operator, OperatorRequest } from '../interfaces/operator.interface';

/** Who acts for Virtue, as `OperatorGuard` established it. */
export const CurrentOperator = createParamDecorator((_: unknown, context: ExecutionContext): Operator => context.switchToHttp().getRequest<OperatorRequest>().operator);
