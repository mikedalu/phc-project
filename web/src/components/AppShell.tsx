import { useEffect, useState, type ReactNode } from 'react';
import { KeyRound, LogOut, Menu, Search, ShieldAlert, X } from 'lucide-react';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { cn } from '@/lib/cn';
import { BrandMark } from '@/components/BrandMark';
import { CommandPalette } from '@/components/CommandPalette';
import { SyncStatusIndicator } from '@/components/SyncStatusIndicator';
import { Button } from '@/components/ui/button';
import { navForRoles, type NavEntry } from '@/features/auth/nav';
import { useSession, signOut } from '@/features/auth/session';
import { graceMillisRemaining, offlinePolicy, writesBlocked } from '@/features/auth/offline';
import { roleLabel } from '@/features/auth/roles';
import { useCommandPalette } from '@/features/ui/commandPalette';
import { HOSPITAL, initials } from '@/lib/branding';

/**
 * The application shell: a fixed light sidebar, a top bar, and a content area.
 *
 * Light chrome throughout — there is no dark sidebar, because a dark sidebar is
 * dark mode wearing a hat, and it fails the glare test in a bright consulting
 * room (docs/03-UI-PATTERNS.md §1.4).
 *
 * ═══ NAVIGATION IS DERIVED, NOT DECLARED ═══
 *
 * The items come from `ROLE_NAV` filtered by the signed-in user's roles. This is
 * a usability decision: it keeps a cashier from clicking into a triage board
 * they cannot use. It is NOT a security boundary — with a replicated client an
 * attacker controls the frontend entirely, which is why every capability is
 * re-checked server-side and why route guards are a second convenience, not the
 * first line.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const roles = useSession((s) => s.user?.roles ?? []);
  const displayName = useSession((s) => s.user?.displayName ?? '');
  const staffNumber = useSession((s) => s.user?.staffNumber ?? '');
  const router = useRouter();
  const openPalette = useCommandPalette((state) => state.openPalette);
  const togglePalette = useCommandPalette((state) => state.togglePalette);
  const closePalette = useCommandPalette((state) => state.closePalette);

  const items = navForRoles(roles);
  const primaryRole = roleLabel(roles[0] ?? '');
  const mustChangePassword = useSession((s) => s.mustChangePassword);

  // The sidebar is hidden below `md`, so small screens get a slide-over drawer
  // with the same navigation rather than a dead end.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const handleSignOut = async () => {
    setMobileNavOpen(false);
    closePalette();
    await signOut();
    // Navigate explicitly: clearing the store does not re-run a route guard that
    // already passed. Without this the shell stays on screen with no session.
    await router.navigate({ to: '/login' });
  };

  // Ctrl/Cmd+K is captured at the window in the CAPTURE phase so a page-level
  // listener (the patient list also traditionally focuses its search box on
  // Ctrl+K) cannot open a second search surface underneath the palette.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopImmediatePropagation();
        togglePalette();
        return;
      }

      if (typing || !event.altKey) return;

      // Role workstations get a one-letter jump. These mirror the shortcut
      // legend on the dashboard; keep both lists in step when adding a screen.
      switch (event.key.toLowerCase()) {
        case 'n':
          void router.navigate({ to: '/patients/new' });
          break;
        case 't':
          void router.navigate({ to: '/queue' });
          break;
        case 'l':
          void router.navigate({ to: '/lab' });
          break;
        case 'd':
          void router.navigate({ to: '/pharmacy' });
          break;
        case 'p':
          void router.navigate({ to: '/billing' });
          break;
        case 'a':
          void router.navigate({ to: '/admin/activity' });
          break;
        default:
          return;
      }

      event.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [router, togglePalette]);

  // A palette or drawer opened on one screen should not survive a navigation
  // triggered by a link elsewhere in the shell.
  useEffect(() => {
    closePalette();
    setMobileNavOpen(false);
  }, [pathname, closePalette]);

  // Drawer dismissal: Escape, plus locking the page behind it while it is open.
  useEffect(() => {
    if (!mobileNavOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };

    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileNavOpen]);

  return (
    <div className="flex min-h-full">
      {/* ── Sidebar (desktop) ───────────────────────────────────── */}
      <aside
        data-print="hide"
        className="sticky top-0 hidden h-screen w-64 shrink-0 border-r border-border/80 bg-surface/85 backdrop-blur-xl md:flex md:flex-col"
      >
        <SidebarPanel
          items={items}
          pathname={pathname}
          displayName={displayName}
          staffNumber={staffNumber}
          roleName={primaryRole}
          onSignOut={() => void handleSignOut()}
        />
      </aside>

      {/* ── Mobile navigation drawer ────────────────────────────── */}
      {mobileNavOpen ? (
        <div data-print="hide" className="fixed inset-0 z-(--z-index-modal-backdrop) md:hidden">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-slate-950/35 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
          />
          <div
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="relative flex h-full w-72 max-w-[85vw] flex-col border-r border-border bg-surface shadow-modal"
          >
            <SidebarPanel
              items={items}
              pathname={pathname}
              displayName={displayName}
              staffNumber={staffNumber}
              roleName={primaryRole}
              onNavigate={() => setMobileNavOpen(false)}
              onSignOut={() => void handleSignOut()}
              onClose={() => setMobileNavOpen(false)}
            />
          </div>
        </div>
      ) : null}

      {/* ── Main column ─────────────────────────────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          data-print="hide"
          className="sticky top-0 z-(--z-index-sticky) flex h-16 items-center justify-between gap-2 border-b border-border/70 bg-surface/80 px-3 backdrop-blur-xl sm:gap-3 sm:px-6"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-navigation"
              className="size-9 shrink-0 px-0 md:hidden"
            >
              <Menu aria-hidden="true" className="size-5" />
            </Button>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight text-text">
                {HOSPITAL.name}
              </p>
              <p className="hidden truncate text-xs text-text-muted sm:block">
                {HOSPITAL.tagline} · {HOSPITAL.systemName}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={openPalette}
              aria-label="Global search (Ctrl K)"
              title="Global search (Ctrl K)"
              className="h-9 gap-2 rounded-lg border-border/80 bg-surface/80 px-2.5 shadow-xs sm:px-3"
            >
              <Search aria-hidden="true" className="size-3.5 text-text-muted" />
              <span className="hidden text-text-muted lg:inline">Search patients…</span>
              <kbd className="hidden rounded-sm border border-border bg-surface-sunken px-1.5 py-0.5 font-mono text-[11px] text-text-muted md:inline">
                Ctrl K
              </kbd>
            </Button>

            <SyncStatusIndicator className="rounded-full px-2.5 py-1 ring-1 ring-inset ring-black/5" />

            <div className="flex items-center gap-2.5 border-l border-border pl-2 sm:pl-3">
              <span className="hidden text-right lg:block">
                <span className="block max-w-40 truncate text-xs font-semibold leading-tight text-text">
                  {displayName}
                </span>
                <span className="block text-[11px] leading-tight text-text-muted">{staffNumber}</span>
              </span>
              <span
                className="grid size-9 place-items-center rounded-full bg-linear-to-br from-spring-700 to-spring-900 text-xs font-semibold text-white shadow-sm ring-2 ring-surface"
                title={displayName ? `${displayName} · ${primaryRole}` : undefined}
              >
                <span aria-hidden="true">{initials(displayName)}</span>
                <span className="sr-only">
                  Signed in as {displayName || 'staff'}
                  {primaryRole ? `, ${primaryRole}` : ''}
                </span>
              </span>
            </div>
          </div>
        </header>

        {mustChangePassword ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2.5 text-sm text-warning-fg sm:px-6"
          >
            <span className="flex items-center gap-2">
              <KeyRound aria-hidden="true" className="size-4 shrink-0" />
              You are signed in with a temporary password.
            </span>
            <Link to="/change-password" className="font-medium underline underline-offset-2">
              Change it now
            </Link>
          </div>
        ) : null}

        <GraceBanner />

        <main className="mx-auto w-full max-w-[1600px] flex-1 px-3 pb-10 pt-5 sm:px-6 sm:pt-6 lg:px-8">
          {children}
        </main>
      </div>

      <CommandPalette />
    </div>
  );
}

/**
 * The sidebar's contents, shared by the fixed desktop rail and the mobile
 * drawer so the two can never drift apart.
 */
function SidebarPanel({
  items,
  pathname,
  displayName,
  staffNumber,
  roleName,
  onNavigate,
  onSignOut,
  onClose,
}: {
  items: NavEntry[];
  pathname: string;
  displayName: string;
  staffNumber: string;
  roleName: string;
  onNavigate?: () => void;
  onSignOut: () => void;
  onClose?: () => void;
}) {
  return (
    <>
      <div className="flex h-16 items-center gap-3 px-4">
        <BrandMark className="size-9" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold leading-tight tracking-tight text-text">
            {HOSPITAL.name}
          </p>
          <p className="truncate text-[11px] leading-tight text-text-muted">{HOSPITAL.tagline}</p>
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="grid size-9 shrink-0 place-items-center rounded-md text-text-muted transition-colors duration-100 hover:bg-surface-sunken hover:text-text"
          >
            <X aria-hidden="true" className="size-5" />
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-1 pt-2">
        <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-text-muted">
          Workspace
        </p>
        <nav className="space-y-0.5" aria-label="Main">
          {items.map(({ to, label, icon: Icon }) => {
            const active = to === '/' ? pathname === '/' : pathname.startsWith(to);
            return (
              <Link
                key={to}
                to={to}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'group relative flex items-center gap-2.5 rounded-md px-3 py-2 text-sm',
                  'transition-colors duration-100 ease-standard',
                  active
                    ? 'bg-primary-soft/80 font-semibold text-primary-fg shadow-xs ring-1 ring-primary-200/70'
                    : 'font-medium text-text-subtle hover:bg-surface-sunken hover:text-text',
                )}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary"
                  />
                ) : null}
                <Icon
                  aria-hidden="true"
                  className={cn(
                    'size-4 shrink-0 transition-colors duration-100',
                    active ? 'text-primary-700' : 'text-grey-400 group-hover:text-text-subtle',
                  )}
                />
                {label}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="mt-auto border-t border-border/80 p-3">
        <div className="rounded-lg border border-border/80 bg-surface-sunken/60 p-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-linear-to-br from-spring-700 to-spring-900 text-xs font-semibold text-white">
              {initials(displayName)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-tight text-text">{displayName}</p>
              <p className="truncate text-[11px] leading-tight text-text-muted">
                {staffNumber}
                {roleName ? ` · ${roleName}` : ''}
              </p>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-1 border-t border-border/70 pt-2">
            <Link
              to="/change-password"
              onClick={onNavigate}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-xs font-medium text-text-muted transition-colors duration-100 hover:bg-surface hover:text-text"
            >
              <KeyRound aria-hidden="true" className="size-3.5" />
              Password
            </Link>
            <Button
              variant="ghost"
              size="sm"
              onClick={onSignOut}
              className="h-7 flex-1 rounded-sm px-2 text-xs"
            >
              <LogOut aria-hidden="true" className="size-3.5" />
              Sign out
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * Warns before, and blocks after, the offline window closes.
 *
 * The deadline is server-issued, so a device whose clock was rolled back only
 * sees this EARLIER than reality, never later. Two distinct messages because the
 * two states call for different behaviour: "two days left" is a nudge, "expired"
 * is an instruction.
 */
function GraceBanner() {
  const offlineGraceExpiresAt = useSession((s) => s.offlineGraceExpiresAt);
  const [, tick] = useState(0);

  // Re-render once a minute: the deadline passes while the tab sits open, and a
  // banner that only updates on the next navigation is a banner that lies.
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!offlineGraceExpiresAt) return null;

  const remaining = graceMillisRemaining();
  const days = remaining / 86_400_000;

  // Above a day left there is nothing useful to say.
  if (days > 1) return null;

  const expired = remaining <= 0;
  const blocked = writesBlocked();

  if (expired) {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2.5 text-sm text-danger-fg sm:px-6"
      >
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          {blocked
            ? 'Offline access has expired. Records are readable, but new entries are blocked. Connect this device to the internet and sign in again.'
            : `Offline access has expired. This deployment is set to ${offlinePolicy()}, so new entries are still allowed — connect and sign in to clear this warning.`}
        </span>
      </div>
    );
  }

  const hours = Math.max(1, Math.round(remaining / 3_600_000));

  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2.5 text-sm text-warning-fg sm:px-6"
    >
      <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        This device has {hours < 24 ? `${hours} hour${hours === 1 ? '' : 's'}` : 'one day'} of
        offline access left. Connect it to the internet and sign in to renew.
      </span>
    </div>
  );
}
