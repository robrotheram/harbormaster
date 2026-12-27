package api

import (
	"encoding/hex"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

type reviewCommentInput struct {
	Finding  string            `json:"finding,omitempty"`
	Action   string            `json:"action"`
	Thread   string            `json:"thread,omitempty"`
	Attempt  string            `json:"attempt,omitempty"`
	Version  string            `json:"version,omitempty"`
	Blocking bool              `json:"blocking,omitempty"`
	Path     string            `json:"path,omitempty"`
	Line     *store.ReviewLine `json:"line,omitempty"`
	Text     string            `json:"text,omitempty"`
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
		unlock := s.operations.Lock("work:"+work, "feature:"+project)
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
			if in.Blocking && item.State != "awaiting_review" && item.State != "completed" {
				shared.Error(w, 409, "WORK_STATE_CONFLICT")
				return nil
			}
			if in.Finding != "" || in.Blocking || in.Path != "" || in.Version != "" {
				version, e := hex.DecodeString(in.Version)
				if item.FileSpace != "worktree" || (in.Path != "" && !shared.ValidProjectFile(in.Path)) || e != nil || len(version) != 32 {
					return invalidRequest
				}
				in.Version = strings.ToLower(in.Version)
			}
			if in.Line != nil && in.Path == "" {
				return invalidRequest
			}
			if l := in.Line; l != nil && (l.Side != "before" && l.Side != "after" || l.Start < 1 || l.End < l.Start || l.End > 1000000000) {
				return invalidRequest
			}
			var fingerprint string
			if in.Finding != "" {
				if !s.reviewScans.finding(item, in.Version, in.Finding, in.Path) {
					return featureError("REVIEW_FINDING_CHANGED")
				}
				review, err := s.currentReview(ctx, item, in.Version)
				if err != nil {
					return err
				}
				for _, file := range review.Files {
					if file.Path == in.Path {
						fingerprint = file.Fingerprint
						break
					}
				}
			}
			threads = append(threads, store.ReviewThread{
				Finding: in.Finding, Fingerprint: fingerprint,
				ID: shared.NewID("comment_"), Attempt: in.Attempt, Version: in.Version,
				Path: in.Path, Line: in.Line, Blocking: in.Blocking, Messages: []store.ReviewMessage{msg},
			})
		} else {
			if in.Finding != "" || in.Path != "" || in.Attempt != "" || in.Line != nil || in.Version != "" || in.Thread == "" || in.Blocking {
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
			case in.Action == "resolve":
				if target.Blocking {
					// Only the person who raised an objection, or an administrator
					// acting on the record, can lift it. The controller and reviewer
					// can change between attempts.
					if (len(target.Messages) == 0 || target.Messages[0].Author != actor) && !s.projectAdmin(w, r, project) {
						return nil
					}
					if in.Text == "" {
						return invalidRequest
					}
					if target.ResolvedBy != "" {
						shared.Error(w, 409, "REVIEW_DISCUSSION_CHANGED")
						return nil
					}
					msg.Resolution = true
					target.Messages = append(target.Messages, msg)
				} else if in.Text != "" {
					return invalidRequest
				}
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

// The caller holds the same work lock as comment, resolve and reopen.
// Locations refer to the original diff. An objection belongs to the task
// until a person resolves it, even across attempts or movement of Main.
func (s *Server) checkReviewDiscussion(w http.ResponseWriter, r *http.Request, item shared.WorkItem) bool {
	threads, _, err := s.Store.ReviewDiscussion(r.Context(), item.ProjectID, item.ID)
	if err != nil {
		storageFailure.write(w, err)
		return false
	}
	for _, thread := range threads {
		if thread.Blocking && thread.ResolvedBy == "" {
			shared.Error(w, 409, "WORKTREE_REVIEW_BLOCKED")
			return false
		}
	}
	return true
}
