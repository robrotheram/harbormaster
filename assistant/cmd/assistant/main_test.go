package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"agent-workbench/assistant/internal/today"
	"agent-workbench/assistant/protocol"
)

func TestPrivateAPI(t *testing.T) {
	token := strings.Repeat("s", 32)
	a, b := strings.Repeat("a", 64), strings.Repeat("b", 64)
	orders := map[string]protocol.Order{}
	server := httptest.NewServer(handler(token, func(_ context.Context, r protocol.Request) (protocol.Order, error) {
		o, err := today.Reconcile(orders[r.Owner], r)
		orders[r.Owner] = o
		return o, err
	}))
	defer server.Close()
	client, err := protocol.NewClient(server.URL, token)
	if err != nil {
		t.Fatal(err)
	}
	req := protocol.Request{Owner: a, Eligible: []string{a, b}}
	if order, err := client.Order(t.Context(), req); err != nil || order.Revision != 1 {
		t.Fatal(order, err)
	}
	req.Move = &protocol.Move{Revision: 1, ID: a}
	if order, err := client.Order(t.Context(), req); err != nil || !slices.Equal(order.IDs, []string{b, a}) {
		t.Fatal(order, err)
	}
	if _, err := client.Order(t.Context(), req); !errors.Is(err, protocol.ErrConflict) {
		t.Fatal(err)
	}
	req.Move = nil
	req.Owner = b
	if order, err := client.Order(t.Context(), req); err != nil || !slices.Equal(order.IDs, []string{a, b}) {
		t.Fatal(order, err)
	}
	for _, tc := range []struct {
		auth, body string
		status     int
	}{
		{"", "{}", 401}, {"Bearer " + token, `{"owner":"` + a + `"}`, 400}, {"Bearer " + token, `{"owner":"` + a + `","eligible":[],"extra":1}`, 400},
	} {
		r := httptest.NewRequest(http.MethodPost, protocol.TodayPath, strings.NewReader(tc.body))
		r.Header.Set("Authorization", tc.auth)
		w := httptest.NewRecorder()
		server.Config.Handler.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatal(w.Code)
		}
	}
}
