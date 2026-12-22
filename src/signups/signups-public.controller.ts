import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { publicPlan } from '../subscriptions/subscriptions.mapper';
import { ConfirmSignupDto } from './dto/confirm-signup.dto';
import { CorrectSignupDto } from './dto/correct-signup.dto';
import { SLUG, SignupDto } from './dto/signup.dto';
import { SignupsService } from './signups.service';

@Controller('public/v1')
export class PublicSignupController {
  constructor(
    private readonly signups: SignupsService,
    private readonly limits: RateLimitService,
  ) {}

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

function source(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

