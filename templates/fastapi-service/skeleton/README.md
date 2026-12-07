# ${{ values.name }}

${{ values.description }}

Owner: `${{ values.owner }}` · System: `${{ values.system }}` · Docs: [docs/index.md](docs/index.md)

Created from the platform's **Python service (FastAPI)** golden path: FastAPI, tests, a hardened container, a Helm chart, CI and GitOps deployment with Argo CD{% if values.database | string == "true" %}, and a PostgreSQL database provisioned by the platform{% endif %}.
