package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rs/zerolog/log"

	"github.com/mikedalu/phc-records/api/internal/domain"
	"github.com/mikedalu/phc-records/api/internal/platform/db"
	"github.com/mikedalu/phc-records/api/internal/repo"
)

// Sync implements POST /sync/push.
//
// ═══ THE ONE INVARIANT ═══
//
// A row write and its sync_change_log append happen in the same transaction. If
// they ever separate, the writing device looks perfectly healthy while every
// other device stays blind to the row for ever — and "sometimes records do not
// appear on the other computer" is close to undebuggable after the fact.
//
// ═══ WHY A REGISTRY ═══
//
// Applying an operation is table-specific SQL; everything else (idempotency,
// scope checks, conflict recording, cursor bookkeeping) is uniform. The registry
// is the seam: a new syncable table adds an applier and a scope row, and the
// engine itself does not change.
type Sync struct {
	pool     *pgxpool.Pool
	sync     *repo.Sync
	devices  *repo.Devices
	users    *repo.Users
	ward     *Ward
	appliers map[string]syncApplier
	maxBatch int
	now      func() time.Time
}

// NewSync wires the sync service.
func NewSync(pool *pgxpool.Pool, maxBatch int) *Sync {
	s := &Sync{
		pool:     pool,
		sync:     repo.NewSync(),
		devices:  repo.NewDevices(),
		users:    repo.NewUsers(pool),
		ward:     NewWard(pool),
		maxBatch: maxBatch,
		now:      time.Now,
	}
	if s.maxBatch <= 0 {
		s.maxBatch = 200
	}

	s.appliers = map[string]syncApplier{
		"sync_probe": &probeApplier{sync: s.sync, now: s.now},
		// Clinical tables use the column-map applier: one implementation, one
		// place to state the columns, identical LWW semantics everywhere.
		"patients": &lwwApplier{
			table:      "patients",
			columns:    patientColumnsForSync,
			insertOnly: patientInsertOnly,
			normalize:  normalizePatientPayload,
			sync:       s.sync,
			now:        s.now,
		},
		"households": &lwwApplier{
			table:      "households",
			columns:    householdColumnsForSync,
			insertOnly: householdInsertOnly,
			sync:       s.sync,
			now:        s.now,
		},
		"encounters": &lwwApplier{
			table:      "encounters",
			columns:    encounterColumnsForSync,
			insertOnly: encounterInsertOnly,
			validate:   validateEncounterSyncOperation,
			sync:       s.sync,
			now:        s.now,
		},
		// Vitals are APPEND-ONLY: an update is refused, a delete is allowed for
		// one working day. See sync_appendonly.go.
		"lab_results": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "lab_results",
				columns: labResultColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			attributedTo: []string{"resultBy"},
			sync:         s.sync,
			now:          s.now,
		},
		"lab_orders": &lwwApplier{
			table:      "lab_orders",
			columns:    labOrderColumnsForSync,
			insertOnly: labOrderInsertOnly,
			sync:       s.sync,
			now:        s.now,
		},
		"admissions": &lwwApplier{
			table:   "admissions",
			columns: admissionColumnsForSync,
			sync:    s.sync,
			now:     s.now,
		},
		// A billed night is a FACT. Only the unique index on
		// (admission_id, charge_date) can decide between two racing devices, so
		// this applier must not "merge" anything.
		"ward_charges": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "ward_charges",
				columns: wardChargeColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			// A ward charge created on an offline device arrives here without an
			// invoice. Bill it on the server in the same transaction, or the
			// nightly charge would sync as a clinical fact with no money attached.
			afterInsert: func(ctx context.Context, tx pgx.Tx, in applyContext) error {
				return s.ward.BillSyncedWardCharge(ctx, tx, in.rowID, in.userID)
			},
			sync: s.sync,
			now:  s.now,
		},

		"referrals": &lwwApplier{
			table:      "referrals",
			columns:    referralColumnsForSync,
			insertOnly: referralInsertOnly,
			sync:       s.sync,
			now:        s.now,
		},

		"prescriptions": &lwwApplier{
			table:      "prescriptions",
			columns:    prescriptionColumnsForSync,
			insertOnly: prescriptionInsertOnly,
			sync:       s.sync,
			now:        s.now,
		},
		"prescription_items": &lwwApplier{
			table:   "prescription_items",
			columns: prescriptionItemColumnsForSync,
			sync:    s.sync,
			now:     s.now,
		},
		"dispenses": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "dispenses",
				columns: dispenseColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			attributedTo: []string{"dispensedBy"},
			sync:         s.sync,
			now:          s.now,
		},
		"dispense_items": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "dispense_items",
				columns: dispenseItemColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			sync: s.sync,
			now:  s.now,
		},

		// ─── billing ───────────────────────────────────────────────
		"tariffs": &lwwApplier{
			table:   "tariffs",
			columns: tariffColumnsForSync,
			sync:    s.sync,
			now:     s.now,
		},
		"invoices": &lwwApplier{
			table:      "invoices",
			columns:    invoiceColumnsForSync,
			insertOnly: invoiceInsertOnly,
			sync:       s.sync,
			now:        s.now,
			// A settled invoice releases the prescriptions billed on it. This is
			// the sync twin of Billing.RecordPayment's call, so a payment taken
			// OFFLINE produces the same pharmacy state as one taken online —
			// including when the cashier's device never held the prescription
			// row that needs releasing.
			afterApply: func(ctx context.Context, tx pgx.Tx, in applyContext) error {
				if status, _ := in.op.Payload["status"].(string); status != "paid" {
					return nil
				}
				// Trust the MONEY, not the label: only release the prescriptions
				// when the invoice is genuinely settled on this server. The
				// allocations were applied before this invoice operation, so the
				// derived balance is the same one Billing.RecordPayment uses.
				balance, err := repo.NewBilling().InvoiceBalance(ctx, tx, in.rowID)
				if err != nil {
					return err
				}
				if balance.BalanceMinor > 0 {
					return nil
				}
				return repo.NewConsultation().
					MarkPrescriptionsPaidForInvoice(ctx, tx, in.rowID, in.userID)
			},
		},
		"charges": &lwwApplier{
			table:   "charges",
			columns: chargeColumnsForSync,
			sync:    s.sync,
			now:     s.now,
		},
		// Money received is a FACT: no updates, no deletes. A correction is a
		// reversal row, which is itself a payment.
		"payments": &appendOnlyApplier{
			insert: &lwwApplier{
				table:      "payments",
				columns:    paymentColumnsForSync,
				insertOnly: paymentInsertOnly,
				sync:       s.sync,
				now:        s.now,
			},
			attributedTo: []string{"receivedBy"},
			sync:         s.sync,
			now:          s.now,
		},
		"payment_allocations": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "payment_allocations",
				columns: allocationColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			attributedTo: []string{"allocatedBy"},
			sync:         s.sync,
			now:          s.now,
		},
		"diagnoses": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "diagnoses",
				columns: diagnosisColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			attributedTo: []string{"diagnosedBy"},
			sync:         s.sync,
			now:          s.now,
		},
		"vitals": &appendOnlyApplier{
			insert: &lwwApplier{
				table:   "vitals",
				columns: vitalsColumnsForSync,
				sync:    s.sync,
				now:     s.now,
			},
			attributedTo: []string{"recordedBy"},
			sync:         s.sync,
			now:          s.now,
		},
	}

	return s
}

