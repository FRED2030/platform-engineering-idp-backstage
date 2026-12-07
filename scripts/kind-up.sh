#!/usr/bin/env bash
# Bootstrap the Atlas platform on a local kind cluster:
#   Crossplane (+ the Database API), Argo CD (+ the services ApplicationSet),
#   Backstage (official chart and image, catalog read from this repo on GitHub).
#
# COMPONENTS=crossplane ./scripts/kind-up.sh   installs only what the e2e test needs (CI).
# GITHUB_TOKEN=... ./scripts/kind-up.sh        lets Backstage's scaffolder create repos and PRs.
set -euo pipefail

CLUSTER=${CLUSTER:-atlas}
COMPONENTS=${COMPONENTS:-crossplane argocd backstage}
CROSSPLANE_CHART=2.5.0
ARGOCD_CHART=10.20.4
BACKSTAGE_CHART=2.12.0
cd "$(dirname "$0")/.."

has() { [[ " $COMPONENTS " == *" $1 "* ]]; }

kind get clusters 2>/dev/null | grep -qx "$CLUSTER" || kind create cluster --name "$CLUSTER" --wait 120s
kubectl config use-context "kind-$CLUSTER" >/dev/null

helm repo add crossplane-stable https://charts.crossplane.io/stable >/dev/null
helm repo add argo https://argoproj.github.io/argo-helm >/dev/null
helm repo add backstage https://backstage.github.io/charts >/dev/null
helm repo update >/dev/null

if has crossplane; then
  echo "==> Crossplane $CROSSPLANE_CHART and the Database API"
  helm upgrade --install crossplane crossplane-stable/crossplane --version "$CROSSPLANE_CHART" \
    -n crossplane-system --create-namespace --wait --timeout 10m >/dev/null
  kubectl apply -f platform/crossplane/rbac.yaml -f platform/crossplane/functions.yaml -f platform/crossplane/xrd-database.yaml
  kubectl wait --for=condition=Healthy function/function-go-templating --timeout=300s
  kubectl wait --for=condition=Established xrd/databases.platform.atlas.dev --timeout=120s
  kubectl apply -f platform/crossplane/composition-database-local.yaml -f platform/crossplane/composition-database-aws.yaml
fi

if has argocd; then
  echo "==> Argo CD and the services ApplicationSet"
  helm upgrade --install argocd argo/argo-cd --version "$ARGOCD_CHART" -n argocd --create-namespace \
    --set dex.enabled=false --set notifications.enabled=false --wait --timeout 10m >/dev/null
  kubectl apply -f platform/argocd/applicationset-services.yaml
fi

if has backstage; then
  echo "==> Backstage"
  kubectl create namespace backstage --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl -n backstage create secret generic backstage-github \
    --from-literal=GITHUB_TOKEN="${GITHUB_TOKEN:-unset}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  helm upgrade --install backstage backstage/backstage --version "$BACKSTAGE_CHART" -n backstage \
    -f backstage/values.yaml --wait --timeout 10m >/dev/null
fi

cat <<EOF

Atlas is running on kind-$CLUSTER ($COMPONENTS).
  kubectl -n backstage port-forward svc/backstage 7007:7007      # http://localhost:7007 (guest sign-in)
  kubectl -n argocd port-forward svc/argocd-server 8080:443      # https://localhost:8080
  kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d
Try the platform:   ./scripts/e2e.sh
Tear down:          ./scripts/kind-down.sh
EOF
