// Package subscriptions handles encrypted, user-owned agent credentials.
package subscriptions

import (
	"agent-workbench/internal/shared"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

var ErrInvalid = &shared.CodedError{Status: http.StatusBadRequest, Code: "SUBSCRIPTION_INVALID"}

type Credential struct {
	RefreshToken      string `json:"refresh_token,omitempty"`
	RefreshLeaseUntil int64  `json:"refresh_lease_until,omitempty"`
	RetryAfter        int64  `json:"retry_after,omitempty"`
	LoginID           string `json:"login_id,omitempty"`
	Mode              string `json:"mode,omitempty"`
	ProxyOrigin       string `json:"proxy_origin,omitempty"`
	AccessToken       string `json:"access_token"`
	AccountID         string `json:"account_id"`
	ExpiresAt         int64  `json:"expires_at"`
}

func (c Credential) Expired(now time.Time) bool {
	return c.Mode != "api_key" && c.ExpiresAt <= now.Add(time.Minute).Unix()
}

func Parse(data []byte, now time.Time) (Credential, error) {
	var file struct {
		AuthMode string  `json:"auth_mode"`
		Renew    bool    `json:"auto_renew"`
		APIKey   *string `json:"OPENAI_API_KEY"`
		Tokens   struct {
			RefreshToken string `json:"refresh_token"`
			AccessToken  string `json:"access_token"`
			AccountID    string `json:"account_id"`
		} `json:"tokens"`
	}
	if len(data) > 64<<10 || json.Unmarshal(data, &file) != nil || file.AuthMode != "chatgpt" || (file.APIKey != nil && *file.APIKey != "") {
		return Credential{}, ErrInvalid
	}
	c := Credential{AccessToken: file.Tokens.AccessToken, AccountID: file.Tokens.AccountID}
	if file.Renew {
		if !validToken(file.Tokens.RefreshToken) {
			return Credential{}, ErrInvalid
		}
		c.RefreshToken = file.Tokens.RefreshToken
		c.LoginID = shared.NewID("login_")
	}
	return validateCodex(c, now)
}

func validToken(token string) bool {
	return len(token) > 0 && len(token) <= 16384 && strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) < 0
}

func validateCodex(c Credential, now time.Time) (Credential, error) {
	parts := strings.Split(c.AccessToken, ".")
	if len(parts) != 3 || len(c.AccountID) == 0 || len(c.AccountID) > 256 || strings.ContainsAny(c.AccessToken+c.AccountID, " \t\r\n\x00") {
		return Credential{}, ErrInvalid
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Credential{}, ErrInvalid
	}
	// Claims are used only for expiry and consistency, never to establish the
	// Workbench user's identity. The provider authenticates this bearer at use.
	var claims struct {
		Exp  int64 `json:"exp"`
		Auth struct {
			Account string `json:"chatgpt_account_id"`
		} `json:"https://api.openai.com/auth"`
	}
	if json.Unmarshal(body, &claims) != nil || claims.Auth.Account != c.AccountID || claims.Exp <= now.Add(time.Minute).Unix() {
		return Credential{}, ErrInvalid
	}
	c.ExpiresAt = claims.Exp
	return c, nil
}
func crypt(secret string) (cipher.AEAD, error) {
	if secret == "" {
		return nil, ErrInvalid
	}
	key := sha256.Sum256([]byte("workbench/user-subscription/v1\x00" + secret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
func Seal(secret, owner string, c Credential) (string, error) {
	a, err := crypt(secret)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, a.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return "", err
	}
	b, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(a.Seal(nonce, nonce, b, []byte(owner))), nil
}
func Open(secret, owner, sealed string) (Credential, error) {
	a, err := crypt(secret)
	if err != nil {
		return Credential{}, err
	}
	b, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(b) < a.NonceSize() {
		return Credential{}, ErrInvalid
	}
	b, err = a.Open(nil, b[:a.NonceSize()], b[a.NonceSize():], []byte(owner))
	if err != nil {
		return Credential{}, ErrInvalid
	}
	var c Credential
	err = json.Unmarshal(b, &c)
	return c, err
}

// Binding preserves migrated credentials and binds new imports to their record.
func Binding(owner, id string) string {
	if id == "default" {
		return owner
	}
	return owner + "\x00" + id
}
func ValidProvider(provider string) bool { return provider == "codex" || provider == "claude" }
func ParseProvider(provider string, data []byte, now time.Time) (Credential, error) {
	var key struct {
		Mode   string `json:"auth_mode"`
		Token  string `json:"api_key"`
		Origin string `json:"proxy_origin"`
	}
	if !ValidProvider(provider) || len(data) > 64<<10 || json.Unmarshal(data, &key) != nil {
		return Credential{}, ErrInvalid
	}
	if key.Mode == "api_key" {
		if !validToken(key.Token) {
			return Credential{}, ErrInvalid
		}
		if key.Origin != "" {
			u, err := url.Parse(key.Origin)
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || key.Origin != "https://"+u.Host {
				return Credential{}, ErrInvalid
			}
		}
		return Credential{Mode: key.Mode, AccessToken: key.Token, ProxyOrigin: key.Origin}, nil
	}
	if provider == "codex" {
		return Parse(data, now)
	}
	if key.Mode != "" {
		return Credential{}, ErrInvalid
	}
	var file struct {
		OAuth struct {
			Token  string   `json:"accessToken"`
			Expiry int64    `json:"expiresAt"`
			Scopes []string `json:"scopes"`
		} `json:"claudeAiOauth"`
	}
	if json.Unmarshal(data, &file) != nil {
		return Credential{}, ErrInvalid
	}
	c := Credential{AccessToken: file.OAuth.Token, ExpiresAt: file.OAuth.Expiry / 1000}
	if !strings.HasPrefix(c.AccessToken, "sk-ant-oat") || strings.ContainsAny(c.AccessToken, " \t\r\n\x00") || len(c.AccessToken) > 16384 || c.ExpiresAt <= now.Add(time.Minute).Unix() {
		return Credential{}, ErrInvalid
	}
	if !slices.Contains(file.OAuth.Scopes, "user:inference") {
		return Credential{}, ErrInvalid
	}
	return c, nil
}
