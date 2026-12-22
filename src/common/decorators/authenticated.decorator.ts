import { UseGuards } from '@nestjs/common';
import { SessionGuard } from '../guards/session.guard';

export function Authenticated(): MethodDecorator & ClassDecorator {
  return UseGuards(SessionGuard);
}
