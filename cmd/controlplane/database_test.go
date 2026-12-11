package main

import "testing"

func TestProductionDatabaseRequiresVerifiedPostgres(t *testing.T) {
	for _, tc := range []struct {
		dsn  string
		want bool
	}{
		{"postgres://db/app?sslmode=verify-full", true},
		{"postgresql://db/app?sslmode=verify-full", true},
		{"/data/metadata.db", false}, {"postgres://db/app", false},
		{"postgres://db/app?sslmode=disable", false},
		{"postgres://db/app?sslmode=verify-full&host=%2Ftmp", false},
		{"postgres://db/app?sslmode=verify-full&sslmode=disable", false},
	} {
		if validProductionDatabase(tc.dsn) != tc.want {
			t.Errorf("unexpected validation for %q", tc.dsn)
		}
	}
}
