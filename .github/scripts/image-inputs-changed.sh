#!/usr/bin/env bash
set -euo pipefail

base=${1:-}
head=${2:?head commit required}
comparable=false
if [[ -n $base ]] && git cat-file -e "$base^{commit}" 2>/dev/null && git cat-file -e "$head^{commit}" 2>/dev/null; then
  comparable=true
fi

changed() {
  local output=$1
  shift
  if "$comparable" && git diff --quiet "$base" "$head" -- "$@"; then
    echo "$output=false"
  else
    echo "$output=true"
  fi
}

common=(Makefile .github/workflows/ .github/scripts/)
changed images .dockerignore Dockerfile go.mod go.sum cmd/ internal/ workspace/ dashboard/ .github/workflows/check.yml .github/scripts/ ':(exclude,glob)**/*.md'
changed go "${common[@]}" go.mod go.sum cmd/ internal/ deploy/ workspace/ dashboard/public/
changed dashboard "${common[@]}" dashboard/ internal/dashboard/
changed hermes "${common[@]}" workspace/
changed deploy "${common[@]}" deploy/ compose.yaml compose.override.yaml Dockerfile workspace/Dockerfile
