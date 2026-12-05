import { Body, Controller, Get, HttpCode, Module, Param, Post, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import { Trim } from '../common/validators/trim';
import { Limits } from '../ratelimit/limits';
import { publicPlan } from '../subscriptions/view';
import { SignupsService } from './signups';

/**
 * The public sign-up surface (contracts/public-api.md; Constitution v1.5.0, the
 * second public surface). No session, no token, every route rate limited. It
 * reveals nothing about any person and never confirms or denies an email
 * address: a well-formed submit answers the same whoever the address belongs to.
 * The one fact about any gym it discloses is whether a short code is taken.
 */
const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9-]{1,38}[a-zA-Z0-9]$/;

class OwnerDto {
  @Trim() @IsString() @Length(1, 80) firstName!: string;
  @Trim() @IsString() @Length(1, 80) lastName!: string;
  @Trim() @IsEmail() @Length(3, 254) email!: string;
  @Trim() @IsString() @Length(1, 10) documentType!: string;
  @Trim() @IsString() @Length(1, 40) documentNumber!: string;
}

class SignupDto {
  @Trim() @IsString() @Length(1, 120) gymName!: string;
  @Trim() @Matches(SLUG) slug!: string;
  @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsString() @Length(1, 64) timezone!: string;
  @ValidateNested() @Type(() => OwnerDto) owner!: OwnerDto;
  @IsUUID() planId!: string;
  @IsIn(['MONTHLY', 'YEARLY']) period!: 'MONTHLY' | 'YEARLY';
  @IsString() @Length(1, 40) termsVersion!: string;
}

class ConfirmDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{20,128}$/) token!: string;
}

@Controller('public/v1')
export class PublicSignupController {
  constructor(
    private readonly signups: SignupsService,
    private readonly limits: Limits,
  ) {}

  @Get('signup-options')
  async options(@Req() req: Request) {
    this.limits.checkRead(source(req));
    const o = await this.signups.options();
    return { plans: o.plans.map((p) => publicPlan(p)), countrySettings: o.countrySettings, terms: o.terms };
  }

  @Get('slugs/:slug/availability')
  async availability(@Req() req: Request, @Param('slug') slug: string) {
    this.limits.checkRead(source(req));
    // A malformed code is simply not available: no reason, no error shape to probe.
    if (!SLUG.test(slug)) return { available: false };
    return { available: await this.signups.available(slug) };
  }

  @Post('signups')
  @HttpCode(202)
  async submit(@Req() req: Request, @Body() dto: SignupDto) {
    await this.signups.submit(dto, source(req));
    return { status: 'CONFIRMATION_SENT' };
  }

  @Post('signups/confirm')
  @HttpCode(200)
  async confirm(@Req() req: Request, @Body() dto: ConfirmDto) {
    this.limits.checkRead(source(req));
    return { status: await this.signups.confirm(dto.token) };
  }
}

/** The caller's address as the platform sees it. Used only to be hashed for the limits. */
function source(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

@Module({ controllers: [PublicSignupController] })
export class PublicSignupModule {}
