package service

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/mikedalu/phc-records/api/internal/domain"
)

// The workflow state machine.
//
// ═══ ONE MAP, TWO AUDIENCES ═══
//
// This is the authority for the API, and the client renders the buttons from the
// same rules. If the client had its own copy, a stage the server refuses would
// still be offered as a button, and a clerk would learn to distrust the screen.
//
// The transitions are deliberately narrow. "Any stage to any stage" is not a
// state machine, it is a comment.
var allowedTransitions = map[string][]string{
	domain.StageRegistered:     {domain.StageVitalsDone},
	domain.StageVitalsDone:     {domain.StageAwaitingDoctor},
	domain.StageAwaitingDoctor: {domain.StageInConsultation},
	domain.StageInConsultation: {
		domain.StageAwaitingLab, domain.StageAwaitingDrugPay,
		domain.StageAwaitingPharm, domain.StageAdmitted, domain.StageClosed,
	},
	domain.StageAwaitingLab:     {domain.StageAwaitingLabPay, domain.StageLabDone},
	domain.StageAwaitingLabPay:  {domain.StageAwaitingLab},
	domain.StageLabDone:         {domain.StageAwaitingDoctor},
	domain.StageAwaitingDrugPay: {domain.StageAwaitingPharm},
	domain.StageAwaitingPharm:   {domain.StagePharmacyDone},
	domain.StagePharmacyDone:    {domain.StageClosed},
	domain.StageAdmitted:        {domain.StageClosed},
}

// CanTransition reports whether `to` is reachable from `from`.
func CanTransition(from, to string) bool {
	for _, candidate := range allowedTransitions[from] {
		if candidate == to {
			return true
		}
	}
	return false
}

// NextStages lists what the workflow permits from here. The UI renders exactly
// this, so a button can never offer an illegal move.
func NextStages(from string) []string {
	out := make([]string, 0, 4)
	for _, stage := range allowedTransitions[from] {
		out = append(out, stage)
	}
	return out
}

// stageRoles names who may perform a transition INTO a stage.
//
// Coarse on purpose: the fine-grained rule ("only the attending doctor") is a
// service check with data we do not have yet. This map stops the obvious
// mistakes — a cashier moving a patient into consultation — and the service
// still verifies the actor is active and holds a clinical role.
var stageRoles = map[string][]domain.Role{
	domain.StageVitalsDone:      {domain.RoleNurse, domain.RoleDoctor, domain.RoleAdmin},
	domain.StageAwaitingDoctor:  {domain.RoleNurse, domain.RoleDoctor, domain.RoleFrontDesk, domain.RoleAdmin},
	domain.StageInConsultation:  {domain.RoleDoctor, domain.RoleAdmin},
	domain.StageAwaitingLab:     {domain.RoleDoctor, domain.RoleAdmin},
	domain.StageAwaitingLabPay:  {domain.RoleNurse, domain.RoleDoctor, domain.RoleCashier, domain.RoleAdmin},
	domain.StageLabDone:         {domain.RoleLabScientist, domain.RoleAdmin},
	domain.StageAwaitingDrugPay: {domain.RoleDoctor, domain.RoleAdmin},
	domain.StageAwaitingPharm:   {domain.RoleCashier, domain.RoleAdmin},
	domain.StagePharmacyDone:    {domain.RolePharmacist, domain.RoleAdmin},
	domain.StageAdmitted:        {domain.RoleDoctor, domain.RoleNurse, domain.RoleAdmin},
	domain.StageClosed:          {domain.RoleDoctor, domain.RoleNurse, domain.RoleAdmin},
}

// StageAllowedForAnyRole reports whether ANY of the user's roles may move a
// patient into a stage.
//
// This is the function the service must use. Checking only PrimaryRole() is a
// real bug: a nurse who also holds `doctor` has PrimaryRole doctor, and a stage
// allowed for nurses but not doctors would be refused for no reason.
func StageAllowedForAnyRole(stage string, roles []domain.Role) bool {
	for _, role := range roles {
		if StageAllowedForRole(stage, role) {
			return true
		}
	}
	return false
}

// StageAllowedForRole reports whether this role may move a patient INTO a stage.
func StageAllowedForRole(stage string, role domain.Role) bool {
	allowed, known := stageRoles[stage]
	if !known {
		return false
	}
	for _, candidate := range allowed {
		if candidate == role {
			return true
		}
	}
	return false
}

// KnownStage reports whether a stage string is in the state machine.
func KnownStage(stage string) bool {
	_, ok := allowedTransitions[stage]
	if ok {
		return true
	}
	switch stage {
	case domain.StageClosed:
		return true
	}
	return false
}

