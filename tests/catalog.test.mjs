// Validates every catalog entity with Backstage's own validators, and checks
// that every reference (owner, system, domain, location target, $text file)
// points at something that exists.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import {
  apiEntityV1alpha1Validator,
  componentEntityV1alpha1Validator,
  domainEntityV1alpha1Validator,
  entitySchemaValidator,
  groupEntityV1alpha1Validator,
  locationEntityV1alpha1Validator,
  resourceEntityV1alpha1Validator,
  systemEntityV1alpha1Validator,
} from "@backstage/catalog-model";
import { templateEntityV1beta3Validator } from "@backstage/plugin-scaffolder-common";
import YAML from "yaml";

const KIND_VALIDATORS = [
  apiEntityV1alpha1Validator,
  componentEntityV1alpha1Validator,
  domainEntityV1alpha1Validator,
  groupEntityV1alpha1Validator,
  locationEntityV1alpha1Validator,
  resourceEntityV1alpha1Validator,
  systemEntityV1alpha1Validator,
  templateEntityV1beta3Validator,
];
const validateEnvelope = entitySchemaValidator();

/** Follow Location targets from the root, like the Backstage catalog does. */
function loadCatalog(root) {
  const entities = [];
  const queue = [resolve(root)];
  const seen = new Set();
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(existsSync(file), `location target missing: ${file}`);
    for (const doc of YAML.parseAllDocuments(readFileSync(file, "utf8"))) {
      const entity = doc.toJS();
      // Resolve $text placeholders before validation, as Backstage's PlaceholderProcessor does.
      const text = entity.spec?.definition?.$text;
      if (text) {
        const target = resolve(dirname(file), text);
        assert.ok(existsSync(target), `${entity.metadata.name}: $text target ${text} not found`);
        entity.spec.definition = readFileSync(target, "utf8");
      }
      entities.push({ entity, file });
      if (entity.kind === "Location") {
        for (const target of entity.spec.targets ?? [entity.spec.target]) queue.push(resolve(dirname(file), target));
      }
    }
  }
  return entities;
}

const entities = loadCatalog("catalog/all.yaml");
const ref = (e) => `${e.kind.toLowerCase()}:${e.metadata.name}`;
const known = new Set(entities.map(({ entity }) => ref(entity)));
const resolveRef = (value, defaultKind) => (value.includes(":") ? value : `${defaultKind}:${value}`);

test("the catalog contains the platform's entities", () => {
  for (const expected of ["group:platform-team", "system:atlas-platform", "template:fastapi-service", "api:database-api"]) {
    assert.ok(known.has(expected), `missing ${expected}`);
  }
});

for (const { entity, file } of entities) {
  test(`${ref(entity)} is valid for Backstage (${file.split(/[\\/]/).slice(-2).join("/")})`, async () => {
    validateEnvelope(entity);
    const results = await Promise.all(KIND_VALIDATORS.map((v) => v.check(entity)));
    assert.ok(results.some(Boolean), `no validator accepted kind ${entity.kind}`);
  });
}

test("every owner, system, domain and relation points at a known entity", () => {
  for (const { entity } of entities) {
    const spec = entity.spec ?? {};
    const refs = [];
    if (spec.owner) refs.push(resolveRef(spec.owner, "group"));
    if (spec.system) refs.push(resolveRef(spec.system, "system"));
    if (spec.domain) refs.push(resolveRef(spec.domain, "domain"));
    if (spec.parent) refs.push(resolveRef(spec.parent, "group"));
    for (const child of spec.children ?? []) refs.push(resolveRef(child, "group"));
    for (const r of [...(spec.dependsOn ?? []), ...(spec.providesApis ?? [])]) refs.push(resolveRef(r, "api"));
    for (const r of refs) assert.ok(known.has(r.replace("default/", "")), `${ref(entity)} -> unknown ${r}`);
  }
});

test("the database API definition is the XRD itself", () => {
  const api = entities.find(({ entity }) => ref(entity) === "api:database-api").entity;
  assert.match(api.spec.definition, /kind: CompositeResourceDefinition/);
});
