import type { ValueTransformer } from 'typeorm';

/**
 * `numeric` arrives from the driver as a string; the service has always read it
 * with `Number(...)` (research R-704). Written back as given.
 */
export const numericTransformer: ValueTransformer = {
  to: (value: number | null | undefined) => value,
  from: (value: string | null) => (value === null ? null : Number(value)),
};
