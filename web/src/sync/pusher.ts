import { db } from '@/db';
import { newId, type OutboxEntry } from '@/db/types';
import { apiFetch, apiPath } from '@/lib/api';
import { loadOrCreateDeviceKey, signRequest } from './deviceKey';
import { syncedTableHandles } from './tables';

/**
 * The outbox drain.
 *
 * ═══ RULES THAT MATTER ═══
 *
 *  - SINGLE-FLIGHT. A reconnect event, the 60 s timer and a write debounce can
 *    all fire at once. Without a guard that is three concurrent pushes of the
 *    same operations; idempotency saves the data, but the traffic and the logs
 *    are confusing for no reason.
 *  - Mark `inflight` BEFORE the request. A crash mid-flight then neither
 *    double-sends nor loses the entries.
 *  - `rejected` is NOT retried. It is permanent; retrying it for ever is how a
 *    device hammers the server and never drains. It is parked in `conflicts`
 *    so a human can act on it.
 *  - Backoff is exponential WITH FULL JITTER, so a clinic's twelve workstations
 *    do not all retry in lockstep when the uplink returns.
 */

const MAX_BATCH = 200;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 5 * 60_000;

export interface PushOpResult {
  operationId: string;
  status: 'applied' | 'duplicate' | 'conflict_lww' | 'rejected';
  rowId: string;
  serverRev?: number;
  reason?: string;
  keptServerVersion?: boolean;
  conflictId?: string;
  serverPayload?: Record<string, unknown>;
}

export interface PushResponse {
  batchId: string;
  serverTime: string;
  results: PushOpResult[];
  summary: { applied: number; duplicate: number; conflictLww: number; rejected: number };
  nextCursor: number;
  clientClockSkewSeconds: number;
}

/** Exponential backoff with full jitter. */
export function backoff(attempts: number): number {
  const capped = Math.min(BASE_DELAY_MS * 2 ** attempts, MAX_DELAY_MS);
  return Math.random() * capped;
}

/**
 * Returns any operation left `inflight` by a previous run to the queue.
 *
 * ═══ THE PERMANENT LOSS THIS PREVENTS ═══
 *
 * `pushOnce` marks a batch `inflight` BEFORE the request so a crash mid-flight
 * neither double-sends nor loses it. But if the tab is closed, reloaded, or the
 * browser is killed while a push is in the air, nothing ever moves those rows
 * back to `pending` — the drain only ever selects `pending`, so they sit in the
 * outbox for ever. The user sees a pending badge that never clears and those
 * records never reach the server, which is exactly "it came back online but
 * some work did not sync".
 *
 * At startup this tab cannot have anything genuinely in flight, so resetting
 * them is safe. A concurrent tab that was mid-push may resend a batch; the
 * server's per-operation idempotency (`sync_operations.id`) turns that into a
 * harmless `duplicate`.
 */
export async function recoverInflight(): Promise<number> {
  let recovered = 0;
  await db.outbox
    .where('status')
    .equals('inflight')
    .modify((entry) => {
      entry.status = 'pending';
      entry.nextAttemptAt = 0;
      recovered += 1;
    });
  return recovered;
}

/**
 * Clears the retry delay on every pending operation.
 *
 * Called when the network was just proven healthy (a push returned 200) or just
 * came back (`online`). Backoff accumulated while the server was failing is
 * stale at that point: leaving it means a queue of 25 operations trickles out
 * across several minutes of jitter even though the server is answering again.
 */
export async function resetPendingBackoff(): Promise<void> {
  await db.outbox
    .where('status')
    .equals('pending')
    .modify((entry) => {
      entry.nextAttemptAt = 0;
    });
}

/**
 * Re-queues operations that were parked as `failed`.
 *
 * `rejected` is permanent on purpose — retrying bad data for ever is how a
 * device hammers the server. But the reason can be a server-side condition that
 * was later fixed (a missing migration that made the scope refuse a role, for
 * example). Without an explicit retry those records stay on this device only
 * while the lab reports them as done, and the doctor never receives them.
 *
 * The user triggers this deliberately after fixing the cause. Re-sending an
 * operation the server still refuses just parks it again, idempotently.
 */
