-- +goose Up
-- +goose StatementBegin

-- ════════════════════════════════════════════════════════════════════
--  Staff and device administration must reach the audit log.
--
--  Migration 00019 attached the change-log trigger to the CLINICAL tables.
--  `users`, `user_roles` and `devices` were left out, so an administrator could
--  create an account, grant a role or revoke a workstation without the activity
--  screen recording it. FR-ADM-10 requires exactly those changes.
--
--  A separate function is used for these tables because they receive
--  high-frequency bookkeeping updates — `last_login_at`, failed-login counters,
--  device `last_seen_at` — that would otherwise bury the real administrative
--  changes. Postgres forbids OLD in an INSERT trigger's WHEN clause, so the
--  filtering lives in the function and the trigger is plain.
--
--  Hard deletes are not logged: the application never hard-deletes an account,
--  a role grant or a device. Deactivation and revocation are UPDATEs, and those
--  are logged. Keeping DELETE out also means an operator can remove a test or
--  mistaken row without the audit table blocking the cleanup with a foreign key.
-- ════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION sync_log_admin_change() RETURNS trigger AS $$
DECLARE
    actor uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF TG_TABLE_NAME = 'users' THEN
            -- Log only changes an administrator made or a credential change.
            IF OLD.updated_by IS NOT DISTINCT FROM NEW.updated_by
               AND OLD.is_active IS NOT DISTINCT FROM NEW.is_active
               AND OLD.must_change_password IS NOT DISTINCT FROM NEW.must_change_password
               AND OLD.password_hash IS NOT DISTINCT FROM NEW.password_hash
               AND OLD.deleted_at IS NOT DISTINCT FROM NEW.deleted_at
            THEN
                RETURN NEW;
            END IF;
        ELSIF TG_TABLE_NAME = 'devices' THEN
            -- Ignore presence/cursor updates from sync.
            IF OLD.revoked_at IS NOT DISTINCT FROM NEW.revoked_at
               AND OLD.public_key IS NOT DISTINCT FROM NEW.public_key
               AND OLD.fingerprint IS NOT DISTINCT FROM NEW.fingerprint
               AND OLD.updated_by IS NOT DISTINCT FROM NEW.updated_by
               AND OLD.deleted_at IS NOT DISTINCT FROM NEW.deleted_at
            THEN
                RETURN NEW;
            END IF;
        END IF;
    END IF;

    actor := NEW.updated_by;
    INSERT INTO sync_change_log (table_name, row_id, operation, server_rev, changed_by)
    VALUES (TG_TABLE_NAME, NEW.id, 'upsert', NEW.server_rev, actor);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_log_users ON users;
CREATE TRIGGER trg_sync_log_users
    AFTER INSERT OR UPDATE OR DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION sync_log_admin_change();

DROP TRIGGER IF EXISTS trg_sync_log_user_roles ON user_roles;
CREATE TRIGGER trg_sync_log_user_roles
    AFTER INSERT OR UPDATE OR DELETE ON user_roles
    FOR EACH ROW EXECUTE FUNCTION sync_log_admin_change();

DROP TRIGGER IF EXISTS trg_sync_log_devices ON devices;
CREATE TRIGGER trg_sync_log_devices
    AFTER INSERT OR UPDATE OR DELETE ON devices
    FOR EACH ROW EXECUTE FUNCTION sync_log_admin_change();

-- +goose StatementEnd


-- +goose Down
-- +goose StatementBegin
DROP TRIGGER IF EXISTS trg_sync_log_devices ON devices;
DROP TRIGGER IF EXISTS trg_sync_log_user_roles ON user_roles;
DROP TRIGGER IF EXISTS trg_sync_log_users ON users;
DROP FUNCTION IF EXISTS sync_log_admin_change();
-- +goose StatementEnd
