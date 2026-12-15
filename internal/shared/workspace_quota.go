package shared

import "context"

type workspaceQuotaUserKey struct{}

func WithWorkspaceQuotaUser(ctx context.Context, user string) context.Context {
	if user == "" {
		return ctx
	}
	return context.WithValue(ctx, workspaceQuotaUserKey{}, user)
}

func WorkspaceQuotaUser(ctx context.Context) string {
	user, _ := ctx.Value(workspaceQuotaUserKey{}).(string)
	return user
}

type WorkspaceLimits struct {
	Created, CreatedPerProject, CreatedPerUser int
	SharedWorker                               bool
	CPU                                        float64
	Memory                                     int64
}

type WorkspaceLimitError struct {
	CodedError
	Scope string
	Limit float64
}

func (e WorkspaceLimitError) Unwrap() error { return e.CodedError }

type WorkerLimitDefaults struct{ Global, Project int }
type WorkerLimit struct {
	Running   int `json:"running"`
	SoftLimit int `json:"soft_limit"`
}

type WorkerLimits struct{ Global, Project WorkerLimit }

func (l WorkerLimit) ExceededBy(starts int) bool {
	return starts > 0 && l.SoftLimit > 0 && l.Running+starts > l.SoftLimit
}
