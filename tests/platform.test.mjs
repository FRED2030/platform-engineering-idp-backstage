// Consistency checks between the platform's pieces: the Crossplane API, its
// compositions, the chart that requests it, and the Argo CD ApplicationSet.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import YAML from "yaml";

const load = (f) => YAML.parseAllDocuments(readFileSync(f, "utf8")).map((d) => d.toJS());
const [xrd] = load("platform/crossplane/xrd-database.yaml");
const compositions = ["local", "aws"].map((p) => load(`platform/crossplane/composition-database-${p}.yaml`)[0]);
const version = xrd.spec.versions.find((v) => v.referenceable);
const specSchema = version.schema.openAPIV3Schema.properties.spec.properties;

test("the XRD is a namespaced Crossplane v2 API with a default composition", () => {
  assert.equal(xrd.apiVersion, "apiextensions.crossplane.io/v2");
  assert.equal(xrd.spec.scope, "Namespaced");
  assert.ok(compositions.some((c) => c.metadata.name === xrd.spec.defaultCompositionRef.name));
});

for (const composition of compositions) {
  const name = composition.metadata.name;

  test(`${name} composes the XRD's type and is selectable by label`, () => {
    assert.deepEqual(composition.spec.compositeTypeRef, {
      apiVersion: `${xrd.spec.group}/${version.name}`,
      kind: xrd.spec.names.kind,
    });
    assert.ok(composition.metadata.labels.provider);
  });

  test(`${name} writes the shared connection Secret contract and reports status`, () => {
    const template = composition.spec.pipeline[0].input.inline.template;
    assert.match(template, /\{\{ \$name \}\}-conn/);
    for (const field of Object.keys(version.schema.openAPIV3Schema.properties.status.properties)) {
      assert.match(template, new RegExp(`^\\s+${field}:`, "m"), `status.${field} not set`);
    }
    // Every observed lookup must tolerate the first reconcile, when nothing exists yet.
    assert.doesNotMatch(template, /dig [^}]*\.observed\.resources/);
  });
}

test("the local composition keeps the generated password across reconciles", () => {
  const template = compositions[0].spec.pipeline[0].input.inline.template;
  assert.match(template, /dig "conn" "resource" "data" "password"/);
});

test("the golden-path chart requests a Database the XRD accepts", () => {
  const values = YAML.parse(
    readFileSync("templates/fastapi-service/skeleton/chart/values.yaml", "utf8").replace(/\$\{\{[^}]*\}\}/g, "x"),
  );
  assert.ok(specSchema.size.enum.includes(values.database.size));
  assert.ok(specSchema.version.enum.includes(values.database.version));
  assert.ok(compositions.some((c) => c.metadata.labels.provider === values.database.provider));
  const chartDb = readFileSync("templates/fastapi-service/skeleton/chart/templates/database.yaml", "utf8");
  assert.match(chartDb, new RegExp(`apiVersion: ${xrd.spec.group}/${version.name}`));
});

test("the ApplicationSet reads the files the template's pull request writes", () => {
  const [, appset] = load("platform/argocd/applicationset-services.yaml");
  const { files, repoURL } = appset.spec.generators[0].git;
  assert.deepEqual(files, [{ path: "gitops/services/*/config.json" }]);
  const template = load("templates/fastapi-service/template.yaml")[0];
  const pr = template.spec.steps.find((s) => s.action === "publish:github:pull-request");
  assert.equal(pr.input.targetPath, "gitops/services");
  assert.ok(repoURL.includes(new URLSearchParams(pr.input.repoUrl.split("?")[1]).get("repo")));
  for (const key of ["name", "repoURL"]) assert.match(JSON.stringify(appset.spec.template), new RegExp(`\\.${key}\\b`));
});
