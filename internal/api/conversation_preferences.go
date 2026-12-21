package api

import (
	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) conversationPreferences(w http.ResponseWriter, r *http.Request) error {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return nil
	}
	project := r.PathValue("id")
	if r.Method == http.MethodPost {
		var in struct {
			Key    string `json:"key"`
			Pinned *bool  `json:"pinned"`
		}
		if !decodeRouteBody(w, r, &in) {
			return nil
		}
		kind, id, found := strings.Cut(in.Key, ":")
		if !found || in.Pinned == nil {
			return invalidRequest
		}
		switch kind {
		case "design":
			// The empty design ID identifies the current main conversation.
			if id != "" && (!shared.ValidID(id) || strings.HasPrefix(id, "personal_main_")) {
				return invalidRequest
			}
		case "work":
			if !strings.HasPrefix(id, "work_") || !shared.ValidID(id) {
				return invalidRequest
			}
			if *in.Pinned {
				item, err := s.workRepository().Work(r.Context(), project, id)
				if err != nil {
					return workFailure.wrap(err)
				}
				if !workChatOwner(principalFrom(r), item) {
					return notFound
				}
			}
		default:
			return invalidRequest
		}
		err := s.Store.SetConversationPin(r.Context(), project, actor, kind, id, *in.Pinned)
		if errors.Is(err, store.ErrNotFound) {
			return notFound
		}
		if err != nil {
			return storageFailure.wrap(err)
		}
	}
	pins, err := s.Store.ConversationPins(r.Context(), project, actor)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"pins": pins})
	return nil
}
