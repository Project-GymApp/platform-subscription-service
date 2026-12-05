import { Injectable } from '@nestjs/common';
import type { Answer } from './interfaces/answer.interface';
import type { NewOwner } from './interfaces/new-owner.interface';
import { PeerCaller } from './peer-caller.service';

/** Calls to People (C31). */
@Injectable()
export class PeopleClient {
  constructor(private readonly caller: PeerCaller) {}

  /** C31, people:owner-create */
  createOwner(signupId: string, tenantId: string, owner: NewOwner): Promise<Answer> {
    return this.caller.send('people', 'POST', `/internal/v1/tenants/${tenantId}/owner`, {
      key: `signup:${signupId}:owner`,
      tenantId,
      body: { ...owner, phone: null },
    });
  }
}
