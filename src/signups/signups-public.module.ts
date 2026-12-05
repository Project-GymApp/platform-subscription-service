import { Module } from '@nestjs/common';
import { PublicSignupController } from './signups-public.controller';

@Module({ controllers: [PublicSignupController] })
export class PublicSignupModule {}
