// Renders the golden-path template for each test case and checks the result.
// CI then runs the generated service's own lint, tests, image build and Helm
// lint (see .github/workflows/ci.yml), and deploys it on kind.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { componentEntityV1alpha1Validator, resourceEntityV1alpha1Validator } from "@backstage/catalog-model";
import YAML from "yaml";
import { scaffold } from "../scripts/scaffolder.mjs";

const TEMPLATE = "templates/fastapi-service/template.yaml";
const CASES = YAML.parse(readFileSync("templates/fastapi-service/test-parameters.yaml", "utf8"));

const files = (dir) =>
  readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));

function render(parameters) {
  const workspace = mkdtempSync(join(tmpdir(), "atlas-"));
  const result = scaffold(TEMPLATE, parameters, workspace);
  const read = (p) => readFileSync(join(workspace, p), "utf8");
  return { workspace, read, ...result };
}

for (const parameters of CASES) {
  const label = `${parameters.name} (database: ${parameters.database})`;

  test(`${label}: renders a complete service`, () => {
    const { workspace } = render(parameters);
    for (const f of [
      "app/main.py",
      "tests/test_main.py",
      "Dockerfile",
      "chart/Chart.yaml",
      "chart/templates/deployment.yaml",
      ".github/workflows/ci.yml",
      "catalog-info.yaml",
      "mkdocs.yml",
      "docs/index.md",
    ]) {
      assert.ok(existsSync(join(workspace, f)), `missing ${f}`);
    }
  });

  test(`${label}: no unrendered scaffolder expressions outside verbatim files`, () => {
    const { workspace } = render(parameters);
    for (const file of files(workspace)) {
      const rel = relative(workspace, file).split("\\").join("/");
      if (rel.startsWith(".github/workflows/") || rel.startsWith("chart/templates/")) continue;
      const text = readFileSync(file, "utf8");
      assert.ok(!text.includes("${{") && !text.includes("{%"), `${rel} still contains template syntax`);
    }
  });

  test(`${label}: verbatim files keep their GitHub Actions and Helm expressions`, () => {
    const { read } = render(parameters);
    assert.match(read(".github/workflows/ci.yml"), /\$\{\{ github\.sha \}\}/);
    assert.match(read("chart/templates/deployment.yaml"), /\{\{ \.Release\.Name \}\}/);
  });

  test(`${label}: catalog-info.yaml is valid for Backstage`, async () => {
    const { read } = render(parameters);
    const docs = YAML.parseAllDocuments(read("catalog-info.yaml")).map((d) => d.toJS());
    const [component, ...rest] = docs;
    assert.equal(component.metadata.name, parameters.name);
    assert.equal(component.spec.owner, parameters.owner);
    assert.equal(component.metadata.annotations["github.com/project-slug"], `FRED2030/${parameters.name}`);
    assert.ok(await componentEntityV1alpha1Validator.check(component));
    if (parameters.database) {
      assert.equal(rest.length, 1);
      assert.ok(await resourceEntityV1alpha1Validator.check(rest[0]));
      assert.deepEqual(component.spec.dependsOn, [`resource:${parameters.name}-db`]);
    } else {
      assert.equal(rest.length, 0);
    }
  });

  test(`${label}: the database option switches code, dependencies and chart together`, () => {
    const { read } = render(parameters);
    const db = parameters.database;
    assert.equal(read("requirements.txt").includes("psycopg"), db);
    assert.equal(read("app/main.py").includes("def database_ok"), db);
    assert.equal(YAML.parse(read("chart/values.yaml")).database.enabled, db);
  });

  test(`${label}: the pull request adds a valid ApplicationSet entry`, () => {
    const { read, external } = render(parameters);
    const config = JSON.parse(read(`gitops-pr/${parameters.name}/config.json`));
    assert.deepEqual(config, {
      name: parameters.name,
      owner: parameters.owner,
      repoURL: `https://github.com/FRED2030/${parameters.name}`,
      database: parameters.database,
    });
    const pr = external.find((s) => s.action === "publish:github:pull-request");
    assert.equal(pr.input.targetPath, "gitops/services");
    assert.equal(pr.input.branchName, `deploy-${parameters.name}`);
  });
}

test("invalid form answers are rejected by the template's own schema", () => {
  const good = CASES[0];
  for (const bad of [{ name: "Orders_API" }, { name: "x" }, { repoUrl: undefined }, { description: undefined }]) {
    assert.throws(() => render({ ...good, ...bad }), /invalid parameters/);
  }
});
