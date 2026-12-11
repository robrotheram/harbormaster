import json
import os
from pathlib import Path

release = json.loads(Path("/tmp/hermes-runtime.json").read_text())
if (release["commit"], release["source_sha256"]) != (os.environ["HERMES_COMMIT"], os.environ["HERMES_SOURCE_SHA256"]):
    raise ValueError("Hermes build arguments differ from the pinned release")
placeholder = 'name = "hermes-agent"\nversion = "0.0.0"'
version = release["version"].removeprefix("v")
for filename in ("pyproject.toml", "uv.lock"):
    path = Path(filename)
    source = path.read_text()
    if source.count(placeholder) != 1:
        raise ValueError(f"Expected one Hermes version placeholder in {filename}")
    path.write_text(source.replace(placeholder, placeholder.replace("0.0.0", version)))
