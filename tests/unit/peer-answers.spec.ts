import { CreatedGymDto } from '../../src/clients/dto/created-gym.dto';
import { CreatedOwnerDto } from '../../src/clients/dto/created-owner.dto';
import { ServiceTokenDto } from '../../src/clients/dto/service-token.dto';
import { SlugCheckDto } from '../../src/clients/dto/slug-check.dto';
import { problemSlug } from '../../src/clients/http';
import { parseAs } from '../../src/common/validation/parse-as';

/** Peer answers are read through their DTOs (011 FR-015); a malformed one never reads as success. */
describe('peer answers', () => {
  it('reads well-formed answers', () => {
    expect(parseAs(CreatedGymDto, { tenantId: 't-1', extra: 1 }).tenantId).toBe('t-1');
    expect(parseAs(CreatedOwnerDto, { staffId: 's-1' }).staffId).toBe('s-1');
    expect(parseAs(SlugCheckDto, { usable: true }).usable).toBe(true);
    expect(parseAs(ServiceTokenDto, { access_token: 'x', expires_in: 300 }).expires_in).toBe(300);
  });

  it('refuses malformed ones', () => {
    expect(() => parseAs(CreatedGymDto, {})).toThrow();
    expect(() => parseAs(CreatedOwnerDto, { staffId: 7 })).toThrow();
    expect(() => parseAs(SlugCheckDto, { usable: 'true' })).toThrow();
    expect(() => parseAs(ServiceTokenDto, { access_token: 'x', expires_in: '300' })).toThrow();
  });

  it('takes the problem slug only from a string type', () => {
    expect(problemSlug({ type: 'https://virtue.app/errors/subscription-missing' })).toBe('subscription-missing');
    expect(problemSlug({ type: 42 })).toBeUndefined();
    expect(problemSlug({})).toBeUndefined();
  });
});
