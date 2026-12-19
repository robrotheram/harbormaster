package api

import (
	"encoding/hex"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

type reviewCommentInput struct {
	Action  string            `json:"action"`
	Thread  string            `json:"thread,omitempty"`
	Attempt string            `json:"attempt,omitempty"`
	Version string            `json:"version,omitempty"`
	Path    string            `json:"path,omitempty"`
	Line    *store.ReviewLine `json:"line,omitempty"`
	Text    string            `json:"text,omitempty"`
}

func (s *Server) reviewDiscussion(w http.ResponseWriter, r *http.Request) error {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return nil
	}
	project, work := r.PathValue("id"), r.PathValue("checkout")
	ctx := r.Context()
	var in reviewCommentInput
	if r.Method == http.MethodPost {
		if !decodeRouteBody(w, r, &in) {
			return nil
		}
		in.Text = strings.TrimSpace(in.Text)
		if len(in.Text) > 4000 || strings.ContainsRune(in.Text, 0) {
			return invalidRequest
		}
		unlock := s.operations.Lock("work:" + work)
		defer unlock()
	}
	item, err := s.workRepository().Work(ctx, project, work)
	if err != nil {
		return workFailure.wrap(err)
	}
	threads, rev, err := s.Store.ReviewDiscussion(ctx, project, work)
	if err != nil {
		return storageUnavailable
	}
	if r.Method == http.MethodPost {
		msg := store.ReviewMessage{Author: actor, Text: in.Text, At: s.now()}
		if in.Action == "comment" {
			if in.Text == "" || in.Thread != "" || in.Attempt == "" {
				return invalidRequest
			}
			if item.LatestAttemptID != in.Attempt {
				shared.Error(w, 409, "WORK_STATE_CONFLICT")
				return nil
			}
			if in.Path != "" {
				version, e := hex.DecodeString(in.Version)
				if item.FileSpace != "worktree" || !shared.ValidProjectFile(in.Path) || e != nil || len(version) != 32 {
					return invalidRequest
				}
			} else if in.Line != nil || in.Version != "" {
				return invalidRequest
			}
			if l := in.Line; l != nil && (l.Side != "before" && l.Side != "after" || l.Start < 1 || l.End < l.Start || l.End > 1000000000) {
				return invalidRequest
			}
			threads = append(threads, store.ReviewThread{ID: shared.NewID("comment_"), Attempt: in.Attempt, Version: in.Version, Path: in.Path, Line: in.Line, Messages: []store.ReviewMessage{msg}})
		} else {
			if in.Path != "" || in.Attempt != "" || in.Line != nil || in.Version != "" || in.Thread == "" {
				return invalidRequest
			}
			var target *store.ReviewThread
			for i := range threads {
				if threads[i].ID == in.Thread {
					target = &threads[i]
					break
				}
			}
			if target == nil {
				return notFound
			}
			switch {
			case in.Action == "reply" && in.Text != "":
				target.Messages = append(target.Messages, msg)
				target.ResolvedBy = ""
			case in.Action == "resolve" && in.Text == "":
				target.ResolvedBy = actor
			case in.Action == "reopen" && in.Text == "":
				target.ResolvedBy = ""
			default:
				return invalidRequest
			}
		}
		saved, err := s.Store.SaveReviewDiscussion(ctx, project, work, rev, threads)
		if err == store.ErrDiscussionFull {
			shared.Error(w, 413, "REVIEW_DISCUSSION_FULL")
			return nil
		}
		if err != nil {
			return storageUnavailable
		}
		if !saved {
			shared.Error(w, 409, "REVIEW_DISCUSSION_CHANGED")
			return nil
		}
	}
	shared.JSON(w, 200, map[string]any{"items": threads})
	return nil
}
