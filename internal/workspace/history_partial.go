package workspace

import (
	"context"
	"regexp"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

func (m *Manager) signalHistoryLocked() {
	if m.historyChanged != nil {
		close(m.historyChanged)
		m.historyChanged = nil
	}
}

// One task executes at a time under Manager.serial. Keep its newest text
// immutable while readers take copies. Never reuse a revision across turns.
func (m *Manager) clearPartial(task string) {
	m.historyNotifyMu.Lock()
	defer m.historyNotifyMu.Unlock()
	if m.historyPartial.EpisodeID == task {
		m.historyPartial = shared.HistoryPartial{Revision: m.historyPartial.Revision}
	}
}

// A partially received quoted value, JSON escape or PEM block cannot be
// redacted reliably. Fall back to the normal completed-message recorder.
var sensitivePrefix = regexp.MustCompile(`(?i)\bbearer\s|-----BEGIN|access_token|refresh_token|api_key|password|client_secret|authorization|vault_token|workbench_inference_grant|\\`)

type partialText struct {
	ctx     context.Context
	m       *Manager
	task    string
	text    strings.Builder
	next    time.Time
	stopped bool
}

func (p *partialText) append(delta string) {
	if p.stopped || delta == "" {
		return
	}
	if p.text.Len()+len(delta) > 32<<10 {
		p.stopped = true
		return
	}
	p.text.WriteString(delta)
	now := time.Now()
	if now.Before(p.next) {
		return
	}
	p.next = now.Add(100 * time.Millisecond)
	// Retain the incomplete last word. A grant, bearer or API token can
	// cross many provider events. Scan the entire prefix before disclosure.
	full := p.text.String()
	end := strings.LastIndexAny(full, " \n\t\r")
	if end <= 0 {
		return
	}
	text := full[:end]
	if sensitivePrefix.MatchString(full) {
		p.stopped = true
		return
	}
	// Production grants are hex, but a configured local token may contain
	// whitespace. Never send a prefix crossing that word boundary.
	for _, secret := range append(p.m.cfg.Grants.Values(), p.m.cfg.Token) {
		if strings.ContainsAny(secret, " \t\r\n") {
			for i := 1; i < len(secret); i++ {
				if strings.HasSuffix(text, secret[:i]) {
					return
				}
			}
		}
	}
	text, _, _ = p.m.redactHistory(text)
	if strings.TrimSpace(text) == "" {
		return
	}
	p.m.historyNotifyMu.Lock()
	defer p.m.historyNotifyMu.Unlock()
	if p.ctx.Err() != nil {
		return
	}
	prev := p.m.historyPartial
	if prev.EpisodeID == p.task && prev.Content == text {
		return
	}
	p.m.historyPartial = shared.HistoryPartial{EpisodeID: p.task, Revision: prev.Revision + 1, Content: text}
	p.m.signalHistoryLocked()
}
