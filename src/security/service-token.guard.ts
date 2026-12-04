import { type CanActivate, type ExecutionContext, Injectable, SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { jwtVerify } from 'jose';
import { ApiError } from '../common/error.filter';
import { Keys } from './keys';

/**
 * A C21 service token (001 service-tokens.md, *Verifying it*): RS256 against
 * Auth's key set, `iss virtue-auth`, `typ svc+jwt`, `token_use service`,
 * `aud platform-subscription`, not expired (30 s skew) - any failure `401`;
 * then the contract's scope - `403`. The token names no gym: the gym is in the
 * path, trusted because the caller is authenticated for this contract.
 */
export const AUDIENCE = 'platform-subscription';
const SCOPE = 'virtue:scope';

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    private readonly keys: Keys,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '')?.[1];
    if (!token) throw ApiError.unauthorized();
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys.jwks, {
        algorithms: ['RS256'],
        issuer: 'virtue-auth',
        audience: AUDIENCE,
        typ: 'svc+jwt',
        clockTolerance: 30,
        requiredClaims: ['exp'],
      }));
    } catch {
      throw ApiError.unauthorized();
    }
    if (payload.token_use !== 'service') throw ApiError.unauthorized();
    const needed = this.reflector.getAllAndOverride<string | undefined>(SCOPE, [context.getHandler(), context.getClass()]);
    const held = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (!needed || !held.includes(needed)) throw ApiError.forbidden();
    return true;
  }
}

/** A service token holding `scope`. */
export const RequiresScope = (scope: string): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(SCOPE, scope), UseGuards(ServiceTokenGuard));
