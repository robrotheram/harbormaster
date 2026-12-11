package api

import (
	"agent-workbench/internal/forge"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"crypto/sha256"

	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (s *Server) registerForges(mux *shared.ManagementMux) {
	s.registerForgeAccounts(mux)
	shared.GetForgeHosts.Register(mux, handleRequest(s.getForgeHosts))
	shared.GetForgeConnections.Register(mux, handleRequest(s.getForgeConnections))
	shared.PostForgeConnections.Register(mux, handleRequest(s.postForgeConnections))

	shared.GetForgeConnectionIssues.Register(mux, s.forgeIssues)
	shared.PostForgeConnectionIssues.Register(mux, s.forgeIssues)
	shared.PostForgeConnectionIssue.Register(mux, s.forgeIssues)
	shared.PostForgeConnectionIssueImport.Register(mux, s.forgeIssues)
	shared.PostForgeConnectionDelete.Register(mux, s.forgeIssues)
}

func (s *Server) getForgeHosts(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	hosts, err := s.forgeAccountSummaries(r.Context())
	if err != nil {
		return forgeFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": hosts})
	return nil
}

func (s *Server) getForgeConnections(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	items, err := s.Store.ForgeConnections(r.Context())
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) postForgeConnections(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) {
		return nil
	}
	var input store.ForgeConnection
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	hosts, err := s.forgeHosts(r.Context())
	if err != nil {
		return forgeFailure.wrap(err)
	}
	for _, host := range hosts {
		if host.Name == input.Host {
			if !forge.ValidRepository(host.Provider, input.Repository) {
				shared.Error(w, 400, "INVALID_REPOSITORY")
				return nil
			}
			if _, err = (forge.Client{Host: host, HTTP: s.cfg.ForgeHTTP}).List(r.Context(), input.Repository, 1); err != nil {
				return forgeGatewayFailure.wrap(err)
			}
			input.ID = shared.NewID("forge_")
			if err := s.Store.SaveForge(r.Context(), input); err != nil {
				return storageFailure.wrap(err)
			}
			shared.JSON(w, 201, input)
			return nil
		}
	}
	shared.Error(w, 400, "FORGE_HOST_REQUIRED")
	return nil
}

func (s *Server) forgeIssues(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) {
		return
	}
	var input forgeIssueInput
	project := r.URL.Query().Get("project_id")
	if r.Method == "POST" {
		if !decodeRouteBody(w, r, &input) {
			return
		}
		project = input.ProjectID
	}
	if strings.HasSuffix(r.URL.Path, "/import") {
		if project == "" {
			shared.Error(w, 400, "PROJECT_REQUIRED")
			return
		}
		if !s.AuthorizeProject(w, r, project) {
			return
		}
	}
	connections, err := s.Store.ForgeConnections(r.Context())
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	var c store.ForgeConnection
	for _, v := range connections {
		if v.ID == r.PathValue("id") {
			c = v
		}
	}
	if c.ID == "" {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	if strings.HasSuffix(r.URL.Path, "/delete") {
		if err := s.Store.DeleteForge(r.Context(), c.ID); err != nil {
			storageFailure.write(w, err)
			return
		}
		shared.JSON(w, 200, map[string]bool{"deleted": true})
		return
	}
	hosts, err := s.forgeHosts(r.Context())
	if err != nil {
		forgeFailure.write(w, err)
		return
	}
	var host forge.Host
	for _, v := range hosts {
		if v.Name == c.Host {
			host = v
		}
	}
	if host.Name == "" {
		shared.Error(w, 409, "FORGE_HOST_REQUIRED")
		return
	}
	s.serveForgeIssues(w, r, host, c, project, input)
}

type forgeIssueInput struct {
	ProjectID string `json:"project_id"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	State     string `json:"state"`
}

func (s *Server) importForgeIssue(w http.ResponseWriter, r *http.Request, project string, c store.ForgeConnection, client forge.Client, number int) {
	hash := sha256.Sum256([]byte(fmt.Sprintf("%s:%d", c.ID, number)))
	key := "issue-" + hex.EncodeToString(hash[:])
	workHash := sha256.Sum256([]byte(project + "\x00" + key))
	id := "work_" + hex.EncodeToString(workHash[:16])
	unlock := s.operations.Lock("board:" + id)
	defer unlock()
	repository := s.workRepository()
	item, lookupErr := repository.Work(r.Context(), project, id)
	if lookupErr != nil && !errors.Is(lookupErr, store.ErrNotFound) {
		workFailure.write(w, lookupErr)
		return
	}
	board, e := s.Store.BoardItem(r.Context(), project, id)
	if e != nil {
		workFailure.write(w, e)
		return
	}
	if lookupErr == nil && board.Source != nil {
		shared.JSON(w, 200, item)
		return
	}
	issue, e := client.Get(r.Context(), c.Repository, number)
	if e != nil {
		forgeGatewayFailure.write(w, e)
		return
	}
	source := &store.BoardSource{ConnectionID: c.ID, Repository: c.Repository, Number: number, URL: issue.URL, Title: issue.Title, Description: &issue.Body, State: issue.State, SyncedAt: s.now().UTC().Format(time.RFC3339)}
	if errors.Is(lookupErr, store.ErrNotFound) {
		actor := principalFrom(r)
		planned := shared.BoardCreate{ProjectID: project, Kind: "software", Title: issue.Title, Description: issue.Body, IdempotencyKey: key}
		item, created, e := s.Store.CreatePlannedTask(r.Context(), planned, actor.human.ID, source, s.now())
		if e != nil {
			workFailure.write(w, e)
			return
		}
		shared.JSON(w, createStatus(created), item)
		return
	}

	// Finish linking any import interrupted before the old route saved its board source.
	board = board.Effective(item)
	board.Title = issue.Title
	board.Description = &issue.Body
	if board.Revision == 0 && issue.State == "closed" {
		board.Stage = "done"
	}
	board.Source = source
	if e = s.Store.SaveBoardItem(r.Context(), board, board.Revision); e != nil {
		workFailure.write(w, e)
		return
	}
	shared.JSON(w, 200, item)
	return
}

func (s *Server) serveForgeIssues(w http.ResponseWriter, r *http.Request, host forge.Host, c store.ForgeConnection, project string, input forgeIssueInput) {
	var err error
	client := forge.Client{Host: host, HTTP: s.cfg.ForgeHTTP}
	number := 0
	if raw := r.PathValue("number"); raw != "" {
		number, err = strconv.Atoi(raw)
		if err != nil || number < 1 {
			requestFailure.write(w, invalidRequest)
			return
		}
	}
	if r.Method == "GET" {
		page := 1
		if raw := r.URL.Query().Get("page"); raw != "" {
			page, err = strconv.Atoi(raw)
		}
		if err != nil || page < 1 || page > 10000 {
			requestFailure.write(w, invalidRequest)
			return
		}
		items, e := client.List(r.Context(), c.Repository, page)
		if e != nil {
			forgeGatewayFailure.write(w, e)
			return
		}
		shared.JSON(w, 200, map[string]any{"items": items, "page": page})
		return
	}
	if strings.HasSuffix(r.URL.Path, "/import") {
		s.importForgeIssue(w, r, project, c, client, number)
		return
	}
	if (number == 0 && strings.TrimSpace(input.Title) == "") || len(input.Title) > 256 || len(input.Body) > 65536 || (number > 0 && input.State != "open" && input.State != "closed") {
		requestFailure.write(w, invalidRequest)
		return
	}
	issue, e := client.Save(r.Context(), c.Repository, number, input.Title, input.Body, input.State)
	if e != nil {
		forgeGatewayFailure.write(w, e)
		return
	}
	shared.JSON(w, 200, issue)
}
