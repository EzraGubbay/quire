import { UserFacingError } from '@/lib/user-error';

/** Why a credential was refused. The message is shown to the user, so it never carries a secret or a `cause`. */
export class CredentialError extends UserFacingError {
  override name = 'CredentialError';
}
