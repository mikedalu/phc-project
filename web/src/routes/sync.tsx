import { useState } from 'react';
import { createRoute, Link } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Route as rootRoute } from '@/routes/__root';
import { db } from '@/db';
import { Button } from '@/components/ui/button';
import { requestSync } from '@/sync/engine';
import { retryFailedOperations } from '@/sync/pusher';
import { useSyncState } from '@/sync/status';
import { useOnline } from '@/sync/status';

/**
 * Sync status.
 *
 * Written for the person using it, not for the person who built it. Every line
 * answers "is my work safe?" and nothing on the page mentions sprints, buffers or
 * queues as if the reader knows what those are.
 */
function SyncPage() {
  const online = useOnline();
  const { status, pendingCount, conflictCount, lastError } = useSyncState();
  const failedCount = useLiveQuery(
    () => db.outbox.where('status').equals('failed').count(),
    [],
    0,
  );
  const [retrying, setRetrying] = useState(false);

  const retryFailed = async () => {
    setRetrying(true);
    try {
      const count = await retryFailedOperations();
      if (count > 0) {
        requestSync(200);
        toast.success(
          `${count} operation${count === 1 ? '' : 's'} queued to send again.`,
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not retry the operations.');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-text">
          Sync status
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-text-subtle">
          Every clinical record is written to this device first and pushed to the
          server in the background. Nothing on this page blocks data entry.
        </p>
      </div>

      <section className="overflow-hidden rounded-lg border border-border/80 bg-surface shadow-card">
        <dl className="divide-y divide-border">
          {(
            [
              ['Connection', online ? 'Online' : 'Offline'],
              ['Status', friendlyStatus(status, online)],
              ['Queued operations', String(pendingCount)],
              ['Failed operations', String(failedCount ?? 0)],
              ['Unreviewed conflicts', String(conflictCount)],
            ] as const
          ).map(([term, value]) => (
            <div key={term} className="flex items-center justify-between px-4 py-3">
              <dt className="text-sm text-text-subtle">{term}</dt>
              <dd className="tnum text-sm font-medium text-text">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {status === 'error' && lastError ? (
        <p
          role="status"
          className="rounded-md border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger-fg"
        >
          The last sync did not complete: {lastError}
        </p>
      ) : null}

      {(failedCount ?? 0) > 0 ? (
        <section className="space-y-2 rounded-lg border border-warning/30 bg-warning-soft p-4">
          <h2 className="text-sm font-semibold text-warning-fg">
            {(failedCount ?? 0) === 1
              ? '1 record was refused by the server'
              : `${failedCount} records were refused by the server`}
          </h2>
          <p className="text-sm text-text-subtle">
            These stay on this device and are not retried automatically. If the cause has since
            been fixed (for example a server update or missing database migration), send them
            again. A record the server still refuses will simply be parked here again.
          </p>
          <Button variant="secondary" size="sm" onClick={() => void retryFailed()} disabled={retrying}>
            {retrying ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw aria-hidden="true" className="size-3.5" />
            )}
            Retry failed records
          </Button>
        </section>
      ) : null}

      <section className="rounded-lg border border-border/80 bg-surface shadow-card-sunken p-4">
        <h2 className="text-sm font-semibold text-text">What these numbers mean</h2>
        <ul className="mt-2 space-y-1.5 text-sm text-text-subtle">
          <li>
            <span className="font-medium text-text">Queued operations</span> — records saved on
            this computer that have not reached the server yet. They send themselves; nothing is
            lost if you close the browser.
          </li>
          <li>
            <span className="font-medium text-text">Failed operations</span> — records the
            server refused to accept (for example the account was not allowed to write that
            table). They are kept here, not lost, and stay until sent again.
          </li>
          <li>
            <span className="font-medium text-text">Unreviewed conflicts</span> — another
            workstation saved a different version of the same record at the same time. Both
            versions are kept. An administrator can review them under Activity.
          </li>
          <li>
            <span className="font-medium text-text">Offline</span> — work continues normally.
            Only when the offline window closes must you sign in again to carry on.
          </li>
        </ul>
      </section>

      <Link to="/" className="inline-block text-sm font-medium text-primary underline">
        ← Back to dashboard
      </Link>
    </div>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sync',
  component: SyncPage,
});


/**
 * Turns the engine's internal state into a sentence a clinician can act on.
 *
 * "error" is not a status a nurse can do anything with; "Could not reach the
 * server — your work is saved" is.
 */
function friendlyStatus(status: string, online: boolean): string {
  switch (status) {
    case 'synced':
      return 'Everything is saved on the server';
    case 'syncing':
      return 'Sending your work…';
    case 'pending':
      return 'Saved here, waiting to send';
    case 'offline':
      return online ? 'Saved here, waiting to send' : 'No connection — work continues';
    case 'error':
      return 'Could not reach the server — your work is saved';
    case 'blocked':
      return 'Signed out of the server — sign in again to send';
    default:
      return status;
  }
}
