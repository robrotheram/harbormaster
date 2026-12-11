package main

import "testing"

func TestUnauthenticatedDashboardRequiresExplicitOptIn(t *testing.T) {
	for _, key := range []string{
		"WORKOS_CLIENT_ID", "WORKOS_API_KEY", "WORKOS_API_KEY_FILE", "WORKOS_REDIRECT_URI", "WORKOS_ALLOWED_EMAILS",
		"DASHBOARD_PUBLIC_ORIGIN", "OAUTH2_PROXY_AUTH_URL", "OAUTH2_PROXY_PUBLIC_URL", "OAUTH2_PROXY_ALLOWED_EMAILS",
		"DASHBOARD_READ_TOKEN", "DASHBOARD_READ_TOKEN_FILE", "DASHBOARD_LOCAL_OPERATOR_TOKEN", "DASHBOARD_LOCAL_OPERATOR_TOKEN_FILE",
		"DASHBOARD_HUMAN_SIGNING_KEY", "DASHBOARD_HUMAN_SIGNING_KEY_FILE", "CONTROLPLANE_READ_URL",
	} {
		t.Setenv(key, "")
	}
	for _, mode := range []string{"", "unknown", "local", "none"} {
		t.Setenv("DASHBOARD_AUTH", mode)
		h, err := handler()
		if mode == "none" {
			if err != nil || h == nil {
				t.Fatalf("explicit read access: %v", err)
			}
		} else if err == nil || h != nil {
			t.Errorf("mode %q accepted without credentials", mode)
		}
	}
}
