package api

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strconv"

	"github.com/mailcubby/mailcubby/internal/auth"
	"github.com/mailcubby/mailcubby/internal/config"
	"github.com/mailcubby/mailcubby/internal/store"
)

//go:embed openapi.yaml
var openAPISpec []byte

type metaFeatures struct {
	RemoteImages     string `json:"remote_images"`
	RecipientRouting bool   `json:"recipient_routing"`
	InlinePDF        bool   `json:"inline_pdf"`
	LinkCheck        bool   `json:"link_check"`
	MCP              bool   `json:"mcp"`
}

type smtpConnectionInfo struct {
	Host    string `json:"host"`
	Port    int    `json:"port"`
	TLSMode string `json:"tls_mode"`
}

type metaResponse struct {
	Mode          string             `json:"mode"`
	Version       string             `json:"version"`
	InstanceName  string             `json:"instance_name"`
	SetupRequired bool               `json:"setup_required"`
	BaseURL       string             `json:"base_url"`
	Features      metaFeatures       `json:"features"`
	InboxDomain   string             `json:"inbox_domain"`
	SMTP          smtpConnectionInfo `json:"smtp"`
}

type authUserResponse struct {
	ID                int64  `json:"id"`
	Email             string `json:"email"`
	Name              string `json:"name"`
	IsAdmin           bool   `json:"is_admin"`
	CanCreateProjects bool   `json:"can_create_projects"`
}

type authMembershipResponse struct {
	Project string `json:"project"`
	Role    string `json:"role"`
}

type authTokenResponse struct {
	Scope   string  `json:"scope"`
	Project *string `json:"project,omitempty"`
}

type authMeResponse struct {
	User        authUserResponse         `json:"user"`
	CSRFToken   string                   `json:"csrf_token"`
	Memberships []authMembershipResponse `json:"memberships"`
	Token       *authTokenResponse       `json:"token,omitempty"`
}

func (s *Server) handleOpenAPI(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(openAPISpec)
}

func (s *Server) handleMeta(w http.ResponseWriter, r *http.Request) {
	instanceName := s.resolveInstanceName(r.Context())
	setupRequired := false
	if s.cfg.Mode == config.ModeServer && s.store != nil {
		count, err := s.store.CountUsers(r.Context())
		if err != nil {
			s.log.Error("count users for meta failed",
				"request_id", RequestIDFromContext(r.Context()),
				"error", err,
			)
			writeError(w, http.StatusInternalServerError, ErrCodeInternal, "internal server error", nil)
			return
		}
		setupRequired = count == 0
	}

	resp := metaResponse{
		Mode:          string(s.cfg.Mode),
		Version:       s.version,
		InstanceName:  instanceName,
		SetupRequired: setupRequired,
		BaseURL:       s.cfg.BaseURL,
		Features: metaFeatures{
			RemoteImages:     string(s.cfg.RenderRemoteImages),
			RecipientRouting: s.cfg.InboxDomain != "",
			InlinePDF:        s.cfg.RenderInlinePDF,
			LinkCheck:        s.cfg.LinkCheckEnabled,
			MCP:              s.cfg.MCPEnabled,
		},
		InboxDomain: s.cfg.InboxDomain,
		SMTP:        s.smtpConnectionInfo(),
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	principal := PrincipalFromContext(r.Context())

	var memberships []authMembershipResponse
	if s.cfg.Mode == config.ModeLocal || principal.IsAdmin {
		projects, err := s.store.ListProjects(r.Context())
		if err != nil {
			s.log.Error("list projects for auth/me failed",
				"request_id", RequestIDFromContext(r.Context()),
				"error", err,
			)
			writeError(w, http.StatusInternalServerError, ErrCodeInternal, "internal server error", nil)
			return
		}
		memberships = make([]authMembershipResponse, 0, len(projects))
		for _, p := range projects {
			if principal.Kind == auth.PrincipalToken && principal.TokenProjectID != nil && *principal.TokenProjectID != p.ID {
				continue
			}
			role := string(auth.RoleOwner)
			if principal.Kind == auth.PrincipalToken {
				role = string(auth.EffectiveTokenRole(auth.RoleAdmin, principal.TokenScope))
			}
			memberships = append(memberships, authMembershipResponse{
				Project: p.Slug,
				Role:    role,
			})
		}
	} else {
		rows, err := s.store.ListMembershipsByUser(r.Context(), principal.UserID)
		if err != nil {
			s.log.Error("list memberships for auth/me failed",
				"request_id", RequestIDFromContext(r.Context()),
				"user_id", principal.UserID,
				"error", err,
			)
			writeError(w, http.StatusInternalServerError, ErrCodeInternal, "internal server error", nil)
			return
		}
		memberships = make([]authMembershipResponse, 0, len(rows))
		for _, m := range rows {
			if principal.Kind == auth.PrincipalToken && principal.TokenProjectID != nil && *principal.TokenProjectID != m.ProjectID {
				continue
			}
			role := m.Role
			if principal.Kind == auth.PrincipalToken {
				role = string(auth.EffectiveTokenRole(auth.Role(m.Role), principal.TokenScope))
			}
			memberships = append(memberships, authMembershipResponse{
				Project: m.ProjectSlug,
				Role:    role,
			})
		}
	}

	var tokenInfo *authTokenResponse
	if principal.Kind == auth.PrincipalToken {
		tokenInfo = &authTokenResponse{
			Scope:   principal.TokenScope,
			Project: principal.TokenProjectSlug,
		}
	}

	writeJSON(w, http.StatusOK, authMeResponse{
		User: authUserResponse{
			ID:                principal.UserID,
			Email:             principal.Email,
			Name:              principal.Name,
			IsAdmin:           principal.IsAdmin,
			CanCreateProjects: principal.CanCreateProjects,
		},
		CSRFToken:   principal.CSRFToken,
		Memberships: memberships,
		Token:       tokenInfo,
	})
}

func (s *Server) resolveInstanceName(ctx context.Context) string {
	setting, err := s.store.GetSetting(ctx, "instance_name")
	if err == nil {
		var name string
		if jsonErr := json.Unmarshal([]byte(setting.Value), &name); jsonErr == nil && name != "" {
			return name
		}
	} else if !errors.Is(err, store.ErrNotFound) {
		s.log.Warn("failed to read instance_name setting", "error", err)
	}
	return s.cfg.InstanceName
}

func (s *Server) smtpConnectionInfo() smtpConnectionInfo {
	tlsMode := "none"
	if s.cfg.SMTPTLSCert != "" && s.cfg.SMTPTLSKey != "" {
		tlsMode = "starttls"
		if s.cfg.SMTPSAddr != "" {
			if _, portStr, err := net.SplitHostPort(s.cfg.SMTPSAddr); err == nil {
				if p, err := strconv.Atoi(portStr); err == nil && p == s.cfg.SMTPPublicPort {
					tlsMode = "tls"
				}
			}
		}
	}
	return smtpConnectionInfo{
		Host:    s.cfg.SMTPPublicHost,
		Port:    s.cfg.SMTPPublicPort,
		TLSMode: tlsMode,
	}
}
