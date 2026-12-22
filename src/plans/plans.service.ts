import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In } from 'typeorm';
import { pgCode } from '../common/errors/pg-code';
import { ApiError } from '../common/errors/api-error';
import type { Operator } from '../common/interfaces/operator.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { OperatorActionView } from '../operators/interfaces/operator-action-view.interface';
import { actionsOn, recordAction } from '../operators/operator-actions';
import { Subscription } from '../subscriptions/entities/subscription.entity';
import type { CreatePlanDto } from './dto/create-plan.dto';
import type { PatchPlanDto } from './dto/patch-plan.dto';
import { Plan } from './entities/plan.entity';
import type { OperatorPlanView } from './interfaces/operator-plan-view.interface';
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

const toOperatorPlan = (p: Plan, gyms: number): OperatorPlanView => ({ ...toPlan(p), version: p.version, gyms, updatedAt: p.updatedAt.toISOString() });

const activeOn = (planId: string) => ({ planId, state: 'ACTIVE' as const });

async function forOperator(em: EntityManager, id: string): Promise<OperatorPlanView> {
  const plan = await em.findOneBy(Plan, { id });
  if (!plan) throw ApiError.notFound();
  return toOperatorPlan(plan, await em.countBy(Subscription, activeOn(id)));
}

const EDITABLE = ['description', 'monthlyPrice', 'yearlyPrice', 'currency', 'entitlements'] as const;

/** As the column keeps it: "50000" and "50000.00" are one price. */
const cents = (price: string): string => {
  const [units, decimals = ''] = price.split('.');
  return `${BigInt(units)}.${decimals.padEnd(2, '0')}`;
};

/** What Organization accepts as a list of gyms to search in. */
const MAX_TENANTS = 5000;

export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Virtue's plan catalog. Plans belong to no gym, so they are
 * read and written outside any gym's context; only the operator surface writes
 * them, reading across gyms to say how many are on each. Never deleted:
 * withdrawn, and offered again.
 */
@Injectable()
export class PlansService {
  constructor(private readonly transaction: TenantTransaction) {}

  async create(input: CreatePlanDto, operator: Operator): Promise<OperatorPlanView> {
    const name = input.name.trim();
    const id = randomUUID();
    try {
      return await this.transaction.platform(async (em) => {
        await em.insert(Plan, {
          id,
          name,
          nameKey: nameKey(name),
          description: input.description ?? '',
          monthlyPrice: input.monthlyPrice,
          yearlyPrice: input.yearlyPrice,
          currency: input.currency,
        });
        await recordAction(em, operator, { subjectType: 'PLAN', subjectId: id, kind: 'CREATED' });
        return forOperator(em, id);
      });
    } catch (err) {
      if (pgCode(err) === '23505') throw ApiError.conflict('plan-name-taken', 'A plan with that name already exists');
      throw err;
    }
  }

  /** Absent (or null) fields keep their value; the name is not patched. */
  update(id: string, patch: PatchPlanDto, version: number, operator: Operator): Promise<OperatorPlanView> {
    return this.change(id, version, operator, 'EDITED', (plan) => {
      if (patch.description != null) plan.description = patch.description;
      if (patch.monthlyPrice != null) plan.monthlyPrice = cents(patch.monthlyPrice);
      if (patch.yearlyPrice != null) plan.yearlyPrice = cents(patch.yearlyPrice);
      if (patch.currency != null) plan.currency = patch.currency;
      if (patch.entitlements != null) plan.entitlements = patch.entitlements;
    });
  }

  setStatus(id: string, status: Plan['status'], version: number, operator: Operator): Promise<OperatorPlanView> {
    return this.change(id, version, operator, status, (plan) => void (plan.status = status));
  }

  async getForOperator(id: string): Promise<OperatorPlanView> {
    return this.transaction.platform((em) => forOperator(em, id));
  }

  async listForOperator(): Promise<OperatorPlanView[]> {
    return this.transaction.platform(async (em) => {
      const counts = await em
        .createQueryBuilder(Subscription, 's')
        .select('s.planId', 'plan')
        .addSelect('count(*)::int', 'gyms')
        .where("s.state = 'ACTIVE'")
        .groupBy('s.planId')
        .getRawMany<{ plan: string; gyms: number }>();
      const gyms = new Map(counts.map((c) => [c.plan, c.gyms]));
      return (await em.find(Plan, { order: { nameKey: 'ASC' } })).map((p) => toOperatorPlan(p, gyms.get(p.id) ?? 0));
    });
  }

  async actions(id: string): Promise<OperatorActionView[]> {
    return this.transaction.system(async (em) => {
      if (!(await em.existsBy(Plan, { id }))) throw ApiError.notFound();
      return actionsOn(em, id);
    });
  }

  /** The gyms `gyms` counts, for the console's filter by plan. */
  async tenants(id: string): Promise<{ tenantIds: string[]; truncated: boolean }> {
    return this.transaction.platform(async (em) => {
      if (!(await em.existsBy(Plan, { id }))) throw ApiError.notFound();
      const rows = await em.find(Subscription, { select: { tenantId: true }, where: activeOn(id), order: { tenantId: 'ASC' }, take: MAX_TENANTS + 1 });
      return { tenantIds: rows.slice(0, MAX_TENANTS).map((r) => r.tenantId), truncated: rows.length > MAX_TENANTS };
    });
  }

  async get(id: string): Promise<PlanView | undefined> {
    return this.transaction.system((em) => this.getIn(em, id));
  }

  async getIn(em: EntityManager, id: string): Promise<PlanView | undefined> {
    const plan = await em.findOneBy(Plan, { id });
    return plan ? toPlan(plan) : undefined;
  }

  /** Names of the plans asked for, withdrawn ones included. */
  async namesIn(em: EntityManager, ids: Array<string | null>): Promise<Map<string, string>> {
    const plans = await em.find(Plan, { select: { id: true, name: true }, where: { id: In([...new Set(ids.filter((id) => id !== null))]) } });
    return new Map(plans.map((p) => [p.id, p.name]));
  }

  async offered(): Promise<PlanView[]> {
    return this.transaction.system(async (em) =>
      (await em.find(Plan, { where: { status: 'OFFERED' }, order: { monthlyPrice: 'ASC', nameKey: 'ASC' } })).map(toPlan),
    );
  }

  /**
   * One change at a time for each plan, against the version its author read, with its record beside it.
   * What leaves the plan as it was is no change: same version, nothing recorded.
   */
  private change(id: string, version: number, operator: Operator, kind: 'EDITED' | Plan['status'], apply: (plan: Plan) => void): Promise<OperatorPlanView> {
    return this.transaction.platform(async (em) => {
      const plan = await em.findOne(Plan, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!plan) throw ApiError.notFound();
      if (plan.version !== version) throw ApiError.preconditionFailed();
      const before = { ...plan };
      apply(plan);
      const changed = EDITABLE.filter((field) => !isDeepStrictEqual(plan[field], before[field]));
      if (changed.length === 0 && plan.status === before.status) return forOperator(em, id);
      const values = (from: Plan) => Object.fromEntries(changed.map((field) => [field, from[field]]));
      await em.save(Plan, { ...plan, version: version + 1, updatedAt: new Date() });
      await recordAction(em, operator, { subjectType: 'PLAN', subjectId: id, kind, detail: kind === 'EDITED' ? { before: values(before), after: values(plan) } : {} });
      return forOperator(em, id);
    });
  }
}