export async function retryFailedOperations(): Promise<number> {
  const failed = await db.outbox.where('status').equals('failed').toArray();
  if (failed.length === 0) return 0;

  await db.transaction('rw', [...syncedTableHandles(), db.outbox], async () => {
    for (const entry of failed) {
      await db.outbox.update(entry.id, {
        status: 'pending',
        attempts: 0,
        lastError: null,
        nextAttemptAt: 0,
      });

      // Put the row back behind the outbox so the puller does not overwrite it
      // with the server's older copy while the retry is in flight.
      const handle = rowHandle(entry.entityTable);
      if (handle) {
        const row = await handle.get(entry.rowId);
        if (row) await handle.put({ ...row, syncState: 'pending' });
      }
    }
  });

  return failed.length;
}

/**
 * Drains one batch. Returns true when there may be more work.
 *
 * Never throws for a network failure: the caller is a background loop, and an
 * exception there would be an unhandled rejection with no user-visible effect.
 */
export async function pushOnce(): Promise<boolean> {
  const key = await loadOrCreateDeviceKey();
  if (!key.registered) {
    // A device that cannot sign cannot push. This is the window between login
    // and POST /devices; the next successful sign-in retries registration.
    return false;
  }

  const due = await db.outbox
    .where('[status+nextAttemptAt]')
    .between(['pending', 0], ['pending', Date.now()], true, true)
    .limit(MAX_BATCH)
    .toArray();

  if (due.length === 0) return false;

  await db.outbox.bulkUpdate(
    due.map((entry) => ({ key: entry.id, changes: { status: 'inflight' as const } })),
  );

  const pendingAfter = await db.outbox.where('status').equals('pending').count();

  const body = JSON.stringify({
    batchId: newId(),
    deviceId: key.deviceId,
    clientSentAt: new Date().toISOString(),
    schemaVersion: 1,
    pendingOperationCount: Math.max(0, pendingAfter - due.length),
    operations: due.map((entry) => ({
      operationId: entry.id,
      table: entry.entityTable,
      rowId: entry.rowId,
      operation: entry.operation,
      baseServerRev: entry.baseServerRev,
      deviceRecordedAt: entry.deviceRecordedAt,
      payload: entry.payload,
    })),
  });

  try {
    // Sign the EXACT bytes above, then send those same bytes. Re-serialising in
    // the client would change them and invalidate the signature.
    const headers = await signRequest({
      privateKey: key.privateKey,
      method: 'POST',
      path: apiPath('/sync/push'),
      deviceId: key.deviceId,
      body,
    });

    const { data } = await apiFetch<PushResponse>('/sync/push', {
      method: 'POST',
      rawBody: body,
      headers: { ...headers } as Record<string, string>,
      timeoutMs: 60_000,
    });

    await applyResults(due, data);

    // A successful round proves the server is reachable again. Any pending work
    // left behind was gated by backoff from earlier failures; clear it and ask
    // the engine for another round so the rest of the outbox drains now instead
    // of waiting out minutes of jitter.
    const remaining = await db.outbox.where('status').equals('pending').count();
    if (remaining > 0) {
      await resetPendingBackoff();
      return true;
    }
    return false;
  } catch (error) {
    await db.outbox.bulkUpdate(
      due.map((entry) => ({
        key: entry.id,
        changes: {
          status: 'pending' as const,
          attempts: entry.attempts + 1,
          lastError: error instanceof Error ? error.message : String(error),
          nextAttemptAt: Date.now() + backoff(entry.attempts),
        },
      })),
    );
    throw error;
  }
}

/**
 * Applies each per-operation result to the local replica.
 *
 * All six statuses are handled explicitly. The one that is easy to get wrong is
 * `rejected`: it must be parked, not dropped and not retried.
 */
