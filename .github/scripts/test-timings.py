"""Report the slowest tests and packages from a go test -json stream."""

import json
import sys

tests = []
packages = []
failed = False
for line in sys.stdin:
    event = json.loads(line)
    action = event["Action"]
    if action not in {"pass", "fail", "skip"}:
        continue
    name = event["Package"]
    rows = packages
    if test := event.get("Test"):
        name += "/" + test
        rows = tests
    rows.append((event.get("Elapsed", 0), name))
    failed |= action == "fail"

for title, rows in (("Tests", tests), ("Packages", packages)):
    print(title)
    for elapsed, name in sorted(rows, reverse=True)[:20]:
        print(f"{elapsed:8.3f}s  {name}")

sys.exit(int(failed))
