package api

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
)

// Profile selection is an unordered set, including for idempotent retries.
func connectionProfileIDs(id string, ids []string) ([]string, error) {
	invalid := shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_CONNECTION_PROFILE"}
	if id != "" {
		if ids != nil {
			return nil, invalid
		}
		ids = []string{id}
	}
	if len(ids) > 32 {
		return nil, invalid
	}
	slices.Sort(ids)
	for i, id := range ids {
		if !shared.ValidID(id) || (i > 0 && ids[i-1] == id) {
			return nil, invalid
		}
	}
	return ids, nil
}

func (s *Server) selectConnectionProfiles(ctx context.Context, actor principal, w *shared.Workspace, ids []string) error {
	w.ConnectionProfileID, w.ConnectionProfileRevision = "", 0
	w.ConnectionProfileIDs, w.ConnectionProfileRevisions = ids, nil
	if err := s.Service.ResolveConnectionProfiles(ctx, w); err != nil {
		return err
	}
	if !actor.admin && w.EffectiveConnections().Mode == "open" {
		return shared.CodedError{Status: http.StatusForbidden, Code: "FORBIDDEN"}
	}
	return nil
}

func (s *Server) registerConnectionProfiles(mux *shared.ManagementMux) {
	shared.GetConnectionProfiles.Register(mux, handleRequest(s.getConnectionProfiles))

	shared.PostConnectionProfileDelete.Register(mux, handleRequest(s.postConnectionProfileDelete))
	shared.PostConnectionProfiles.Register(mux, s.saveConnectionProfile)
	shared.PostConnectionProfile.Register(mux, s.saveConnectionProfile)
}

func (s *Server) getConnectionProfiles(w http.ResponseWriter, r *http.Request) error {
	profiles, err := s.Store.ConnectionProfiles(r.Context())
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": profiles})
	return nil
}

func (s *Server) postConnectionProfileDelete(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	var input struct {
		Revision int `json:"revision"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	id := r.PathValue("id")
	if !shared.ValidID(id) || input.Revision < 1 {
		return invalidRequest
	}
	if err := s.Store.DeleteConnectionProfile(r.Context(), id, input.Revision); err != nil {
		switch {
		case errors.Is(err, store.ErrProfileInUse):
			shared.Error(w, 409, "CONNECTION_PROFILE_IN_USE")
		case errors.Is(err, store.ErrProfileConflict):
			shared.Error(w, 409, "PROFILE_REVISION_CONFLICT")
		default:
			storageFailure.write(w, err)
		}
		return nil
	}
	shared.JSON(w, 200, map[string]bool{"deleted": true})
	return nil
}

func (s *Server) saveConnectionProfile(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var input struct {
		Name        string                  `json:"name"`
		Description string                  `json:"description"`
		Policy      shared.ConnectionPolicy `json:"policy"`
		Revision    int                     `json:"revision"`
	}
	if !decodeRouteBody(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len(input.Name) > 80 || len(input.Description) > 500 || strings.ContainsAny(input.Name+input.Description, "\r\n\x00") || !input.Policy.ValidProfile() {
		requestFailure.write(w, invalidRequest)
		return
	}
	id := r.PathValue("id")
	expected := input.Revision
	status := createStatus(id == "")
	if id == "" {
		if expected != 0 {
			requestFailure.write(w, invalidRequest)
			return
		}
		id = shared.NewID("np_")
	} else if !shared.ValidID(id) || expected < 1 {
		requestFailure.write(w, invalidRequest)
		return
	}
	p := shared.ConnectionProfile{ID: id, Name: input.Name, Description: input.Description, Policy: input.Policy, Revision: expected + 1, UpdatedAt: s.now()}
	if err := s.Store.SaveConnectionProfile(r.Context(), p, expected); err != nil {
		if errors.Is(err, store.ErrProfileConflict) {
			shared.Error(w, 409, "PROFILE_REVISION_CONFLICT")
		} else {
			storageFailure.write(w, err)
		}
		return
	}
	shared.JSON(w, status, p)
}