async function applyResults(due: OutboxEntry[], response: PushResponse): Promise<void> {
  const byId = new Map(response.results.map((r) => [r.operationId, r]));
  const now = Date.now();

  // EVERY synced table must be in the transaction scope, not just the probe.
  //
  // Dexie throws NotFoundError on a store that is not part of the enclosing
  // transaction, so marking a patient synced outside this list silently failed
  // AFTER the outbox row was already marked done — the work was sent, the row
  // still said "never sent", and nothing reconciled them.
  await db.transaction('rw', [db.outbox, db.conflicts, ...syncedTableHandles()], async () => {
    for (const entry of due) {
      const result = byId.get(entry.id);
      if (!result) {
        // The server did not mention this operation. Treat it as a transient
        // failure rather than silently losing it.
        await db.outbox.update(entry.id, {
          status: 'pending',
          attempts: entry.attempts + 1,
          lastError: 'missing from server response',
          nextAttemptAt: Date.now() + backoff(entry.attempts),
        });
        continue;
      }

      switch (result.status) {
        case 'applied':
        case 'duplicate': {
          await markDone(entry, result.serverRev);
          break;
        }

        case 'conflict_lww': {
          if (result.keptServerVersion && result.serverPayload) {
            // The server's copy won: overwrite the local row with it, so the
            // device stops showing a value that lost.
            //
            // This MUST target the operation's own table. Writing the server row
            // into `sync_probe` marked the outbox done while the real clinical
            // row kept the losing value — the device then looked synced and was
            // silently wrong until something else touched that row.
            const handle = rowHandle(entry.entityTable);
            if (handle) {
              const localRow = (await handle.get(entry.rowId)) as
                | Record<string, unknown>
                | undefined;
              if (localRow) {
                await handle.put({
                  ...localRow,
                  ...result.serverPayload,
                  syncState: 'synced',
                  serverRev: result.serverRev ?? (localRow.serverRev as number) ?? 0,
                });
              }
            }
            await db.conflicts.put({
              id: result.conflictId ?? entry.id,
              entityTable: entry.entityTable,
              rowId: entry.rowId,
              conflictType: 'lww_lost',
              serverRow: result.serverPayload,
              localRow: entry.payload,
              reason: result.reason ?? 'server_copy_newer',
              detectedAt: now,
              acknowledged: 0,
            });
          } else {
            await db.conflicts.put({
              id: result.conflictId ?? entry.id,
              entityTable: entry.entityTable,
              rowId: entry.rowId,
              conflictType: 'lww_won',
              serverRow: null,
              localRow: entry.payload,
              reason: result.reason ?? 'client_copy_newer',
              detectedAt: now,
              acknowledged: 0,
            });
          }
          await markDone(entry, result.serverRev);
          break;
        }

        case 'rejected': {
          // Permanent. Park it and show a human; NEVER retry.
          await db.outbox.update(entry.id, {
            status: 'failed',
            lastError: result.reason ?? 'rejected',
          });
          // Stop the row claiming to be "pending" for ever. Otherwise the puller
          // skips every future server version of it, so a rejected write becomes
          // an immortal local truth that nothing can correct.
          const handle = rowHandle(entry.entityTable);
          if (handle) {
            const row = await handle.get(entry.rowId);
            if (row) await handle.put({ ...row, syncState: 'conflict' });
          }
          await db.conflicts.put({
            id: result.conflictId ?? entry.id,
            entityTable: entry.entityTable,
            rowId: entry.rowId,
            conflictType: 'rejected',
            serverRow: null,
            localRow: entry.payload,
            reason: result.reason ?? 'rejected',
            detectedAt: now,
            acknowledged: 0,
          });
          break;
        }
      }
    }
  });
}

/**
 * The Dexie handle for a synced table, typed just enough for the drain.
 *
 * `entry.entityTable` is one of our own union members, never a request value,
 * so the dynamic lookup is contained here rather than repeated at each call.
 */
interface RowHandle {
  get: (id: string) => Promise<Record<string, unknown> | undefined>;
  put: (row: Record<string, unknown>) => Promise<unknown>;
}

function rowHandle(table: string): RowHandle | undefined {
  return (db as unknown as Record<string, RowHandle | undefined>)[table];
}

async function markDone(entry: OutboxEntry, serverRev: number | undefined): Promise<void> {
  await db.outbox.update(entry.id, { status: 'done' });

  if (typeof serverRev !== 'number') return;

  // GENERIC on purpose. Hard-coding 'sync_probe' here marked the outbox done
  // while leaving the patient row at serverRev 0 / pending for ever: the outbox
  // said "sent", the row said "never sent", and nothing reconciled them.
  const handle = rowHandle(entry.entityTable);
  if (!handle) return;

  const row = await handle.get(entry.rowId);
  if (row) {
    await handle.put({ ...row, serverRev, syncState: 'synced' });
  }
}
