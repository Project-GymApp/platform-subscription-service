import { UseGuards } from '@nestjs/common';
import { SessionGuard } from '../guards/session.guard';

/**
 * A valid staff session, nothing more. The route then decides, figure by
 * figure, with `src/security/permissions.ts` (research R-505): a dashboard
 * omits what the session may not see rather than refusing the screen.
 */
export function Authenticated(): MethodDecorator & ClassDecorator {
  return UseGuards(SessionGuard);
}
