import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { publicPlan } from '../subscriptions/subscriptions.mapper';
import { ConfirmSignupDto } from './dto/confirm-signup.dto';
import { CorrectSignupDto } from './dto/correct-signup.dto';
import { SLUG, SignupDto } from './dto/signup.dto';
import { SignupsService } from './signups.service';

/**
 * The public sign-up surface. No session, no token, every route rate limited. It
 * reveals nothing about any person and never confirms or denies an email
 * address: a well-formed submit answers the same whoever the address belongs to.
 * The one fact about any gym it discloses is whether a short code is taken.
 */
@Controller('public/v1')
export class PublicSignupController {
  constructor(
    private readonly signups: SignupsService,
    private readonly limits: RateLimitService,
  ) {}

  // The site shows what is on offer now, never a copy a browser kept.
  @Get('signup-options')
  @Header('Cache-Control', 'no-store')
  async options(@Req() req: Request) {
    this.limits.checkRead(source(req));
    const o = await this.signups.options();
    return { plans: o.plans.map((p) => publicPlan(p)), countrySettings: o.countrySettings, terms: o.terms, privacy: o.privacy };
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
    return { status: 'CONFIRMATION_SENT', ...(await this.signups.submit(dto, source(req))) };
  }

  @Post('signups/correction')
  @HttpCode(202)
  async correct(@Req() req: Request, @Body() dto: CorrectSignupDto) {
    this.limits.checkRead(source(req));
    return { status: 'CONFIRMATION_SENT', ...(await this.signups.correct(dto.correction, dto.email, source(req))) };
  }

  /** A POST so that the token never travels in an address. */
  @Post('signups/state')
  @HttpCode(200)
  state(@Req() req: Request, @Body() dto: ConfirmSignupDto) {
    this.limits.checkRead(source(req));
    return this.signups.state(dto.token);
  }

  @Post('signups/confirm')
  @HttpCode(200)
  async confirm(@Req() req: Request, @Body() dto: ConfirmSignupDto) {
    this.limits.checkRead(source(req));
    return { status: await this.signups.confirm(dto.token) };
  }
}

/** The caller's address as the platform sees it. Used only to be hashed for the limits. */
function source(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

