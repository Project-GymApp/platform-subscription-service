import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { pgCode } from '../common/errors/pg-code';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type { PatchPlanDto } from './dto/patch-plan.dto';
import { Plan } from './entities/plan.entity';
import type { PlanView } from './interfaces/plan-view.interface';

function toPlan(p: Plan): PlanView {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    monthlyPrice: p.monthlyPrice,
    yearlyPrice: p.yearlyPrice,
    currency: p.currency,
    entitlements: p.entitlements,
    status: p.status,
  };
}

export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Virtue's plan catalog (FR-009-FR-011). Plans belong to no gym, so they are
 * read and written outside any gym's context; only the operator surface writes
 * them (FR-020). Never deleted: withdrawn, and offered again.
 */
@Injectable()
export class PlansService {
  constructor(private readonly transaction: TenantTransaction) {}

  async create(input: CreatePlanDto): Promise<PlanView> {
    const name = input.name.trim();
    const id = randomUUID();
    try {
      return await this.transaction.system(async (em) => {
        await em.insert(Plan, {
          id,
          name,
          nameKey: nameKey(name),
          description: input.description ?? '',
          monthlyPrice: input.monthlyPrice,
          yearlyPrice: input.yearlyPrice,
          currency: input.currency,
        });
        return toPlan(await em.findOneByOrFail(Plan, { id }));
      });
    } catch (err) {
      if (pgCode(err) === '23505') throw ApiError.conflict('plan-name-taken', 'A plan with that name already exists');
      throw err;
    }
  }

  /** Absent (or null) fields keep their value; the name is not patched. */
  async update(id: string, patch: PatchPlanDto): Promise<PlanView> {
    const set: QueryDeepPartialEntity<Plan> = { updatedAt: () => 'now()' };
    if (patch.description != null) set.description = patch.description;
    if (patch.monthlyPrice != null) set.monthlyPrice = patch.monthlyPrice;
    if (patch.yearlyPrice != null) set.yearlyPrice = patch.yearlyPrice;
    if (patch.currency != null) set.currency = patch.currency;
    if (patch.entitlements != null) set.entitlements = patch.entitlements as QueryDeepPartialEntity<Record<string, unknown>>;
    return this.change(id, set);
  }

  async setStatus(id: string, status: 'OFFERED' | 'WITHDRAWN'): Promise<PlanView> {
    return this.change(id, { status, updatedAt: () => 'now()' });
  }

  async get(id: string): Promise<PlanView | undefined> {
    return this.transaction.system((em) => this.getIn(em, id));
  }

  async getIn(em: EntityManager, id: string): Promise<PlanView | undefined> {
    const plan = await em.findOneBy(Plan, { id });
    return plan ? toPlan(plan) : undefined;
  }

  async list(): Promise<PlanView[]> {
    return this.transaction.system(async (em) => (await em.find(Plan, { order: { nameKey: 'ASC' } })).map(toPlan));
  }

  async offered(): Promise<PlanView[]> {
    return this.transaction.system(async (em) =>
      (await em.find(Plan, { where: { status: 'OFFERED' }, order: { monthlyPrice: 'ASC', nameKey: 'ASC' } })).map(toPlan),
    );
  }

  private async change(id: string, set: QueryDeepPartialEntity<Plan>): Promise<PlanView> {
    return this.transaction.system(async (em) => {
      const { affected } = await em.update(Plan, { id }, set);
      if (!affected) throw ApiError.notFound();
      return toPlan(await em.findOneByOrFail(Plan, { id }));
    });
  }
}
