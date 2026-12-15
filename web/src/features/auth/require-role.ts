import { redirect } from '@tanstack/react-router';
import { useSession } from './session';
import { hasAnyRole, type AppRole } from './roles';

/**
 * Route-level usability guard for role-specific screens.
 *
 * This keeps a cashier from landing on the ward board through a stale bookmark
 * or shared URL. The real security boundary remains the server and the local
 * writer role checks; this only hides screens a role cannot use.
 */
export function requireAnyRole(roles: readonly AppRole[]): void {
  const held = useSession.getState().user?.roles ?? [];
  if (!hasAnyRole(held, roles)) {
    throw redirect({ to: '/' });
  }
}
