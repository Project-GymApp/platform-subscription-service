import { Injectable } from '@nestjs/common';
import type { Answer } from './interfaces/answer.interface';
import { PeerCaller } from './peer-caller.service';

@Injectable()
export class AuthClient {
  constructor(private readonly caller: PeerCaller) {}

  createAccess(tenantId: string, staffId: string, email: string, displayName: string): Promise<Answer> {
    return this.caller.send('auth', 'PUT', `/internal/v1/tenants/${tenantId}/owner`, { body: { staffId, email, displayName } });
  }
}
