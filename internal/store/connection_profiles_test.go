package store

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

func TestEditedDefaultsSurviveDatabaseReopen(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "profiles.db")
	s := openStore(t, path)
	p, err := s.ConnectionProfile(ctx, "github")
	if err != nil {
		t.Fatal(err)
	}
	p.Name = "Team GitHub"
	p.Revision++
	p.Policy = shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443", "example.com:443"}}
	if err = s.SaveConnectionProfile(ctx, p, 1); err != nil {
		t.Fatal(err)
	}
	s.DB.Close()
	s = openStore(t, path)
	got, err := s.ConnectionProfile(ctx, "github")
	if err != nil || got.Name != p.Name || got.Revision != 2 || len(got.Policy.Destinations) != 2 {
		t.Fatal("seed defaults overwrote edited profile", err)
	}
}

func TestDeletedDefaultStaysDeletedAfterReopen(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "profiles.db")
	s := openStore(t, path)
	if err := s.DeleteConnectionProfile(ctx, "github", 1); err != nil {
		t.Fatal(err)
	}
	s.DB.Close()
	s = openStore(t, path)
	if _, err := s.ConnectionProfile(ctx, "github"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("deleted default returned: %v", err)
	}
	profiles, err := s.ConnectionProfiles(ctx)
	if err != nil || len(profiles) != 3 {
		t.Fatalf("unexpected profiles after reopen: %v, %v", profiles, err)
	}
}

func TestDevelopmentRegistryMigration(t *testing.T) {
	t.Parallel()
	original := shared.ConnectionProfile{
		ID: "custom", Name: "Development allowlist", Revision: 1,
		Description: "Edit these approved destinations for development work.",
		Policy:      shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443", "registry.npmjs.org:443"}},
	}
	edited, restricted := original, original
	edited.Revision++
	restricted.Policy.Destinations = []string{"github.com:443"}
	for _, tc := range []struct {
		name    string
		profile shared.ConnectionProfile
	}{
		{"original", original},
		{"edited", edited},
		{"restricted", restricted},
		{"deleted", shared.ConnectionProfile{}},
		{"fresh", shared.DevelopmentConnectionProfile()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			path := filepath.Join(t.TempDir(), "profiles.db")
			s := openStore(t, path)
			switch tc.name {
			case "deleted":
				if err := s.DeleteConnectionProfile(ctx, "custom", 1); err != nil {
					t.Fatal(err)
				}
			case "fresh":
				// Leave the new installation's defaults in place.
			default:
				if err := s.SaveConnectionProfile(ctx, tc.profile, 1); err != nil {
					t.Fatal(err)
				}
			}
			tx, err := s.DB.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			if err := migrateDevelopmentRegistries(ctx, tx); err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			got, err := s.ConnectionProfile(ctx, "custom")
			if tc.name == "deleted" && errors.Is(err, sql.ErrNoRows) {
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			want := tc.profile
			if tc.name == "original" {
				want = shared.DevelopmentConnectionProfile()
				want.Revision = 2
				if got.UpdatedAt.IsZero() {
					t.Fatal("missing update timestamp")
				}
				want.UpdatedAt = got.UpdatedAt
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("unexpected profile after migration: %+v", got)
			}
		})
	}
}
