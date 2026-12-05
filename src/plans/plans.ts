import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { type Tx, asSystem } from '../database/db';

/**
 * Virtue's plan catalog (FR-009-FR-011). Plans belong to no gym, so they are
 * read and written outside any gym's context; only the operator surface writes
 * them (FR-020). Never deleted: withdrawn, and offered again.
 */
export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly monthlyPrice: string;
  readonly yearlyPrice: string;
  readonly currency: string;
  readonly entitlements: Record<string, unknown>;
  readonly status: 'OFFERED' | 'WITHDRAWN';
}

interface PlanRow {
  id: string;
  name: string;
  description: string;
  monthly_price: string;
  yearly_price: string;
  currency: string;
  entitlements: Record<string, unknown>;
  status: 'OFFERED' | 'WITHDRAWN';
}

const COLUMNS = 'id, name, description, monthly_price, yearly_price, currency, entitlements, status';

export function toPlan(r: PlanRow): Plan {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    monthlyPrice: r.monthly_price,
    yearlyPrice: r.yearly_price,
    currency: r.currency,
    entitlements: r.entitlements,
    status: r.status,
  };
}

export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

export interface NewPlan {
  readonly name: string;
  readonly description?: string;
  readonly monthlyPrice: string;
  readonly yearlyPrice: string;
  readonly currency: string;
}

export interface PlanPatch {
  readonly description?: string;
  readonly monthlyPrice?: string;
  readonly yearlyPrice?: string;
  readonly currency?: string;
  readonly entitlements?: Record<string, unknown>;
}

@Injectable()
export class PlansService {
  async create(input: NewPlan): Promise<Plan> {
    const name = input.name.trim();
    try {
      return await asSystem(async (tx) => {
        const { rows } = await tx.query<PlanRow>(
          `INSERT INTO plans (id, name, name_key, description, monthly_price, yearly_price, currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
          [randomUUID(), name, nameKey(name), input.description ?? '', input.monthlyPrice, input.yearlyPrice, input.currency],
        );
        return toPlan(rows[0]);
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw ApiError.conflict('plan-name-taken', 'A plan with that name already exists');
      throw err;
    }
  }

  async update(id: string, patch: PlanPatch): Promise<Plan> {
    return asSystem(async (tx) => {
      const { rows } = await tx.query<PlanRow>(
        `UPDATE plans SET
            description   = COALESCE($2, description),
            monthly_price = COALESCE($3, monthly_price),
            yearly_price  = COALESCE($4, yearly_price),
            currency      = COALESCE($5, currency),
            entitlements  = COALESCE($6::jsonb, entitlements),
            updated_at    = now()
          WHERE id = $1 RETURNING ${COLUMNS}`,
        [
          id,
          patch.description ?? null,
          patch.monthlyPrice ?? null,
          patch.yearlyPrice ?? null,
          patch.currency ?? null,
          patch.entitlements === undefined ? null : JSON.stringify(patch.entitlements),
        ],
      );
      if (!rows[0]) throw ApiError.notFound();
      return toPlan(rows[0]);
    });
  }

  async setStatus(id: string, status: 'OFFERED' | 'WITHDRAWN'): Promise<Plan> {
    return asSystem(async (tx) => {
      const { rows } = await tx.query<PlanRow>(
        `UPDATE plans SET status = $2, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, status],
      );
      if (!rows[0]) throw ApiError.notFound();
      return toPlan(rows[0]);
    });
  }

  async get(id: string): Promise<Plan | undefined> {
    return asSystem((tx) => this.getIn(tx, id));
  }

  async getIn(tx: Tx, id: string): Promise<Plan | undefined> {
    const { rows } = await tx.query<PlanRow>(`SELECT ${COLUMNS} FROM plans WHERE id = $1`, [id]);
    return rows[0] ? toPlan(rows[0]) : undefined;
  }

  async list(): Promise<Plan[]> {
    return asSystem(async (tx) => (await tx.query<PlanRow>(`SELECT ${COLUMNS} FROM plans ORDER BY name_key`)).rows.map(toPlan));
  }

  async offered(): Promise<Plan[]> {
    return asSystem(async (tx) =>
      (await tx.query<PlanRow>(`SELECT ${COLUMNS} FROM plans WHERE status = 'OFFERED' ORDER BY monthly_price, name_key`)).rows.map(toPlan),
    );
  }
}
