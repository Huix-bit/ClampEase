/**
 * Staff password rules for invitation acceptance and recovery.
 *
 * Supabase Auth hashes passwords with bcrypt, which only uses the first 72 bytes,
 * and rejects anything longer, so the limit is enforced in bytes, not characters.
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 72;

export function newPasswordProblem(password: string, confirmation: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return `Use no more than ${MAX_PASSWORD_BYTES} bytes (about ${MAX_PASSWORD_BYTES} plain characters).`;
  }
  if (password !== confirmation) {
    return "The passwords do not match.";
  }
  return null;
}
