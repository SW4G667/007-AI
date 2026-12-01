# Luxes Codespaces executor

Use only in your own development Codespace. Requires existing Docker image python:3.12-slim. Do not expose a public port. Pair from the authenticated Luxes settings using a temporary token. The connector polls outbound for explicit Python snippet requests and requires local approval. The Docker child has no network, host mounts, GitHub credentials, Docker socket, or elevated permissions. This is a bounded development tool, not a general terminal. Pairing expires after two hours; stop with Ctrl+C. Codespaces billing and inactivity policies still apply.

Run: `python3 luxes-codespace/runner.py`
