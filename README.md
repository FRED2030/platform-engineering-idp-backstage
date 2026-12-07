# Atlas: an internal developer platform with Backstage, Argo CD and Crossplane

[![ci](https://github.com/FRED2030/platform-engineering-idp-backstage/actions/workflows/ci.yml/badge.svg)](https://github.com/FRED2030/platform-engineering-idp-backstage/actions/workflows/ci.yml)

A developer fills in one form in **Backstage** and gets a production-ready service: a GitHub repository with a FastAPI app, tests, a hardened container, a Helm chart, CI and docs; a **PostgreSQL database** provisioned through a **Crossplane** API; and a pull request that makes **Argo CD** deploy it. No tickets, no copy-pasted YAML, no cloud console.

The golden path is **tested end to end in CI**. The template is rendered the way Backstage renders it, the generated service's own lint, tests, image build and security scan run, and then it is deployed on a kind cluster where Crossplane provisions its database and the service has to report that database as reachable.

## How it fits together

```mermaid
flowchart LR
    Dev([Developer]) -->|fills the form| BS[Backstage<br/>software template]
    BS -->|1. new repo| Repo[(service repo<br/>app, chart, CI, docs)]
    BS -->|2. pull request| Platform[(this repo<br/>gitops/services/name/config.json)]
    BS -->|3. register| Cat[Backstage catalog]
    Repo -->|CI: test, build, push sha tag| GHCR[(GHCR)]
    Platform -->|git files generator| AS[Argo CD<br/>ApplicationSet]
    AS -->|Application per service| NS[namespace: name]
    Repo -. chart .-> AS
    NS -->|Database| XP[Crossplane<br/>Database API]
    XP -->|provider: local| PG[(Postgres on the cluster)]
    XP -->|provider: aws| RDS[(Amazon RDS)]
    XP -->|Secret name-conn| NS
```

| Piece | What the platform team owns | What a developer sees |
|---|---|---|
| **Backstage** (official Helm chart and image) | [`catalog/`](catalog), [`templates/`](templates), [`backstage/values.yaml`](backstage/values.yaml) | A catalog with owners and systems, and a "Python service" template |
| **Golden-path template** | [`templates/fastapi-service`](templates/fastapi-service) | A form: name, team, system, "needs a database?", repository |
| **Argo CD** | [`platform/argocd`](platform/argocd): one ApplicationSet | Merge the PR and the service is deployed |
| **Crossplane** | [`platform/crossplane`](platform/crossplane): XRD and two compositions | `kind: Database` with `size` and `version`, and a Secret with credentials |

## The golden path

Template [`fastapi-service`](templates/fastapi-service/template.yaml) runs five steps:

1. **`fetch:template`** renders the [skeleton](templates/fastapi-service/skeleton): FastAPI with `/healthz` and `/readyz`, pytest, ruff, a multi-stage non-root Dockerfile, a Helm chart (hardened pod security context, default-deny NetworkPolicy, PodDisruptionBudget), CI, `catalog-info.yaml` and TechDocs. GitHub Actions and Helm files are copied verbatim (`copyWithoutTemplating`), because they use the same `${{ }}` / `{{ }}` syntax as the scaffolder.
2. **`publish:github`** creates the repository.
3. **`fetch:template`** renders the deployment entry `gitops/services/<name>/config.json`.
4. **`publish:github:pull-request`** proposes that entry to this repository. Merging it is the deployment.
5. **`catalog:register`** adds the service (and its database, as a `Resource`) to the catalog.

With **database: yes**, the generated code, dependencies and chart all change together: `psycopg` is added, `/readyz` checks the database, and the chart includes a `Database` resource plus the Secret-backed `DB_*` environment variables.

The generated service's CI deploys the GitOps way: it pushes `ghcr.io/<owner>/<name>:sha-<commit>`, then commits that tag to `chart/values.yaml`, and Argo CD syncs it.

## The Database API (Crossplane v2)

```yaml
apiVersion: platform.atlas.dev/v1alpha1
kind: Database
metadata: { name: orders-api, namespace: orders-api }
spec:
  size: small        # small | medium | large
  version: "17"      # 16 | 17
```

| | `database-local` (default) | `database-aws` |
|---|---|---|
| Creates | Postgres StatefulSet, Service and connection Secret in the team's namespace | RDS for PostgreSQL: encrypted, private, Multi-AZ from `medium` up, deletion protection, backups |
| Needs | nothing: Crossplane v2 composes plain Kubernetes resources | `provider-aws-rds`, plus a platform-owned subnet group and security group (found by label) |
| Secret `<name>-conn` | `endpoint`, `port`, `username`, `password`, `database` | same keys, written by the provider |

The application never knows which one it got: the Secret contract is the same. Teams choose *what* they need; the platform team chooses *how* it is built (`spec.crossplane.compositionSelector`).

Details that were caught by running it rather than reading it:

- On the first reconcile there are no observed resources yet, so every lookup goes through `dig` on a defaulted map. A unit test guards against regressions.
- The generated password is read back from the observed Secret on every reconcile, so it is created once and never rotates under a running app. The e2e test forces a reconcile and checks this.
- Crossplane v2 needs RBAC for every kind it composes. [`rbac.yaml`](platform/crossplane/rbac.yaml) aggregates exactly StatefulSets, Services and Secrets into Crossplane's role.

## Testing

| Layer | How | Where |
|---|---|---|
| **Catalog** | Every entity validated with Backstage's own validators (`@backstage/catalog-model`, `templateEntityV1beta3Validator`); every owner, system, domain and relation must resolve; `$text` placeholders resolved like Backstage does | [`tests/catalog.test.mjs`](tests/catalog.test.mjs) |
| **Template** | Rendered offline with the scaffolder's Nunjucks setup ([`scripts/scaffolder.mjs`](scripts/scaffolder.mjs)): form answers validated against the template's JSON Schema, `parseRepoUrl`, type-preserving expressions, `copyWithoutTemplating`, templated paths. Checks: no leftover template syntax, valid `catalog-info.yaml`, the database switch, the PR payload | [`tests/template.test.mjs`](tests/template.test.mjs) |
| **Platform contracts** | XRD ↔ compositions ↔ chart ↔ ApplicationSet ↔ template PR path all agree | [`tests/platform.test.mjs`](tests/platform.test.mjs) |
| **Generated services** | For a service with and without a database: ruff, pytest, `helm lint --strict`, `docker build`, Checkov (Dockerfile, Helm, workflow: 0 failed) | CI `generated-service` |
| **End to end** | kind + Crossplane: render → build → deploy chart → Database Ready → `/readyz` says `database: up` → password stable across reconcile | [`scripts/e2e.sh`](scripts/e2e.sh), CI `e2e` |

Backstage itself (chart 2.12.0, image 1.55.2) was also run on kind against this catalog: every entity and the template loaded.

## Run it

Requirements: Docker, kind, kubectl, Helm, Node 22+.

```bash
npm ci && npm test                       # catalog, template and platform checks (seconds)
./scripts/kind-up.sh                     # kind + Crossplane + Argo CD + Backstage
./scripts/e2e.sh                         # the golden path, end to end
kubectl -n backstage port-forward svc/backstage 7007:7007   # http://localhost:7007
./scripts/kind-down.sh
```

Backstage reads its catalog from this repository on GitHub. Export `GITHUB_TOKEN` before `kind-up.sh` to let the template create repositories and pull requests from the UI. Without it, the catalog still loads from the public repository.

## Design notes

- **No generated Backstage app in the repo.** The official chart runs the upstream image, and this repository contains only what a platform team really owns: configuration, catalog data, templates and APIs.
- **The pull request is the deployment.** Because the ApplicationSet watches `gitops/services/*/config.json`, deploy and undeploy are both reviewable, revertible commits.
- **One namespace per service.** Argo CD creates it; the chart, the database and its Secret all live there, so access and cleanup follow the service.
- **Secure defaults in the skeleton**: non-root UID, read-only root filesystem, all capabilities dropped, seccomp `RuntimeDefault`, no service account token, default-deny NetworkPolicy (HTTP in, DNS out, Postgres out only when a database exists). Checkov skips are documented in the skeleton's `.checkov.yaml`.

## Repository layout

```
catalog/                    Backstage catalog: org, systems, APIs (entry: all.yaml)
templates/fastapi-service/  Golden-path template, skeleton, deployment entry, CI test inputs
platform/crossplane/        Database XRD, local and AWS compositions, function, RBAC
platform/argocd/            AppProject and ApplicationSet for all services
gitops/services/            One config.json per deployed service (written by template PRs)
backstage/values.yaml       Values for the official Backstage Helm chart
scripts/                    kind bootstrap, offline scaffolder, golden-path e2e
tests/                      node:test suites
```
