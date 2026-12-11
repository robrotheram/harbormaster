// Package mcpauth exchanges client credentials at the control plane.
package mcpauth

import (
	"context"
	"crypto/subtle"
	"net/http"
	"time"

	"agent-workbench/internal/shared"
)

// The control plane derives project identity exclusively from the credential.
func Handler(exchangeKey, signingKey, defaultToken string, verifyGrant func(context.Context, string) (string, error), now func() time.Time) http.Handler {
	return shared.RequireToken(exchangeKey, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Kind, Credential string }
		if !shared.Decode(w, r, &in, 16<<10) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if len(in.Credential) < 32 || len(in.Credential) > 8192 {
			shared.Error(w, 401, "UNAUTHORIZED")
			return
		}
		project, token := "", ""
		switch in.Kind {
		case "client":
			if subtle.ConstantTimeCompare([]byte(in.Credential), []byte(defaultToken)) == 1 {
				project = "default"
			} else {
				var err error
				project, err = shared.VerifyProjectAccess(signingKey, in.Credential, now())
				if err == nil {
					token = in.Credential
				}
			}
		case "hermes":
			if len(in.Credential) == 64 && verifyGrant != nil {
				verified, err := verifyGrant(r.Context(), in.Credential)
				if err == nil {
					project = verified
				}
			}
		}
		if !shared.ValidID(project) {
			shared.Error(w, 401, "UNAUTHORIZED")
			return
		}
		if token == "" {
			var err error
			token, err = shared.IssueProjectAccess(signingKey, project, now().Add(time.Minute))
			if err != nil {
				shared.Error(w, 503, "CREDENTIAL_UNAVAILABLE")
				return
			}
		}
		shared.JSON(w, 200, map[string]string{"project_id": project, "access_token": token})
	}))
}
