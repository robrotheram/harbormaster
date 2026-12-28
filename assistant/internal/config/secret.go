package config

import (
	"log"
	"os"
	"strings"
)

func Secret(name string) string {
	if path := os.Getenv(name + "_FILE"); path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			log.Fatalf("cannot read %s", name)
		}
		return strings.TrimSpace(string(b))
	}
	return os.Getenv(name)
}
