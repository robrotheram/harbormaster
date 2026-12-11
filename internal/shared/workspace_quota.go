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
	Running, RunningPerProject, RunningPerUser int
	CPU                                        float64
	Memory                                     int64
}

type WorkspaceLimitError struct {
	CodedError
	Scope string
	Limit float64
}

func (e WorkspaceLimitError) Unwrap() error { return e.CodedError }
