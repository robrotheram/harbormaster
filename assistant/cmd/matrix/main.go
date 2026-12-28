package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"

	"agent-workbench/assistant/internal/config"
	"agent-workbench/assistant/internal/matrix"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	err := matrix.Manage(ctx, matrix.Config{
		DashboardURL: os.Getenv("MATRIX_DASHBOARD_URL"),
		ControlURL:   os.Getenv("MATRIX_CONTROL_URL"), ControlToken: config.Secret("MATRIX_CONTROL_TOKEN"),
		PickleKey:   config.Secret("MATRIX_PICKLE_KEY"),
		DatabaseURL: config.Secret("ASSISTANT_DATABASE_URL"),
	})
	if err != nil && ctx.Err() == nil {
		log.Fatal(err)
	}
}