// PushOperation is one operation as received.
type PushOperation struct {
	ID               string
	Table            string
	RowID            string
	Operation        string
	BaseServerRev    *int64
	DeviceRecordedAt *time.Time
	Payload          map[string]any
}

// PushInput is one batch.
type PushInput struct {
	UserID       uuid.UUID
	DeviceID     uuid.UUID
	BatchID      string
	ClientSentAt *time.Time
	// PendingCount is the client's own report, surfaced to admins.
	PendingCount int
	Operations   []PushOperation
}

// Push applies a batch and returns the per-operation results.
func (s *Sync) Push(ctx context.Context, in PushInput) (*domain.BatchResult, error) {
	batchID, err := uuid.Parse(in.BatchID)
	if err != nil {
		return nil, domain.NewValidation("batchId", "must_be_a_uuid")
	}
	if len(in.Operations) == 0 {
		return nil, domain.NewValidation("operations", "empty")
	}
	if len(in.Operations) > s.maxBatch {
		// Rejected at the cap with a clear error rather than a timeout: a
		// thousand-operation batch would either blow the request deadline or
		// fail halfway, and neither tells the client what to do.
		return nil, domain.NewValidationf("operations", "too_large",
			"%d operations, maximum %d — split the batch", len(in.Operations), s.maxBatch)
	}

	// The acting user, re-read from the database: the token's role can be
	// fifteen minutes stale, and push_roles is an authorisation decision.
	actor, err := s.users.FindByID(ctx, s.pool, in.UserID)
	if err != nil {
		return nil, err
	}
	if !actor.IsActive {
		return nil, domain.Public(domain.ErrForbidden, "This account is disabled.")
	}

	now := s.now()

	// Pre-validate ids so a malformed envelope fails the batch rather than
	// producing operations that cannot be recorded idempotently.
	parsed := make([]parsedOp, 0, len(in.Operations))
	for i, op := range in.Operations {
		opID, err := uuid.Parse(op.ID)
		if err != nil {
			return nil, domain.NewValidationf("operations", "invalid_id",
				"operation %d has an invalid operationId", i)
		}
		rowID, err := uuid.Parse(op.RowID)
		if err != nil {
			return nil, domain.NewValidationf("operations", "invalid_id",
				"operation %d has an invalid rowId", i)
		}
		parsed = append(parsed, parsedOp{op: op, id: opID, rowID: rowID})
	}

	var result *domain.BatchResult

	if err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
		inserted, err := s.sync.InsertBatch(ctx, tx, batchID, in.DeviceID, in.UserID, len(in.Operations), in.ClientSentAt)
		if err != nil {
			return err
		}

		// ── batch-level replay ─────────────────────────────────────
		//
		// The client resends a batch it never saw acknowledged. Answer from the
		// STORED results: reprocessing would double-apply anything that is not
		// operation-idempotent, and the client cannot tell the difference.
		if !inserted {
			replayed, err := s.sync.StoredResults(ctx, tx, batchID)
			if err != nil {
				return err
			}
			cursor, err := s.sync.CurrentSeq(ctx, tx)
			if err != nil {
				return err
			}

			// Report the stored outcomes as `duplicate`, not as the original
			// `applied`. Nothing was applied this time, and a client that
			// distinguishes the two (it should — `applied` means "a row moved")
			// would otherwise be told a write happened twice.
			for i := range replayed {
				if replayed[i].Status == domain.OpApplied || replayed[i].Status == domain.OpConflictLWW {
					replayed[i].Status = domain.OpDuplicate
					replayed[i].Reason = "batch_replayed"
				}
			}

			result = summarise(batchID.String(), now, replayed, cursor)
			return nil
		}

		results := make([]domain.OpResult, 0, len(parsed))
		var highestRev int64

		for _, p := range parsed {
			res, record, err := s.applyOne(ctx, tx, actor, in.UserID, in.DeviceID, p)
			if err != nil {
				return err
			}

			// A duplicate whose ORIGINAL operation row still exists must not
			// write another row with the same primary key — that is a 23505, and
			// it is what turned "replay an operation in a new batch" into a 500.
			if record {
				if err := s.sync.InsertOperation(
					ctx, tx, p.id, batchID, p.op.Table, p.rowID, p.op.Operation,
					res.Status, res.Reason, res.ServerRev,
				); err != nil {
					return err
				}
			}

			if res.ServerRev > highestRev {
				highestRev = res.ServerRev
			}
			results = append(results, res)
		}

		summary := summarise(batchID.String(), now, results, 0)

		if err := s.sync.FinishBatch(ctx, tx, batchID, summary.Applied+summary.ConflictLWW, summary.Rejected, highestRev); err != nil {
			return err
		}

		cursor, err := s.sync.CurrentSeq(ctx, tx)
		if err != nil {
			return err
		}

		if err := s.sync.TouchDeviceHealth(ctx, tx, in.DeviceID, now, in.PendingCount, cursor); err != nil {
			return err
		}
		if err := s.devices.TouchSeen(ctx, tx, in.DeviceID, now); err != nil {
			return err
		}

		summary.NextCursor = cursor
		result = summary
		return nil
	}); err != nil {
		return nil, err
	}

	log.Info().
		Str("batch_id", in.BatchID).
		Str("device_id", in.DeviceID.String()).
		Int("applied", result.Applied).
		Int("duplicate", result.Duplicate).
		Int("conflict_lww", result.ConflictLWW).
		Int("rejected", result.Rejected).
		Msg("sync push applied")

	return result, nil
}

