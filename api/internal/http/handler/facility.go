package handler

import (
	"github.com/gin-gonic/gin"

	"github.com/mikedalu/phc-records/api/internal/http/httpx"
	"github.com/mikedalu/phc-records/api/internal/http/middleware"
	"github.com/mikedalu/phc-records/api/internal/service"
)

type Facility struct {
	svc *service.Facilities
}

func NewFacility(svc *service.Facilities) *Facility { return &Facility{svc: svc} }

type facilityDTO struct {
	ID                 string  `json:"id"`
	Name               string  `json:"name"`
	Code               string  `json:"code"`
	LGA                *string `json:"lga"`
	State              *string `json:"state"`
	Address            *string `json:"address"`
	Phone              *string `json:"phone"`
	CurrencyCode       string  `json:"currencyCode"`
	CurrencyMinorUnits int16   `json:"currencyMinorUnits"`
	Timezone           string  `json:"timezone"`
	IsActive           bool    `json:"isActive"`
	HasIssuedDocuments bool    `json:"hasIssuedDocuments"`
}

func toFacilityDTO(f *service.FacilitySettings) facilityDTO {
	return facilityDTO{
		ID:                 f.ID.String(),
		Name:               f.Name,
		Code:               f.Code,
		LGA:                f.LGA,
		State:              f.State,
		Address:            f.Address,
		Phone:              f.Phone,
		CurrencyCode:       f.CurrencyCode,
		CurrencyMinorUnits: f.CurrencyMinorUnits,
		Timezone:           f.Timezone,
		IsActive:           f.IsActive,
		HasIssuedDocuments: f.HasIssuedDocuments,
	}
}

func (h *Facility) Get(c *gin.Context) {
	actor, ok := middleware.ActorFrom(c)
	if !ok {
		httpx.Unauthorized(c, "UNAUTHENTICATED", "Authentication required.")
		return
	}
	f, err := h.svc.GetFacility(c.Request.Context(), actor.UserID)
	if err != nil {
		httpx.Error(c, err)
		return
	}
	httpx.OK(c, gin.H{"facility": toFacilityDTO(f)})
}

type updateFacilityRequest struct {
	Name         string `json:"name"`
	Code         string `json:"code"`
	LGA          string `json:"lga"`
	State        string `json:"state"`
	Address      string `json:"address"`
	Phone        string `json:"phone"`
	CurrencyCode string `json:"currencyCode"`
	Timezone     string `json:"timezone"`
}

func (h *Facility) Update(c *gin.Context) {
	actor, ok := middleware.ActorFrom(c)
	if !ok {
		httpx.Unauthorized(c, "UNAUTHENTICATED", "Authentication required.")
		return
	}
	var req updateFacilityRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httpx.BadRequest(c, "MALFORMED_REQUEST", "Request body must be valid JSON.", nil)
		return
	}
	updated, err := h.svc.UpdateFacility(c.Request.Context(), service.UpdateFacilityInput{
		ActorID:      actor.UserID,
		Name:         req.Name,
		Code:         req.Code,
		LGA:          req.LGA,
		State:        req.State,
		Address:      req.Address,
		Phone:        req.Phone,
		CurrencyCode: req.CurrencyCode,
		Timezone:     req.Timezone,
	})
	if err != nil {
		httpx.Error(c, err)
		return
	}
	httpx.OK(c, gin.H{"facility": toFacilityDTO(updated)})
}
