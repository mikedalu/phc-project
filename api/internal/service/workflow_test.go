package service

import (
	"testing"

	"github.com/mikedalu/phc-records/api/internal/domain"
)

func TestCanActorReachStageHonoursRolesAndEventChains(t *testing.T) {
	cases := []struct {
		name string
		from string
		to   string
		role domain.Role
		want bool
	}{
		{"doctor opens consultation", domain.StageAwaitingDoctor, domain.StageInConsultation, domain.RoleDoctor, true},
		{"nurse cannot open consultation", domain.StageAwaitingDoctor, domain.StageInConsultation, domain.RoleNurse, false},
		{"lab scientist returns result to doctor via lab_done", domain.StageAwaitingLab, domain.StageAwaitingDoctor, domain.RoleLabScientist, true},
		{"lab scientist cannot close visit", domain.StageAwaitingLab, domain.StageClosed, domain.RoleLabScientist, false},
		{"cashier advances paid prescription to pharmacy", domain.StageAwaitingDrugPay, domain.StageAwaitingPharm, domain.RoleCashier, true},
		{"cashier cannot close visit via legal chain", domain.StageAwaitingDrugPay, domain.StageClosed, domain.RoleCashier, false},
		{"pharmacist closes after pharmacy done", domain.StagePharmacyDone, domain.StageClosed, domain.RolePharmacist, true},
		{"pharmacist cannot skip to pharmacy done from lab", domain.StageAwaitingLab, domain.StagePharmacyDone, domain.RolePharmacist, false},
		{"doctor closes consultation", domain.StageInConsultation, domain.StageClosed, domain.RoleDoctor, true},
		{"front desk cannot record clinical stage", domain.StageRegistered, domain.StageAwaitingDoctor, domain.RoleFrontDesk, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanActorReachStage(tc.from, tc.to, []domain.Role{tc.role}); got != tc.want {
				t.Fatalf("CanActorReachStage(%s, %s, %s) = %v, want %v", tc.from, tc.to, tc.role, got, tc.want)
			}
		})
	}
}

func TestKnownStage(t *testing.T) {
	if !KnownStage(domain.StageRegistered) || !KnownStage(domain.StageClosed) {
		t.Fatal("registered and closed must be known stages")
	}
	if KnownStage("teleported") {
		t.Fatal("unknown stage must be rejected")
	}
}