type parsedOp struct {
	op    PushOperation
	id    uuid.UUID
	rowID uuid.UUID
}

// applyOne runs the uniform checks, then hands the write to the table's applier.
func (s *Sync) applyOne(
	ctx context.Context,
	tx pgx.Tx,
	actor *domain.User,
	userID, deviceID uuid.UUID,
	p parsedOp,
) (domain.OpResult, bool, error) {
	res := domain.OpResult{
		OperationID: p.op.ID,
		RowID:       p.op.RowID,
	}

	// ── operation-level idempotency ────────────────────────────────
	exists, err := s.sync.OperationExists(ctx, tx, p.id)
	if err != nil {
		return res, false, err
	}
	if exists {
		res.Status = domain.OpDuplicate
		res.Reason = "already_applied"
		// record=false: the original sync_operations row is still there.
		return res, false, nil
	}

	// ── scope + role ───────────────────────────────────────────────
	scope, err := s.sync.Scope(ctx, tx, p.op.Table)
	if err != nil {
		// Unknown table: a permanent client error, not a 500.
		res.Status = domain.OpRejected
		res.Reason = "unknown_table"
		return res, true, nil
	}
	if !scope.SyncEnabled {
		res.Status = domain.OpRejected
		res.Reason = "sync_disabled"
		return res, true, nil
	}
	if !scope.AllowsPush(actor.PrimaryRole()) && !hasAnyOf(actor.Roles, scope.PushRoles) {
		res.Status = domain.OpRejected
		res.Reason = "forbidden"
		return res, true, nil
	}

	applier, ok := s.appliers[p.op.Table]
	if !ok {
		res.Status = domain.OpRejected
		res.Reason = "no_applier"
		return res, true, nil
	}

	// ── per-operation savepoint ─────────────────────────────────────
	//
	// A batch is one transaction, so an operation that violates a CHECK or a
	// FOREIGN KEY aborts the WHOLE batch. The client retries the same batch for
	// ever and the entire outbox wedges behind one bad row — a poison operation
	// that surfaces as a permanent 500 on /sync/push.
	//
	// A savepoint per operation isolates it: roll back just this operation, turn
	// a data-level failure into a permanent `rejected` result, and let the rest
	// of the batch commit. Infra errors (connection loss, cancellation) are not
	// data errors and still fail the batch so it is retried.
	sp, err := tx.Begin(ctx)
	if err != nil {
		return res, true, fmt.Errorf("begin savepoint %s: %w", p.op.Table, err)
	}

	applied, err := applier.apply(ctx, sp, applyContext{
		actor:    actor,
		userID:   userID,
		deviceID: deviceID,
		op: domain.SyncOperation{
			ID:               p.op.ID,
			Table:            p.op.Table,
			RowID:            p.op.RowID,
			Operation:        p.op.Operation,
			BaseServerRev:    p.op.BaseServerRev,
			DeviceRecordedAt: p.op.DeviceRecordedAt,
			Payload:          p.op.Payload,
		},
		rowID: p.rowID,
	})
	if err != nil {
		if rbErr := sp.Rollback(ctx); rbErr != nil {
			return res, true, fmt.Errorf("apply %s: %w (savepoint rollback failed: %v)",
				p.op.Table, err, rbErr)
		}

		reason, conflictType, isData := classifyDataError(err)
		if !isData {
			return res, true, err
		}

		log.Warn().Err(err).
			Str("operation_id", p.op.ID).
			Str("table", p.op.Table).
			Str("row_id", p.op.RowID).
			Str("reason", reason).
			Msg("sync operation rejected: data rejected by the database")

		conflictID, cErr := s.recordRejection(ctx, tx, p, userID, deviceID, conflictType)
		if cErr != nil {
			return res, true, cErr
		}
		res.Status = domain.OpRejected
		res.Reason = reason
		res.ConflictID = conflictID
		return res, true, nil
	}

	if err := sp.Commit(ctx); err != nil {
		return res, true, fmt.Errorf("commit savepoint %s: %w", p.op.Table, err)
	}

	res.Status = applied.status
	res.ServerRev = applied.serverRev
	res.Reason = applied.reason
	res.KeptServerVersion = applied.keptServer
	res.ConflictID = applied.conflictID
	res.ServerPayload = applied.serverPayload
	return res, true, nil
}

