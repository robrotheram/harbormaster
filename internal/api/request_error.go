package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

var storageUnavailable = shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}

func createStatus(created bool) int {
	if created {
		return http.StatusCreated
	}
	return http.StatusOK
}

type errorMapping struct {
	cause    error
	response shared.CodedError
}
type failurePolicy struct {
	fallback     shared.CodedError
	preserveCode bool
	mappings     []errorMapping
}

var (
	invalidRequest = shared.CodedError{Status: 400, Code: "INVALID_REQUEST"}
	notFound       = shared.CodedError{Status: 404, Code: "NOT_FOUND_OR_FORBIDDEN"}
	requestFailure = failurePolicy{fallback: storageUnavailable, preserveCode: true}
	storageFailure = failurePolicy{fallback: storageUnavailable}
	runtimeFailure = failurePolicy{fallback: runtimeUnavailable, preserveCode: true}
	workFailure    = failurePolicy{fallback: storageUnavailable, mappings: []errorMapping{
		{store.ErrNotFound, notFound},
		{orchestration.ErrConflict, shared.CodedError{Status: 409, Code: "WORK_STATE_CONFLICT"}},
		{subscriptions.ErrRefreshUnavailable, *subscriptions.ErrRefreshUnavailable},
		{subscriptionRequired, subscriptionRequired},
		{agentSelectionRequired, agentSelectionRequired},
		{orchestration.ErrInvalidWork, *orchestration.ErrInvalidWork},
	}}
	membershipFailure = failurePolicy{fallback: notFound, mappings: []errorMapping{
		{store.ErrMembershipConflict, shared.CodedError{Status: 409, Code: "MEMBERSHIP_CONFLICT"}},
	}}
	fileFailure = failurePolicy{fallback: shared.CodedError{Status: 503, Code: "PROJECT_FILE_STORAGE_UNAVAILABLE"}, mappings: []errorMapping{
		{store.ErrNotFound, notFound},
		{store.ErrProjectFileConflict, shared.CodedError{Status: 409, Code: "PROJECT_FILE_CONFLICT"}},
		{store.ErrProjectFileQuota, shared.CodedError{Status: 429, Code: "PROJECT_FILE_QUOTA"}},
	}}
	forgeFailure        = failurePolicy{fallback: shared.CodedError{Status: 503, Code: "FORGE_UNAVAILABLE"}, preserveCode: true}
	forgeGatewayFailure = failurePolicy{fallback: shared.CodedError{Status: 502, Code: "FORGE_UNAVAILABLE"}, preserveCode: true}
)

type handlerFailure struct {
	shared.CodedError
	cause error
}

func (e handlerFailure) Unwrap() error { return e.cause }

func (p *failurePolicy) wrap(err error) error {
	code := p.fallback
	if p.preserveCode {
		code = shared.ResolveHTTPError(err, code)
	}
	for _, m := range p.mappings {
		if errors.Is(err, m.cause) {
			code = m.response
			break
		}
	}
	return handlerFailure{code, err}
}
func (p *failurePolicy) write(w http.ResponseWriter, err error) {
	writeFailure(w, p.wrap(err))
}
func writeFailure(w http.ResponseWriter, err error) {
	code := shared.ResolveHTTPError(err, storageUnavailable)
	if code.Status >= 500 {
		cause := err
		var mapped handlerFailure
		if errors.As(err, &mapped) {
			cause = mapped.cause
		}
		slog.Error("management request failed", "code", code.Code, "cause", cause)
	}
	var bodyOnly workWorkspaceCreateError
	if errors.As(err, &bodyOnly) {
		w.WriteHeader(code.Status)
		_ = json.NewEncoder(w).Encode(shared.HTTPErrorBody(err, code))
		return
	}
	shared.JSON(w, code.Status, shared.HTTPErrorBody(err, code))
}
func handleRequest(handle func(http.ResponseWriter, *http.Request) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := handle(w, r); err != nil {
			writeFailure(w, err)
		}
	}
}
func principalFrom(r *http.Request) principal {
	p, _ := r.Context().Value(principalKey{}).(principal)
	return p
}
