package shared

// BoardCreate saves a standalone planned issue without dispatching an attempt.
type BoardCreate struct {
	Review         *BoardReviewSource `json:"review,omitempty"`
	ProjectID      string             `json:"project_id"`
	Title          string             `json:"title"`
	Description    string             `json:"description,omitempty"`
	Kind           string             `json:"kind"`
	IdempotencyKey string             `json:"idempotency_key"`
}

// BoardReviewSource guards a planned follow-up against a stale review draft.
type BoardReviewSource struct {
	Work    string `json:"work"`
	Attempt string `json:"attempt"`
	Version string `json:"version"`
}
