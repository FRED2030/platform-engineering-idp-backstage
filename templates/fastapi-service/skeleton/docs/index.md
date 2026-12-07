# ${{ values.name }}

${{ values.description }}

Owned by `${{ values.owner }}`, part of the `${{ values.system }}` system. Created from the platform's **Python service (FastAPI)** golden path.

## Endpoints

| Path | Purpose |
|---|---|
| `GET /` | Service name, version and owner |
| `GET /healthz` | Liveness: the process is up |
| `GET /readyz` | Readiness: ready for traffic{% if values.database | string == "true" %} (fails while the database is unreachable){% endif %} |

## Develop

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
pytest && ruff check .
uvicorn app.main:app --reload --port 8080
```

## Deploy

Merging to `main` builds and pushes `ghcr.io/${{ values.repoOwner }}/${{ values.name }}:sha-<commit>`. Argo CD deploys the Helm chart in [`chart/`](../chart) to the `${{ values.name }}` namespace.
{% if values.database | string == "true" %}
## Database

The chart requests a PostgreSQL database from the platform with a `Database` resource. The platform creates it (Postgres on kind, Amazon RDS on AWS) and writes the connection details to the Secret `${{ values.name }}-conn`, which the deployment reads as `DB_ENDPOINT`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` and `DB_NAME`.
{% endif %}
