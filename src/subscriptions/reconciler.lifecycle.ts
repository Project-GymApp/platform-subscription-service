import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { Reconciler } from './subscription.reconciler';

/** Starts the reconciler with the process and stops it before the pool closes. */
@Injectable()
export class ReconcilerLifecycle implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly reconciler: Reconciler,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.reconciler.start(this.config.get('RECONCILE_INTERVAL_MS', { infer: true }));
  }

  onModuleDestroy(): void {
    this.reconciler.stop();
  }
}
