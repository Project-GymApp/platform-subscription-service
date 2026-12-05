import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { DatabaseModule } from '../database/database.module';
import { ObservabilityModule } from '../observability/observability.module';
import { Broker } from './broker';
import { OutboxCipher } from './outbox-cipher.service';
import { OutboxService } from './outbox.service';
import { Relay } from './relay';

/** The broker connection, the outbox cipher and the relay, once per process; stopped before the pool closes. */
@Module({
  imports: [ObservabilityModule, DatabaseModule],
  providers: [
    {
      provide: Broker,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => new Broker(config.get('BROKER_URL', { infer: true })),
    },
    {
      provide: OutboxCipher,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => new OutboxCipher(config.get('DELIVERY_ENCRYPTION_KEY', { infer: true })),
    },
    OutboxService,
    Relay,
  ],
  exports: [Broker, OutboxService, Relay],
})
export class MessagingModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly broker: Broker,
    private readonly relay: Relay,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.broker.start();
    this.relay.start(this.config.get('RELAY_INTERVAL_MS', { infer: true }));
  }

  async onModuleDestroy(): Promise<void> {
    this.relay.stop();
    await this.broker.stop();
  }
}
