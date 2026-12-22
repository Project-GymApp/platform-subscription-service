import { timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { jwtVerify } from 'jose';
import type { AppConfig } from '../../config/app-config';
import { Keys } from '../../security/keys.service';
import { ApiError } from '../errors/api-error';
import type { OperatorRequest } from '../interfaces/operator.interface';

const FOREIGN_CLAIMS = ['tenant', 'staff', 'client', 'perms', 'scope'];

@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly keys: Keys,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<OperatorRequest>();
    const authorization = req.header('authorization');
    const credential = req.header('x-operator-credential');
    if ((authorization === undefined) === (credential === undefined)) throw ApiError.unauthorized();
    if (credential !== undefined) {
      if (!this.isServer(credential)) throw ApiError.unauthorized();
      req.operator = { id: null };
    } else {
      req.operator = { id: await this.operatorOf(authorization!) };
    }
    return true;
  }

  private isServer(credential: string): boolean {
    const given = Buffer.from(credential);
    const wanted = Buffer.from(this.config.get('OPERATOR_CREDENTIAL', { infer: true }));
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  private async operatorOf(authorization: string): Promise<string> {
    const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(authorization)?.[1];
    if (!token) throw ApiError.unauthorized();
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys.jwks, {
        algorithms: ['RS256'],
        issuer: 'virtue-auth',
        audience: 'virtue-console',
        typ: 'op+jwt',
        clockTolerance: 10,
        requiredClaims: ['exp', 'sub', 'sid'],
      }));
    } catch {
      throw ApiError.unauthorized();
    }
    const valid = payload.token_use === 'operator' && isUUID(payload.sub, 'loose') && isUUID(payload.sid, 'loose') && !FOREIGN_CLAIMS.some((claim) => claim in payload);
    if (!valid) throw ApiError.unauthorized();
    return payload.sub!.toLowerCase();
  }
}
