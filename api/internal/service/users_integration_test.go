package service_test

// Integration test for administrator password reset.
//
// Runs against a REAL PostgreSQL database because the behaviour that matters is
// in SQL: the hash change, the cleared lockout and the session revocation must
// all commit together. Skipped when SERVICE_TEST_DATABASE_URL is unset.

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/mikedalu/phc-records/api/internal/domain"
	"github.com/mikedalu/phc-records/api/internal/platform/password"
	"github.com/mikedalu/phc-records/api/internal/repo"
	"github.com/mikedalu/phc-records/api/internal/service"
)

func TestAdminResetPassword(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()

	adminID := uuid.New()
	targetID := uuid.New()
	adminNo := "TEST/ADM/" + adminID.String()[:8]
	targetNo := "TEST/NUR/" + targetID.String()[:8]

	cleanup := func() {
		for _, userID := range []uuid.UUID{adminID, targetID} {
			for _, stmt := range []string{
				`DELETE FROM sync_change_log WHERE row_id = $1 OR changed_by = $1`,
				`DELETE FROM refresh_tokens WHERE user_id = $1`,
				`DELETE FROM devices WHERE registered_by = $1`,
				`DELETE FROM user_roles WHERE user_id = $1`,
				`DELETE FROM users WHERE id = $1`,
			} {
				if _, err := pool.Exec(ctx, stmt, userID); err != nil {
					t.Logf("test cleanup: %s: %v", stmt, err)
				}
			}
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	oldHash, err := password.Hash(testPassword, password.DefaultParams)
	if err != nil {
		t.Fatalf("hash old password: %v", err)
	}

	const insertUser = `
        INSERT INTO users (id, staff_number, first_name, last_name, email,
                           password_hash, must_change_password, created_by, updated_by)
        VALUES ($1,$2,'Test','User',$3,$4,false,$1,$1)`
	for _, u := range []struct {
		id     uuid.UUID
		staff  string
		role   string
		locked bool
	}{
		{adminID, adminNo, "admin", false},
		{targetID, targetNo, "nurse", true},
	} {
		if _, err := pool.Exec(ctx, insertUser, u.id, u.staff, u.staff+"@test.local", oldHash); err != nil {
			t.Fatalf("insert user: %v", err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO user_roles (id, user_id, role, granted_by, created_by, updated_by)
			 VALUES ($1,$2,$3,$2,$2,$2)`,
			uuid.New(), u.id, u.role,
		); err != nil {
			t.Fatalf("insert role: %v", err)
		}
	}

	// A locked account with two live sessions: reset must clear the lock and
	// revoke both families.
	if _, err := pool.Exec(ctx,
		`UPDATE users SET failed_login_count = 5, locked_until = now() + interval '15 minutes' WHERE id = $1`,
		targetID,
	); err != nil {
		t.Fatalf("lock target: %v", err)
	}

	deviceID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO devices (id, registered_by, name, public_key, fingerprint, created_by, updated_by)
		 VALUES ($1,$2,'reset-test','test-key',$3,$2,$2)`,
		deviceID, targetID, uuid.NewString(),
	); err != nil {
		t.Fatalf("insert device: %v", err)
	}

	for range 2 {
		if _, err := pool.Exec(ctx,
			`INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, family_id, issued_at, expires_at)
			 VALUES ($1,$2,$3,$4,$5,now(),now() + interval '1 day')`,
			uuid.New(), targetID, deviceID, uuid.NewString(), uuid.New(),
		); err != nil {
			t.Fatalf("insert refresh token: %v", err)
		}
	}

	users := service.NewUsers(pool)

	// A nurse cannot reset anyone.
	if _, err := users.ResetPassword(ctx, service.ResetPasswordInput{
		ActorID: targetID, UserID: adminID, NewPassword: "AnotherPass!2026",
	}); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("nurse reset: want forbidden, got %v", err)
	}

	// An administrator cannot reset their own account through this path.
	if _, err := users.ResetPassword(ctx, service.ResetPasswordInput{
		ActorID: adminID, UserID: adminID, NewPassword: "AnotherPass!2026",
	}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("self reset: want validation error, got %v", err)
	}

	const newPassword = "ResetPassword!2026"
	updated, err := users.ResetPassword(ctx, service.ResetPasswordInput{
		ActorID: adminID, UserID: targetID, NewPassword: newPassword,
	})
	if err != nil {
		t.Fatalf("reset password: %v", err)
	}
	if !updated.MustChangePassword {
		t.Fatal("reset account must be marked mustChangePassword")
	}

	hash, err := repo.NewUsers(pool).PasswordHash(ctx, pool, targetID)
	if err != nil {
		t.Fatalf("read hash: %v", err)
	}
	if ok, err := password.Verify(newPassword, hash); err != nil || !ok {
		t.Fatalf("new password does not verify: ok=%v err=%v", ok, err)
	}
	if ok, err := password.Verify(testPassword, hash); err != nil || ok {
		t.Fatalf("old password still verifies: ok=%v err=%v", ok, err)
	}

	var failed int
	var lockedUntil *time.Time
	if err := pool.QueryRow(ctx,
		`SELECT failed_login_count, locked_until FROM users WHERE id = $1`, targetID,
	).Scan(&failed, &lockedUntil); err != nil {
		t.Fatalf("read lock state: %v", err)
	}
	if failed != 0 || lockedUntil != nil {
		t.Fatalf("lockout not cleared: failed=%d lockedUntil=%v", failed, lockedUntil)
	}

	var revoked int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM refresh_tokens
		  WHERE user_id = $1 AND revoked_at IS NOT NULL AND revoked_reason = 'admin'`,
		targetID,
	).Scan(&revoked); err != nil {
		t.Fatalf("count revoked sessions: %v", err)
	}
	if revoked != 2 {
		t.Fatalf("want 2 revoked sessions, got %d", revoked)
	}

	// The administrator's reset must be visible in the activity trail
	// (FR-ADM-10). Trigger 00025 writes it with the actor who made the change.
	var audited int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM sync_change_log
		  WHERE table_name = 'users' AND row_id = $1 AND changed_by = $2`,
		targetID, adminID,
	).Scan(&audited); err != nil {
		t.Fatalf("count audit entries: %v", err)
	}
	if audited == 0 {
		t.Fatal("the administrator password reset was not written to the audit log")
	}
}