// classifyDataError decides whether an applier error is bad DATA from the
// client (park it forever as `rejected`) or a server/infrastructure failure
// (fail the batch and retry).
//
// Only PostgreSQL data-exception / integrity-constraint SQLSTATEs qualify. A
// connection reset, a context deadline, or an unknown Go error must keep
// surfacing as a retryable 500 — swallowing those as `rejected` would quietly
// discard work the server simply failed to store.
func classifyDataError(err error) (reason, conflictType string, ok bool) {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return "", "", false
	}

	switch pgErr.Code {
	case "23503": // foreign_key_violation — usually a stale reference
		return "stale_reference", "stale_reference", true
	case "23505": // unique_violation
		return "unique_violation", "unique_violation", true
	case "23502": // not_null_violation
		if pgErr.ColumnName != "" {
			return "constraint_violation:" + pgErr.ColumnName, "constraint_violation", true
		}
		return "constraint_violation:not_null", "constraint_violation", true
	case "23514": // check_violation
		name := pgErr.ConstraintName
		if name == "" {
			name = "check"
		}
		return "constraint_violation:" + name, "constraint_violation", true
	case "22P02", "22001", "22003", "22007", "22008":
		// invalid text representation, string too long, numeric out of range,
		// invalid datetime format/field overflow.
		return "invalid_data:" + pgErr.Code, "constraint_violation", true
	}

	if strings.HasPrefix(pgErr.Code, "23") || strings.HasPrefix(pgErr.Code, "22") {
		return "invalid_data:" + pgErr.Code, "constraint_violation", true
	}
	return "", "", false
}

