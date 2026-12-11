package api

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"net/http"
	"strings"
)

func (s *Server) projectAdmin(w http.ResponseWriter, r *http.Request, project string) bool {
	p := principalFrom(r)
	if p.admin {
		return s.AuthorizeProject(w, r, project)
	}
	if p.human.ID != "" {
		role, err := s.Store.MemberRole(r.Context(), project, p.human.ID)
		if err == nil && role == "admin" {
			return s.AuthorizeProject(w, r, project)
		}
	}
	shared.Error(w, 403, "PROJECT_ADMIN_REQUIRED")
	return false
}
func (s *Server) ensureCreator(w http.ResponseWriter, r *http.Request, project string) bool {
	p := principalFrom(r)
	if p.human.ID == "" {
		return true
	}
	members, err := s.Store.ProjectMembers(r.Context(), project)
	if err != nil {
		storageFailure.write(w, err)
		return false
	}
	// Never resurrect a revoked creator by replaying project creation.
	if len(members) > 0 {
		return s.AuthorizeProject(w, r, project)
	}
	err = s.Store.SaveMember(r.Context(), store.ProjectMember{ProjectID: project, Email: p.human.Email, UserID: p.human.ID, Role: "admin", Status: "active"}, 0, "", true)
	if err != nil {
		membershipFailure.write(w, err)
		return false
	}
	return true
}
func (s *Server) registerMembership(mux *shared.ManagementMux) {
	shared.GetProjectInvitations.Register(mux, handleRequest(s.getProjectInvitations))
	shared.PostProjectAcceptInvitation.Register(mux, handleRequest(s.postProjectAcceptInvitation))
	shared.GetProjectMembers.Register(mux, handleRequest(s.getProjectMembers))
	shared.PostProjectMembers.Register(mux, handleRequest(s.postProjectMembers))
}

func (s *Server) getProjectInvitations(w http.ResponseWriter, r *http.Request) error {
	p := principalFrom(r)
	if p.human.ID == "" {
		shared.JSON(w, 200, map[string]any{"items": []any{}})
		return nil
	}
	items, err := s.Store.Invitations(r.Context(), p.human.Email)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) postProjectAcceptInvitation(w http.ResponseWriter, r *http.Request) error {
	p := principalFrom(r)
	if p.human.ID == "" {
		shared.Error(w, 403, "HUMAN_IDENTITY_REQUIRED")
		return nil
	}
	var in struct {
		Revision int `json:"revision"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	err := s.Store.AcceptInvitation(r.Context(), r.PathValue("id"), p.human.Email, p.human.ID, in.Revision)
	if err != nil {
		return membershipFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]bool{"accepted": true})
	return nil
}

func (s *Server) getProjectMembers(w http.ResponseWriter, r *http.Request) error {
	project := r.PathValue("id")
	if !s.AuthorizeProject(w, r, project) {
		return nil
	}
	items, err := s.Store.ProjectMembers(r.Context(), project)
	if err != nil {
		return storageFailure.wrap(err)
	}
	p := principalFrom(r)
	role, _ := s.Store.MemberRole(r.Context(), project, p.human.ID)
	shared.JSON(w, 200, map[string]any{"items": items, "can_manage": p.admin || role == "admin", "user_id": p.human.ID})
	return nil
}

func (s *Server) postProjectMembers(w http.ResponseWriter, r *http.Request) error {
	project := r.PathValue("id")
	if !s.projectAdmin(w, r, project) {
		return nil
	}
	var in struct {
		Email    string `json:"email"`
		Role     string `json:"role"`
		Revision int    `json:"revision"`
		Action   string `json:"action"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if !shared.ValidHuman(shared.HumanIdentity{ID: "user_validation", Email: in.Email}) || (in.Role != "admin" && in.Role != "member") || (in.Action != "invite" && in.Action != "revoke") || in.Revision < 0 {
		return invalidRequest
	}
	members, err := s.Store.ProjectMembers(r.Context(), project)
	if err != nil {
		return storageFailure.wrap(err)
	}
	m := store.ProjectMember{ProjectID: project, Email: in.Email, Role: in.Role, Status: "invited"}
	for _, old := range members {
		if old.Email == in.Email && old.Status == "active" {
			m.UserID = old.UserID
			m.Status = "active"
		}
	}
	if in.Action == "revoke" {
		m.Status = "revoked"
	}
	p := principalFrom(r)
	if err = s.Store.SaveMember(r.Context(), m, in.Revision, p.human.ID, p.admin); err != nil {
		return membershipFailure.wrap(err)
	}
	m.Revision = in.Revision + 1
	shared.JSON(w, 200, m)
	return nil
}
