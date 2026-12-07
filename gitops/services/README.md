# Deployed services

Each folder holds a `config.json` written by the golden-path template's pull request:

```json
{ "name": "orders-api", "owner": "group:default/payments-team", "repoURL": "https://github.com/<owner>/orders-api", "database": true }
```

The Argo CD ApplicationSet in [`platform/argocd`](../../platform/argocd/applicationset-services.yaml) turns each file into an Application that deploys the service's `chart/` to its own namespace. Merge the PR to deploy; delete the folder to remove the service.