// recordRejection stores a rejected operation's payload in sync_conflicts so an
// administrator can see WHAT was refused and why, not merely that a device has
// a stuck queue. The reason string is machine-readable and safe to hand back;
// the full database error is logged, never sent.
func (s *Sync) recordRejection(
	ctx context.Context,
	tx pgx.Tx,
	p parsedOp,
	userID, deviceID uuid.UUID,
	conflictType string,
) (string, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	if err := s.sync.InsertConflict(ctx, tx, repo.ConflictRecord{
		ID:             id,
		Table:          p.op.Table,
		RowID:          p.rowID,
		DeviceID:       deviceID,
		UserID:         userID,
		ConflictType:   conflictType,
		ClientRevision: p.op.BaseServerRev,
		LosingPayload:  p.op.Payload,
	}); err != nil {
		return "", err
	}
	return id.String(), nil
}

// hasAnyOf reports whether the actor holds any of the scope's roles.
func hasAnyOf(held []domain.Role, allowed []string) bool {
	for _, want := range allowed {
		if want == "*" {
			return true
		}
		for _, have := range held {
			if have.String() == want {
				return true
			}
		}
	}
	return false
}

func summarise(batchID string, now time.Time, results []domain.OpResult, cursor int64) *domain.BatchResult {
	out := &domain.BatchResult{
		BatchID:    batchID,
		ServerTime: now.UTC(),
		Results:    results,
		NextCursor: cursor,
	}
	for _, r := range results {
		switch r.Status {
		case domain.OpApplied:
			out.Applied++
		case domain.OpDuplicate:
			out.Duplicate++
		case domain.OpConflictLWW:
			out.ConflictLWW++
		case domain.OpRejected:
			out.Rejected++
		}
	}
	return out
}

