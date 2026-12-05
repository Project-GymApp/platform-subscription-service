import type { SignUp } from '../entities/sign-up.entity';

export type Step = Exclude<SignUp['step'], 'DONE'>;
export type Reason = NonNullable<SignUp['failureReason']>;

/** Setting up, so its owner fields are still there and its step is not DONE. */
export type ClaimedSignup = SignUp & { step: Step };

export type StepOutcome =
  | { kind: 'advanced'; row: ClaimedSignup; done: boolean }
  | { kind: 'failed'; reason: Reason }
  | { kind: 'wait' };