// eventStageAllowed permits the stage consequences of an authorised station
// event (lab result returning to doctor, cashier paying a lab bill, pharmacy
// finishing the last dispense) even when the station's role is not the role
// that manually moves a queue card into that stage.
func eventStageAllowed(from, to string, roles []domain.Role) bool {
	switch {
	case from == domain.StageLabDone && to == domain.StageAwaitingDoctor:
		return domain.HasAnyRole(roles, domain.RoleLabScientist, domain.RoleAdmin)
	case from == domain.StageAwaitingLabPay && to == domain.StageAwaitingLab:
		return domain.HasAnyRole(roles, domain.RoleCashier, domain.RoleAdmin)
	case from == domain.StagePharmacyDone && to == domain.StageClosed:
		return domain.HasAnyRole(roles, domain.RolePharmacist, domain.RoleAdmin)
	}
	return false
}

// CanActorReachStage reports whether the actor may move an encounter from one
// stage to another along legal transitions. Multi-hop event chains (the lab
// completing a result is awaiting_lab -> lab_done -> awaiting_doctor) are
// allowed when every hop is either a role-allowed stage or an event consequence.
func CanActorReachStage(from, to string, roles []domain.Role) bool {
	if from == to {
		return true
	}
	seen := map[string]bool{from: true}
	queue := []string{from}
	for len(queue) > 0 {
		stage := queue[0]
		queue = queue[1:]
		for _, next := range allowedTransitions[stage] {
			if seen[next] {
				continue
			}
			if !StageAllowedForAnyRole(next, roles) && !eventStageAllowed(stage, next, roles) {
				continue
			}
			if next == to {
				return true
			}
			seen[next] = true
			queue = append(queue, next)
		}
	}
	return false
}

// validateEncounterSyncOperation is the sync twin of Encounters.Transition. A
// tampered or out-of-date client cannot push an illegal stage change or let a
// non-clinical role move a patient into another role's stage, even though the
// sync applier otherwise trusts row values.
func validateEncounterSyncOperation(
	ctx context.Context,
	tx pgx.Tx,
	in applyContext,
	found bool,
) (string, bool, error) {
	stageRaw, hasStage := in.op.Payload["workflowStage"]
	newStage := ""
	if hasStage {
		value, ok := stageRaw.(string)
		if !ok {
			return "validation:workflowStage", true, nil
		}
		newStage = strings.TrimSpace(value)
		if !KnownStage(newStage) {
			return "validation:workflowStage", true, nil
		}
	}

	if !found {
		// New encounters start at the front of the queue. A device cannot
		// fabricate a visit directly into consultation/admitted/closed.
		if !hasStage || newStage != domain.StageRegistered {
			return "validation:workflowStage", true, nil
		}
		if statusRaw, present := in.op.Payload["status"]; present {
			status, ok := statusRaw.(string)
			if !ok || status != "active" {
				return "validation:status", true, nil
			}
		}
		return "", false, nil
	}

	var currentStage, currentStatus, currentPatientID string
	err := tx.QueryRow(ctx,
		`SELECT workflow_stage, status, patient_id::text FROM encounters WHERE id = $1`, in.rowID,
	).Scan(&currentStage, &currentStatus, &currentPatientID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "validation:workflowStage", true, nil
		}
		return "", false, err
	}

	if patientRaw, present := in.op.Payload["patientId"]; present {
		patientID, ok := patientRaw.(string)
		if !ok || patientID != currentPatientID {
			return "validation:patientId", true, nil
		}
	}

	effectiveStage := currentStage
	if hasStage {
		effectiveStage = newStage
	}
	if hasStage && effectiveStage != currentStage {
		if currentStatus != "active" {
			return "validation:encounter_closed", true, nil
		}
		if !CanActorReachStage(currentStage, effectiveStage, in.actor.Roles) {
			return "forbidden:workflow_transition", true, nil
		}
	}

	effectiveStatus := currentStatus
	if statusRaw, present := in.op.Payload["status"]; present {
		status, ok := statusRaw.(string)
		if !ok || (status != "active" && status != "closed" && status != "cancelled") {
			return "validation:status", true, nil
		}
		effectiveStatus = status
	}
	if hasStage || effectiveStage != currentStage || effectiveStatus != currentStatus {
		if (effectiveStage == domain.StageClosed) != (effectiveStatus == "closed") {
			return "validation:status", true, nil
		}
	}

	return "", false, nil
}
