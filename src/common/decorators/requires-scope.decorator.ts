import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { ServiceTokenGuard } from '../guards/service-token.guard';

export const SCOPE = 'virtue:scope';

export const RequiresScope = (scope: string): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(SCOPE, scope), UseGuards(ServiceTokenGuard));
