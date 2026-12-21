import { applyDecorators } from '@nestjs/common';
import { Type, plainToInstance } from 'class-transformer';
import { IsString, IsInt, Max, Min, MinLength, ValidateBy, validateSync } from 'class-validator';
import type { CountrySetting } from './interfaces/country-setting.interface';

/**
 * Every variable validated at start; the service refuses to run on a missing or
 * malformed one. An error names the variable, never its value.
 */
const IsUrl = () =>
  ValidateBy({ name: 'isUrl', validator: { validate: (v) => typeof v === 'string' && URL.canParse(v) } });

const PositiveInt = () => applyDecorators(Type(() => Number), IsInt(), Min(1));
const Port = () => applyDecorators(PositiveInt(), Max(65535));

export class AppConfig {
  // --- Database: subscription_app may SELECT, INSERT, UPDATE - never DELETE.
  @IsUrl() DATABASE_URL!: string;
  @IsUrl() MIGRATION_DATABASE_URL!: string;
  @IsString() @MinLength(1) BROKER_URL!: string;

  // --- Staff sessions and service tokens verified against Auth's key set; this service's own service tokens.
  @IsUrl() AUTH_JWKS_URL!: string;
  @IsUrl() AUTH_TOKEN_URL!: string;
  @IsString() @MinLength(1) PLATFORM_SUBSCRIPTION_KEY_FILE!: string;
  @IsString() @MinLength(1) PLATFORM_SUBSCRIPTION_KEY_ID!: string;

  // --- What this service calls.
  @IsUrl() ORGANIZATION_BASE_URL!: string;
  @IsUrl() PEOPLE_BASE_URL!: string;
  @IsUrl() AUTH_BASE_URL!: string;

  // --- Operator surface: one static credential.
  @IsString() @MinLength(24) OPERATOR_CREDENTIAL!: string;

  // --- Secrets at rest. DELIVERY_ENCRYPTION_KEY: 32 bytes, base64.
  @IsString() @MinLength(44) DELIVERY_ENCRYPTION_KEY!: string;
  @IsString() @MinLength(16) RATE_LIMIT_KEY!: string;

  // --- Sign-up.
  @IsString() @MinLength(1) TERMS_VERSION!: string;
  @IsUrl() TERMS_URL!: string;
  @IsString() @MinLength(1) PRIVACY_VERSION!: string;
  @IsUrl() PRIVACY_URL!: string;
  /** JSON array of { currency, timezone, label }: what the form offers. */
  @IsString() @MinLength(2) COUNTRY_SETTINGS = '[{"currency":"COP","timezone":"America/Bogota","label":"Colombia"}]';
  @IsString() @MinLength(1) OWNER_POSITION = 'Administrador';
  /** Whose `X-Forwarded-For` is believed: Express's `trust proxy`, a comma-separated list of addresses or ranges. */
  @IsString() @MinLength(1) TRUSTED_PROXIES = 'loopback';
  @PositiveInt() SIGNUP_TTL_HOURS = 24;
  @PositiveInt() STEP_TIMEOUT_MS = 5000;
  @PositiveInt() WORKER_POLL_MS = 5000;
  @PositiveInt() STUCK_AFTER_MINUTES = 15;
  @PositiveInt() SIGNUPS_PER_SOURCE_HOUR = 10;
  @PositiveInt() SIGNUPS_PER_EMAIL_HOUR = 3;
  @PositiveInt() RELAY_INTERVAL_MS = 1000;
  @PositiveInt() RECONCILE_INTERVAL_MS = 5000;

  @Port() APP_PORT = 8089;
  @Port() MANAGEMENT_PORT = 8189;
  @Port() OPERATOR_PORT = 9089;
}

const KEYS = new Set(Object.keys(new AppConfig()));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const declared = Object.fromEntries(Object.entries(env).filter(([k]) => KEYS.has(k)));
  const config = plainToInstance(AppConfig, declared, { exposeDefaultValues: true });
  const issues = validateSync(config).map((e) => `${e.property}: ${Object.keys(e.constraints ?? {}).join(', ')}`);
  const ports = [config.APP_PORT, config.MANAGEMENT_PORT, config.OPERATOR_PORT];
  if (new Set(ports).size !== ports.length) issues.push('APP_PORT, MANAGEMENT_PORT, OPERATOR_PORT: ports must differ');
  if (!issues.some((i) => i.startsWith('DELIVERY_ENCRYPTION_KEY')) && Buffer.from(config.DELIVERY_ENCRYPTION_KEY, 'base64').length !== 32) {
    issues.push('DELIVERY_ENCRYPTION_KEY: must be 32 bytes, base64');
  }
  try {
    countrySettings(config);
  } catch {
    issues.push('COUNTRY_SETTINGS: must be a JSON array of { currency, timezone, label }');
  }
  if (issues.length) throw new Error(`Invalid configuration - ${issues.join('; ')}`);
  return config;
}

/** The country settings the sign-up form offers, parsed and shape-checked. */
export function countrySettings(config: Pick<AppConfig, 'COUNTRY_SETTINGS'>): CountrySetting[] {
  const parsed: unknown = JSON.parse(config.COUNTRY_SETTINGS);
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('empty');
  return parsed.map((s: Record<string, unknown>) => {
    if (typeof s.currency !== 'string' || !/^[A-Z]{3}$/.test(s.currency) || typeof s.timezone !== 'string' || typeof s.label !== 'string') {
      throw new Error('shape');
    }
    return { currency: s.currency, timezone: s.timezone, label: s.label };
  });
}