// applyContext carries everything an applier needs.
type applyContext struct {
	actor    *domain.User
	userID   uuid.UUID
	deviceID uuid.UUID
	op       domain.SyncOperation
	rowID    uuid.UUID
}

// applyOutcome is what an applier reports back.
type applyOutcome struct {
	status        domain.OpStatus
	serverRev     int64
	reason        string
	keptServer    bool
	conflictID    string
	serverPayload map[string]any
}

// syncApplier applies one table's operations.
type syncApplier interface {
	apply(ctx context.Context, tx pgx.Tx, in applyContext) (applyOutcome, error)
}

// saneClientTime bounds a device-supplied timestamp.
//
// A device clock can be manipulated (T7). A timestamp far in the future or older
// than the retention window is replaced by server time rather than rejected:
// the clinical content is still real, and refusing it would lose the nurse's
// work over a misconfigured clock. The discrepancy is recorded in the change log
// through device_recorded_at.
func saneClientTime(t *time.Time, fallback time.Time) time.Time {
	if t == nil {
		return fallback
	}
	if t.After(fallback.Add(5*time.Minute)) || t.Before(fallback.Add(-14*24*time.Hour)) {
		return fallback
	}
	return *t
}

// payloadString reads a required string field.
func payloadString(payload map[string]any, field string) (string, error) {
	raw, ok := payload[field]
	if !ok {
		return "", fmt.Errorf("%s is required", field)
	}
	value, ok := raw.(string)
	if !ok {
		return "", fmt.Errorf("%s must be a string", field)
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return "", fmt.Errorf("%s must not be empty", field)
	}
	return value, nil
}

// payloadOptionalString reads an optional string field.
func payloadOptionalString(payload map[string]any, field string) *string {
	raw, ok := payload[field]
	if !ok || raw == nil {
		return nil
	}
	value, ok := raw.(string)
	if !ok {
		return nil
	}
	return &value
}

// payloadTime parses an RFC 3339 field.
func payloadTime(payload map[string]any, field string) *time.Time {
	raw := payloadOptionalString(payload, field)
	if raw == nil {
		return nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, *raw)
	if err != nil {
		return nil
	}
	return &parsed
}

// errUnsupported marks a table with no applier.
var errUnsupported = errors.New("no applier for table")

// Activity lists recent replicated changes with their actor.
//
// The service owns this because the change log is the sync subsystem's record:
// every write to every synced table, appended by trigger (00019) rather than by
// memory, which is what makes it trustworthy as an audit view.
func (s *Sync) Activity(ctx context.Context, actorID uuid.UUID, limit int) ([]repo.Activity, []map[string]any, error) {
	actor, err := s.users.FindByID(ctx, s.pool, actorID)
	if err != nil {
		return nil, nil, err
	}
	if !domain.HasAnyRole(actor.Roles, domain.RoleAdmin) {
		return nil, nil, domain.Public(domain.ErrForbidden, "Only an administrator can read the activity log.")
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}

	entries, err := s.sync.Activity(ctx, s.pool, limit)
	if err != nil {
		return nil, nil, err
	}
	conflicts, err := s.sync.RecentConflicts(ctx, s.pool, 20)
	if err != nil {
		return nil, nil, err
	}
	return entries, conflicts, nil
}
