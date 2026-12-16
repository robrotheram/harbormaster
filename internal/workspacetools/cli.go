package workspacetools

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

// Main dispatches the standalone tool binary and the worker image applets.
func Main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	name, args := filepath.Base(os.Args[0]), os.Args[1:]
	if name == "workbench-tools" {
		if len(args) == 0 {
			fmt.Fprintln(os.Stderr, "usage: workbench-tools preview|desktop|analysis")
			os.Exit(2)
		}
		name, args = args[0], args[1:]
	}
	if err := Run(ctx, name, args, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
