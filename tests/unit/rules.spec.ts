import { loadConfig, countrySettings } from '../../src/config/app-config';
import { nameKey } from '../../src/plans/plans.service';
import { slugKey } from '../../src/signups/signups.service';

const ENV = {
  DATABASE_URL: 'postgres://a:b@localhost:1/x',
  MIGRATION_DATABASE_URL: 'postgres://a:b@localhost:1/x',
  BROKER_URL: 'amqp://localhost',
  AUTH_JWKS_URL: 'http://localhost/jwks',
  AUTH_TOKEN_URL: 'http://localhost/token',
  PLATFORM_SUBSCRIPTION_KEY_FILE: 'k.pem',
  PLATFORM_SUBSCRIPTION_KEY_ID: 'k1',
  ORGANIZATION_BASE_URL: 'http://localhost:1',
  PEOPLE_BASE_URL: 'http://localhost:2',
  AUTH_BASE_URL: 'http://localhost:3',
  OPERATOR_CREDENTIAL: 'x'.repeat(24),
  DELIVERY_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  RATE_LIMIT_KEY: 'k'.repeat(16),
  TERMS_VERSION: '1',
  TERMS_URL: 'https://t.example',
  PRIVACY_VERSION: '1',
  PRIVACY_URL: 'https://p.example',
};

describe('plan and slug keys', () => {
  it('ignore case and spacing', () => {
    expect(nameKey('  Básico   PLUS ')).toBe('básico plus');
    expect(slugKey('Norte')).toBe(slugKey('norte'));
  });
});

describe('configuration', () => {
  it('accepts a complete environment', () => {
    expect(loadConfig(ENV).APP_PORT).toBe(8089);
    expect(countrySettings(loadConfig(ENV))[0].currency).toBe('COP');
  });

  it('names the missing variable, never a value', () => {
    expect(() => loadConfig({ ...ENV, OPERATOR_CREDENTIAL: undefined })).toThrow(/OPERATOR_CREDENTIAL/);
    expect(() => loadConfig({ ...ENV, DELIVERY_ENCRYPTION_KEY: Buffer.alloc(8).toString('base64') + 'x'.repeat(40) })).toThrow(/DELIVERY_ENCRYPTION_KEY/);
  });

  it('refuses equal ports and a bad country list', () => {
    expect(() => loadConfig({ ...ENV, OPERATOR_PORT: '8089' })).toThrow(/ports must differ/);
    expect(() => loadConfig({ ...ENV, COUNTRY_SETTINGS: '[{"x":1}]' })).toThrow(/COUNTRY_SETTINGS/);
  });
});
