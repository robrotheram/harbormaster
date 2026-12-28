package api

import (
	"agent-workbench/internal/forge"
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type boardCard struct {
	store.BoardItem
	Work      shared.WorkItem `json:"work"`
	Dirty     bool            `json:"dirty"`
	Attention bool            `json:"attention"`
}

func newBoardCard(b store.BoardItem, work shared.WorkItem) boardCard {
	b = b.Effective(work)
	attention := work.State == "failed" || work.State == "blocked" || work.State == "cancelled" || work.State == "unknown"
	return boardCard{BoardItem: b, Work: work, Dirty: b.Dirty(), Attention: attention}
}
func (s *Server) boardForge(ctx context.Context, id string) (forge.Client, string, error) {
	connections, err := s.Store.ForgeConnections(ctx)
	if err != nil {
		return forge.Client{}, "", shared.CodedError{Status: http.StatusBadGateway, Code: "STORAGE_UNAVAILABLE"}
	}
	for _, c := range connections {
		if c.ID == id {
			hosts, err := s.forgeHosts(ctx)
			if err != nil {
				return forge.Client{}, "", err
			}
			for _, h := range hosts {
				if h.Name == c.Host {
					return forge.Client{Host: h, HTTP: s.cfg.ForgeHTTP}, c.Repository, nil
				}
			}
			return forge.Client{}, "", shared.CodedError{Status: http.StatusBadGateway, Code: "FORGE_HOST_REQUIRED"}
		}
	}
	return forge.Client{}, "", shared.CodedError{Status: http.StatusBadGateway, Code: "FORGE_CONNECTION_REMOVED"}
}
func (s *Server) registerBoard(mux *shared.ManagementMux) {
	s.registerBoardStart(mux)
	shared.PostBoard.Register(mux, handleRequest(s.postBoard))
	shared.GetBoard.Register(mux, handleRequest(s.getBoard))

	shared.PostBoardByID.Register(mux, s.updateBoard)
	shared.PostBoardByIDSync.Register(mux, s.updateBoard)
}

func (s *Server) postBoard(w http.ResponseWriter, r *http.Request) error {
	var in shared.BoardCreate
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	card, created, err := s.createBoardCard(r, in)
	if err != nil {
		return err
	}
	shared.JSON(w, createStatus(created), card)
	return nil
}

// Both the dashboard and confirmed Matrix drafts use the same validation,
// idempotency claim and planned-task transaction after project authorization.
func (s *Server) createBoardCard(r *http.Request, in shared.BoardCreate) (boardCard, bool, error) {
	repo := s.workRepository()
	in.Title = strings.TrimSpace(in.Title)
	if !shared.ValidID(in.ProjectID) || !shared.ValidKey(in.IdempotencyKey) || in.Title == "" || len(in.Title) > 256 || strings.ContainsAny(in.Title, "\r\n\x00") || !utf8.ValidString(in.Title+in.Description) || len(in.Description) > 60000 {
		return boardCard{}, false, invalidRequest
	}

	if !shared.ValidWorkKind(in.Kind) || strings.ContainsRune(in.Description, 0) {
		return boardCard{}, false, invalidRequest
	}
	locks := []string{"board-create:" + in.ProjectID + ":" + in.IdempotencyKey}
	if source := in.Review; source != nil {
		if !shared.ValidID(source.Work) || !shared.ValidID(source.Attempt) {
			return boardCard{}, false, invalidRequest
		}
		locks = append(locks, "work:"+source.Work, "feature:"+in.ProjectID)
	}
	unlock := s.operations.Lock(locks...)
	defer unlock()
	if source := in.Review; source != nil {
		item, err := repo.Work(r.Context(), in.ProjectID, source.Work)
		if err != nil {
			return boardCard{}, false, workFailure.wrap(err)
		}
		if item.LatestAttemptID != source.Attempt {
			return boardCard{}, false, featureError("WORK_STATE_CONFLICT")
		}
		if _, err := s.currentReview(r.Context(), item, source.Version); err != nil {
			return boardCard{}, false, err
		}
	}
	fingerprint, _ := json.Marshal(in)
	hash := sha256.Sum256(fingerprint)
	if err := repo.ClaimWorkRequest(r.Context(), in.ProjectID, in.IdempotencyKey, hex.EncodeToString(hash[:])); err != nil {
		if errors.Is(err, orchestration.ErrConflict) {
			return boardCard{}, false, featureError("IDEMPOTENCY_CONFLICT")
		}
		return boardCard{}, false, workFailure.wrap(err)
	}
	p := principalFrom(r)
	work, created, err := s.Store.CreatePlannedTask(r.Context(), in, p.human.ID, nil, s.now())
	if err != nil {
		return boardCard{}, false, workFailure.wrap(err)
	}
	b, err := s.Store.BoardItem(r.Context(), in.ProjectID, work.ID)
	if err != nil {
		return boardCard{}, false, workFailure.wrap(err)
	}
	return newBoardCard(b, workForReader(principalFrom(r), work)), created, nil
}

func (s *Server) getBoard(w http.ResponseWriter, r *http.Request) error {
	project, after, ok := s.workListParams(w, r)
	if !ok {
		return nil
	}
	work, next, err := s.workItemsForViewer(r, project, after)
	if err != nil {
		return workFailure.wrap(err)
	}
	ids := make([]string, len(work))
	for i := range work {
		ids[i] = work[i].ID
	}
	board, err := s.Store.BoardItems(r.Context(), project, ids...)
	if err != nil {
		return workFailure.wrap(err)
	}
	cards := make([]boardCard, len(work))
	for i, item := range work {
		cards[i] = newBoardCard(board[i], item)
	}
	shared.JSON(w, 200, struct {
		Items []boardCard `json:"items"`
		Next  string      `json:"next,omitempty"`
	}{cards, next})
	return nil
}

func (s *Server) updateBoard(w http.ResponseWriter, r *http.Request) {
	repo := s.workRepository()
	var in boardUpdate
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return
	}
	if in.ProjectID == "" || !shared.ValidID(r.PathValue("id")) || in.Revision < 0 {
		requestFailure.write(w, invalidRequest)
		return
	}
	sync := strings.HasSuffix(r.URL.Path, "/sync")
	if sync && !s.admin(w, r) {
		return
	}
	unlock := s.operations.Lock("board:" + r.PathValue("id"))
	defer unlock()
	work, err := repo.Work(r.Context(), in.ProjectID, r.PathValue("id"))
	if err != nil {
		workFailure.write(w, err)
		return
	}
	if visible, err := s.visibleWork(r, work); err != nil {
		storageFailure.write(w, err)
		return
	} else if !visible {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	b, err := s.Store.BoardItem(r.Context(), in.ProjectID, work.ID)
	if err != nil {
		workFailure.write(w, err)
		return
	}
	b = b.Effective(work)
	// A title-only edit must preserve the current stage even when a run
	// changed state after the dashboard last fetched the card.
	if !sync && in.Stage == "" && in.Title != nil {
		in.Stage = b.Stage
	}
	moveWork := !sync && in.Stage != b.Stage && in.Stage != "archived" && ((store.BoardStage(work.State) == "done" && in.Stage != "done") || work.State == "planned" || work.State == "in_progress" || work.State == "awaiting_review")
	if b.Revision != in.Revision {
		shared.Error(w, 409, "BOARD_REVISION_CONFLICT")
		return
	}
	save := func() bool { return s.saveBoardRevision(w, r, &b, in.Revision) }
	if !sync && in.Description != nil && (len(*in.Description) > 60000 || !utf8.ValidString(*in.Description) || strings.ContainsRune(*in.Description, 0)) {
		requestFailure.write(w, invalidRequest)
		return
	}
	if sync {
		if !s.syncBoardIssue(w, r, &b, in, save) {
			return
		}
	} else if !s.editBoardCard(w, r, &b, in, work, repo) {
		return
	}
	if moveWork {
		work, err = s.Store.MoveBoardWork(r.Context(), b, in.Revision, work, s.now())
		if err != nil {
			if errors.Is(err, store.ErrBoardConflict) {
				shared.Error(w, 409, "BOARD_REVISION_CONFLICT")
			} else {
				workFailure.write(w, err)
			}
			return
		}
		b.Revision = in.Revision + 1
		shared.JSON(w, 200, newBoardCard(b, workForReader(principalFrom(r), work)))
		return
	}
	// Repository metadata cannot undo a local review outcome either.
	b = b.Effective(work)
	if save() {
		shared.JSON(w, 200, newBoardCard(b, workForReader(principalFrom(r), work)))
	}
}

type boardUpdate struct {
	OwnerID             *string            `json:"owner_id"`
	Owner               *string            `json:"owner"`
	Priority            *string            `json:"priority"`
	RequireDependencies *bool              `json:"require_dependencies"`
	Dependencies        *[]string          `json:"dependencies"`
	DependencyModes     *map[string]string `json:"dependency_modes"`
	DiscardLocal        bool               `json:"discard_local"`
	ProjectID           string             `json:"project_id"`
	Revision            int                `json:"revision"`
	Stage               string             `json:"stage"`
	Title               *string            `json:"title"`
	Description         *string            `json:"description"`
	Direction           string             `json:"direction"`
}

func (s *Server) editBoardCard(w http.ResponseWriter, r *http.Request, b *store.BoardItem, in boardUpdate, work shared.WorkItem, repo orchestration.Repository) bool {
	if in.OwnerID != nil {
		b.OwnerID = *in.OwnerID
		b.Owner = ""
		if b.OwnerID != "" {
			members, err := s.Store.ProjectMembers(r.Context(), in.ProjectID)
			if err != nil {
				workFailure.write(w, err)
				return false
			}
			for _, member := range members {
				if member.UserID == b.OwnerID && member.Status == "active" {
					b.Owner = member.Email
					break
				}
			}
			if b.Owner == "" {
				shared.Error(w, 400, "ACTIVE_MEMBER_REQUIRED")
				return false
			}
		}
	}
	if in.Owner != nil && in.OwnerID == nil {
		owner := strings.TrimSpace(*in.Owner)
		if len(owner) > 160 || !utf8.ValidString(owner) || strings.ContainsAny(owner, "\r\n\x00") {
			shared.Error(w, 400, "INVALID_OWNER")
			return false
		}
		b.Owner = owner
		b.OwnerID = ""
	}
	if in.Priority != nil {
		if *in.Priority != "" && *in.Priority != "low" && *in.Priority != "normal" && *in.Priority != "high" {
			shared.Error(w, 400, "INVALID_PRIORITY")
			return false
		}
		b.Priority = *in.Priority
	}
	if in.RequireDependencies != nil {
		b.RequireDependencies = *in.RequireDependencies
	}
	if !s.updateBoardDependencies(w, r, b, in, work.ID, repo) {
		return false
	}
	if in.Description != nil {
		b.Description = in.Description
	}
	if !store.ValidBoardStage(in.Stage) {
		requestFailure.write(w, invalidRequest)
		return false
	}
	if in.Stage == "archived" && b.Stage != "archived" {
		b.ArchivedFrom = b.Stage
	}
	b.Stage = in.Stage
	if in.Title != nil {
		title := strings.TrimSpace(*in.Title)
		if title == "" || len(title) > 256 || strings.ContainsAny(title, "\r\n\x00") {
			requestFailure.write(w, invalidRequest)
			return false
		}
		b.Title = title
	}
	return true
}
func (s *Server) syncBoardIssue(w http.ResponseWriter, r *http.Request, b *store.BoardItem, in boardUpdate, save func() bool) bool {
	if b.Source == nil || (in.Direction != "pull" && in.Direction != "push") {
		requestFailure.write(w, invalidRequest)
		return false
	}
	fail := func(code string, status int) {
		b.Source.Error = code
		if save() {
			shared.Error(w, status, code)
		}
	}
	client, repository, e := s.boardForge(r.Context(), b.Source.ConnectionID)
	if e != nil {
		fail(e.Error(), 502)
		return false
	}
	remote, e := client.Get(r.Context(), repository, b.Source.Number)
	if e != nil {
		fail(e.Error(), 502)
		return false
	}
	changed := remote.Title != b.Source.Title || remote.State != b.Source.State
	descriptionChanged := b.Description != nil && (b.Source.Description == nil || remote.Body != *b.Source.Description)
	descriptionMatches := b.Description == nil || remote.Body == *b.Description
	if in.Direction == "pull" {
		if b.Dirty() && !in.DiscardLocal {
			fail("BOARD_SYNC_LOCAL_CHANGES", 409)
			return false
		}
		b.Title = remote.Title
		b.Description = &remote.Body
		if b.Stage == "archived" {
			if remote.State == "closed" {
				b.ArchivedFrom = "done"
			} else if b.ArchivedFrom == "done" {
				b.ArchivedFrom = "planned"
			}
		}
		if b.Stage != "archived" {
			if remote.State == "closed" {
				b.Stage = "done"
			} else if b.Stage == "done" {
				b.Stage = "planned"
			}
		}
	} else {
		// A retry after a lost response is safe when the remote already matches.
		desired := b.RemoteState()
		if (changed && (remote.Title != b.Title || remote.State != desired)) || (descriptionChanged && !descriptionMatches) {
			fail("BOARD_SYNC_CONFLICT", 409)
			return false
		}
		if remote.Title != b.Title || remote.State != desired || !descriptionMatches {
			remote, e = client.SaveDescription(r.Context(), repository, b.Source.Number, b.Title, b.Description, desired)
			if e != nil {
				fail(e.Error(), 502)
				return false
			}
		}
	}
	b.Source.Description = &remote.Body
	b.Source.Title = remote.Title
	b.Source.State = remote.State
	b.Source.URL = remote.URL
	b.Source.SyncedAt = s.now().UTC().Format(time.RFC3339)
	b.Source.Error = ""
	return true
}
func (s *Server) updateBoardDependencies(w http.ResponseWriter, r *http.Request, b *store.BoardItem, in boardUpdate, workID string, repo orchestration.Repository) bool {
	if in.Dependencies != nil {
		if len(*in.Dependencies) > 32 {
			shared.Error(w, 400, "INVALID_DEPENDENCIES")
			return false
		}
		seen := map[string]bool{}
		for _, id := range *in.Dependencies {
			if id == workID || seen[id] || !shared.ValidID(id) {
				shared.Error(w, 400, "INVALID_DEPENDENCIES")
				return false
			}
			if _, err := repo.Work(r.Context(), in.ProjectID, id); err != nil {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
				return false
			}
			seen[id] = true
		}
		b.Dependencies = *in.Dependencies
		for id := range b.DependencyModes {
			if !seen[id] {
				delete(b.DependencyModes, id)
			}
		}
	}
	if in.DependencyModes != nil {
		for id, mode := range *in.DependencyModes {
			if !slices.Contains(b.Dependencies, id) || (mode != "decision" && mode != "integrated" && mode != "related") {
				shared.Error(w, 400, "INVALID_DEPENDENCIES")
				return false
			}
		}
		b.DependencyModes = *in.DependencyModes
	}
	return true
}

func (s *Server) saveBoardRevision(w http.ResponseWriter, r *http.Request, b *store.BoardItem, revision int) bool {
	err := s.Store.SaveBoardItem(r.Context(), *b, revision)
	if err != nil {
		if errors.Is(err, store.ErrBoardConflict) {
			shared.Error(w, 409, "BOARD_REVISION_CONFLICT")
		} else {
			workFailure.write(w, err)
		}
		return false
	}
	b.Revision = revision + 1
	return true
}
