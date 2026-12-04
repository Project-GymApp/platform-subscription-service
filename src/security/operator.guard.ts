import { timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Injectable, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { ApiError } from '../common/error.filter';
import type { AppConfig } from '../config/app-config';

/**
 * Virtue's own surface (port 9089): the static operator credential, compared
 * in constant time, and NOTHING else. A request carrying an Authorization
 * header is refused whatever it holds - a staff session never reaches this
 * port's routes (as 002 FR-052).
 */
@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.header('authorization') !== undefined) throw ApiError.unauthorized();
    const given = Buffer.from(req.header('x-operator-credential') ?? '');
    const wanted = Buffer.from(this.config.get('OPERATOR_CREDENTIAL', { infer: true }));
    // Equal lengths first: timingSafeEqual throws on unequal ones.
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw ApiError.unauthorized();
    return true;
  }
}

export const OperatorOnly = (): MethodDecorator & ClassDecorator => UseGuards(OperatorGuard);
