import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ObservabilityModule } from '../observability/observability.module';
import { AuthClient } from './auth.client';
import { OrganizationClient } from './organization.client';
import { PeerCaller } from './peer-caller.service';
import { PeopleClient } from './people.client';
import { ServiceTokenClient } from './service-token.client';

/** Clients of peer services, built once in the core. */
@Module({
  imports: [HttpModule, ObservabilityModule],
  providers: [ServiceTokenClient, PeerCaller, OrganizationClient, PeopleClient, AuthClient],
  exports: [OrganizationClient, PeopleClient, AuthClient],
})
export class ClientsModule {}
