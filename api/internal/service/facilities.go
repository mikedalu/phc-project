package service

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mikedalu/phc-records/api/internal/domain"
	"github.com/mikedalu/phc-records/api/internal/repo"
)

// Facilities is the single configuration row for this installation.
//
// A facility update is online-only like staff administration: it changes the
// values printed on every future receipt/referral and the prefix of every new
// document number, so a stale offline copy is the wrong source of truth.
type Facilities struct {
	pool  *pgxpool.Pool
	users *repo.Users
	now   func() time.Time
}

func NewFacilities(pool *pgxpool.Pool) *Facilities {
	return &Facilities{
		pool:  pool,
		users: repo.NewUsers(pool),
		now:   time.Now,
	}
}

type FacilitySettings struct {
	ID                 uuid.UUID
	Name               string
	Code               string
	LGA                *string
	State              *string
	Address            *string
	Phone              *string
	CurrencyCode       string
	CurrencyMinorUnits int16
	Timezone           string
	IsActive           bool
	HasIssuedDocuments bool
}

type UpdateFacilityInput struct {
	ActorID      uuid.UUID
	Name         string
	Code         string
	LGA          string
	State        string
	Address      string
	Phone        string
	CurrencyCode string
	Timezone     string
}

var facilityCodePattern = regexp.MustCompile(`^[A-Z0-9]{2,10}$`)
var currencyPattern = regexp.MustCompile(`^[A-Z]{3}$`)

func (s *Facilities) GetFacility(ctx context.Context, actorID uuid.UUID) (*FacilitySettings, error) {
	if _, err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}
	return s.load(ctx)
}

func (s *Facilities) UpdateFacility(ctx context.Context, in UpdateFacilityInput) (*FacilitySettings, error) {
	actor, err := s.requireAdmin(ctx, in.ActorID)
	if err != nil {
		return nil, err
	}
	_ = actor

	current, err := s.load(ctx)
	if err != nil {
		return nil, err
	}

	name := strings.TrimSpace(in.Name)
	if name == "" {
		return nil, domain.NewValidation("name", "required")
	}
	if len(name) > 200 {
		return nil, domain.NewValidationf("name", "too_long", "200 characters maximum")
	}

	code := strings.ToUpper(strings.TrimSpace(in.Code))
	if !facilityCodePattern.MatchString(code) {
		return nil, domain.NewValidationf("code", "invalid",
			"Use 2–10 uppercase letters or digits, e.g. SCH or URPHC")
	}
	if code != current.Code && current.HasIssuedDocuments {
		return nil, domain.Public(domain.ErrValidation,
			"Facility code cannot be changed after documents have been issued — it prefixes every patient, visit, invoice, receipt and referral number. Only the name and contact details can be edited now.")
	}

	currencyCode := strings.ToUpper(strings.TrimSpace(in.CurrencyCode))
	if !currencyPattern.MatchString(currencyCode) {
		return nil, domain.NewValidation("currencyCode", "invalid")
	}
	timezone := strings.TrimSpace(in.Timezone)
	if timezone == "" {
		return nil, domain.NewValidation("timezone", "required")
	}
	if len(timezone) > 64 {
		return nil, domain.NewValidation("timezone", "too_long")
	}

	lga := nullableString(in.LGA)
	state := nullableString(in.State)
	address := nullableString(in.Address)
	phone := nullableString(in.Phone)

	_, err = s.pool.Exec(ctx, `
		UPDATE facilities
		   SET name = $2,
		       code = $3,
		       lga = $4,
		       state = $5,
		       address = $6,
		       phone = $7,
		       currency_code = $8,
		       timezone = $9,
		       updated_at = $10,
		       updated_by = $11,
		       revision = revision + 1,
		       server_rev = server_rev + 1
		 WHERE id = $1 AND deleted_at IS NULL`,
		current.ID, name, code, lga, state, address, phone, currencyCode, timezone, s.now(), in.ActorID)
	if err != nil {
		return nil, err
	}
	return s.load(ctx)
}

func (s *Facilities) load(ctx context.Context) (*FacilitySettings, error) {
	var f FacilitySettings
	err := s.pool.QueryRow(ctx, `
		SELECT id, name, code, lga, state, address, phone,
		       currency_code, currency_minor_units, timezone, is_active
		  FROM facilities
		 WHERE deleted_at IS NULL
		 ORDER BY created_at
		 LIMIT 1`).Scan(
		&f.ID, &f.Name, &f.Code, &f.LGA, &f.State, &f.Address, &f.Phone,
		&f.CurrencyCode, &f.CurrencyMinorUnits, &f.Timezone, &f.IsActive,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domain.ErrNotFound
		}
		return nil, err
	}
	docs, err := s.issuedDocumentCount(ctx)
	if err != nil {
		return nil, err
	}
	f.HasIssuedDocuments = docs > 0
	return &f, nil
}

func (s *Facilities) issuedDocumentCount(ctx context.Context) (int64, error) {
	var count int64
	err := s.pool.QueryRow(ctx, `
		SELECT
		  (SELECT count(*) FROM patients WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM encounters WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM invoices WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM payments WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM lab_orders WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM prescriptions WHERE deleted_at IS NULL) +
		  (SELECT count(*) FROM referrals WHERE deleted_at IS NULL)`).Scan(&count)
	return count, err
}

func (s *Facilities) requireAdmin(ctx context.Context, actorID uuid.UUID) (*domain.User, error) {
	actor, err := s.users.FindByID(ctx, s.pool, actorID)
	if err != nil {
		return nil, err
	}
	if !actor.IsActive || !domain.HasRole(actor.Roles, domain.RoleAdmin) {
		return nil, domain.Public(domain.ErrForbidden, "Administrator access is required.")
	}
	return actor, nil
}

func nullableString(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}
