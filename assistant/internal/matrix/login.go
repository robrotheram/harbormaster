package matrix

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"agent-workbench/assistant/protocol"
)

// Never reuse a device ID. The homeserver creates a new device and the
// existing sync path checks its identity before provisioning encryption.
func loginDevice(ctx context.Context, login protocol.MatrixLogin, transport http.RoundTripper) *protocol.MatrixLoginResult {
	result := &protocol.MatrixLoginResult{ID: login.ID}
	if !origin(login.Homeserver, false) || !protocol.ValidMatrixUser(login.Bot) || login.LoginToken == "" {
		return result
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	client := &http.Client{Transport: transport, CheckRedirect: noRedirect}
	defer client.CloseIdleConnections()
	base := login.Homeserver + "/_matrix/client/v3/"
	body, _ := json.Marshal(map[string]string{"type": "m.login.token", "token": login.LoginToken, "initial_device_display_name": "Harbormaster"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"login", bytes.NewReader(body))
	if err != nil {
		return result
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return result
	}
	defer res.Body.Close()
	var device struct {
		User   string `json:"user_id"`
		Token  string `json:"access_token"`
		Device string `json:"device_id"`
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 32<<10)).Decode(&device) != nil || device.Token == "" {
		return result
	}
	if device.User == login.Bot && device.Device != "" {
		result.Token = device.Token
		return result
	}
	// A browser may already be signed in to a personal account. Revoke
	// just the new login, never the browser's session or the saved device.
	result.WrongAccount = device.User != login.Bot
	logout, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"logout", bytes.NewBufferString("{}"))
	if err == nil {
		logout.Header.Set("Authorization", "Bearer "+device.Token)
		logout.Header.Set("Content-Type", "application/json")
		if resp, err := client.Do(logout); err == nil {
			resp.Body.Close()
		}
	}
	return result
}
