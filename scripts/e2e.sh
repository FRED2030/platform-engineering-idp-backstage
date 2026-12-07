#!/usr/bin/env bash
# Golden path, end to end, on kind (run scripts/kind-up.sh first):
#   1. render the template like Backstage would (orders-api, with a database)
#   2. build the generated service's image and load it into kind
#   3. deploy the generated Helm chart: it requests a Database from the platform
#   4. Crossplane provisions Postgres and writes the connection Secret
#   5. the service becomes ready and reports the database as reachable
#   6. the generated password survives a forced reconcile
set -euo pipefail

CLUSTER=${CLUSTER:-atlas}
SERVICE=orders-api
IMAGE=ghcr.io/fred2030/$SERVICE:e2e
cd "$(dirname "$0")/.."

pass() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; kubectl -n "$SERVICE" get all,database 2>&1 || true; exit 1; }

echo "==> Render the golden-path template"
node scripts/render-template.mjs >/dev/null
[[ -f build/rendered/$SERVICE/chart/templates/database.yaml ]] || fail "template did not render"
pass "rendered $SERVICE from templates/fastapi-service"

echo "==> Build and load the generated service"
docker build -q -t "$IMAGE" "build/rendered/$SERVICE" >/dev/null
kind load docker-image "$IMAGE" --name "$CLUSTER" >/dev/null
pass "image $IMAGE built from the generated Dockerfile"

echo "==> Deploy the generated chart"
helm upgrade --install "$SERVICE" "build/rendered/$SERVICE/chart" -n "$SERVICE" --create-namespace \
  --set image.tag=e2e --wait --timeout 6m >/dev/null || fail "chart did not become ready"
kubectl -n "$SERVICE" wait --for=condition=Ready "database/$SERVICE" --timeout=300s >/dev/null \
  || fail "Database did not become Ready"
pass "Database $SERVICE Ready (composition: $(kubectl -n "$SERVICE" get database "$SERVICE" -o jsonpath='{.spec.crossplane.compositionRef.name}'))"

# Run curl as a pod and read its logs (more reliable than attaching with `run -i`).
http_get() {
  local pod="probe-$RANDOM"
  kubectl -n "$SERVICE" run "$pod" --restart=Never --image=curlimages/curl:8.11.1 -- -s -m 10 "$1" >/dev/null
  kubectl -n "$SERVICE" wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$pod" --timeout=90s >/dev/null || true
  kubectl -n "$SERVICE" logs "$pod" 2>/dev/null || true
  kubectl -n "$SERVICE" delete pod "$pod" --wait=false >/dev/null
}
ready=$(http_get "http://$SERVICE/readyz")
[[ "$ready" == *'"database":"up"'* ]] && pass "service ready, database reachable: $ready" || fail "readyz: $ready"

echo "==> Credentials are stable"
before=$(kubectl -n "$SERVICE" get secret "$SERVICE-conn" -o jsonpath='{.data.password}')
kubectl -n "$SERVICE" annotate database "$SERVICE" "e2e/reconcile=$(date +%s)" --overwrite >/dev/null
sleep 15
after=$(kubectl -n "$SERVICE" get secret "$SERVICE-conn" -o jsonpath='{.data.password}')
[[ -n "$before" && "$before" == "$after" ]] && pass "password unchanged after reconcile" || fail "password changed"

echo "All golden-path checks passed."
