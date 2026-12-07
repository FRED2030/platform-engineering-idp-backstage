// A small, offline stand-in for the Backstage scaffolder, used by CI to render
// a software template exactly the way Backstage would, without running Backstage:
//   - form answers are validated against the template's own JSON Schema pages
//   - Nunjucks with the scaffolder's ${{ }} delimiters, its parseRepoUrl filter,
//     and its rule that a value which is a single expression keeps its type
//   - fetch:template steps render file contents and file paths, and honour
//     copyWithoutTemplating
//   - every other step's input is rendered too, so a typo in any expression fails
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import Ajv from "ajv";
import { minimatch } from "minimatch";
import nunjucks from "nunjucks";
import YAML from "yaml";

const env = new nunjucks.Environment(null, {
  autoescape: false,
  throwOnUndefined: true,
  tags: { variableStart: "${{", variableEnd: "}}" },
});

env.addFilter("parseRepoUrl", (url) => {
  const [host, query = ""] = String(url).split("?");
  const params = new URLSearchParams(query);
  const owner = params.get("owner");
  const repo = params.get("repo");
  if (!host || !owner || !repo) throw new Error(`invalid repoUrl: ${url}`);
  return { host, owner, repo };
});

const SINGLE_EXPRESSION = /^\$\{\{[^}]*\}\}$/;

function renderValue(value, context) {
  if (typeof value === "string") {
    const rendered = env.renderString(value, context);
    if (SINGLE_EXPRESSION.test(value.trim())) {
      try {
        return JSON.parse(rendered); // booleans and numbers keep their type
      } catch {
        return rendered;
      }
    }
    return rendered;
  }
  if (Array.isArray(value)) return value.map((v) => renderValue(v, context));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderValue(v, context)]));
  }
  return value;
}

export function loadTemplate(templateFile) {
  return YAML.parse(readFileSync(templateFile, "utf8"));
}

/** Validate form answers against the template's parameter pages (JSON Schema). Throws on error. */
export function validateParameters(template, parameters) {
  const pages = [].concat(template.spec.parameters);
  const schema = {
    type: "object",
    properties: Object.assign({}, ...pages.map((p) => p.properties ?? {})),
    required: pages.flatMap((p) => p.required ?? []),
  };
  const ajv = new Ajv({ strict: false, useDefaults: true, allErrors: true });
  const validate = ajv.compile(schema);
  const answers = structuredClone(parameters);
  if (!validate(answers)) {
    throw new Error(`invalid parameters: ${ajv.errorsText(validate.errors)}`);
  }
  return answers;
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/**
 * Render a template into `workspace`. Returns the steps that would talk to
 * external systems (publish, pull request, catalog), with their rendered input.
 */
export function scaffold(templateFile, parameters, workspace) {
  const template = loadTemplate(templateFile);
  const answers = validateParameters(template, parameters);
  const templateDir = dirname(resolve(templateFile));
  const steps = {};
  const external = [];

  for (const step of template.spec.steps) {
    const input = renderValue(step.input ?? {}, { parameters: answers, steps });
    if (step.action === "fetch:template") {
      const source = resolve(templateDir, input.url);
      const target = resolve(workspace, input.targetPath ?? ".");
      const verbatim = input.copyWithoutTemplating ?? [];
      const context = { values: input.values ?? {} };
      for (const file of walk(source)) {
        const rel = relative(source, file).split("\\").join("/");
        const copyAsIs = verbatim.some((glob) => minimatch(rel, glob, { dot: true }));
        const outRel = env.renderString(rel, context);
        const content = readFileSync(file, "utf8");
        const out = join(target, outRel);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, copyAsIs ? content : env.renderString(content, context));
      }
    } else {
      external.push({ id: step.id, action: step.action, input });
    }
    // Plausible outputs, so later steps can reference them.
    steps[step.id] = {
      output: {
        remoteUrl: `https://example.test/${step.id}`,
        repoContentsUrl: `https://example.test/${step.id}/blob/main`,
        entityRef: `component:default/${answers.name}`,
      },
    };
  }
  renderValue(template.spec.output ?? {}, { parameters: answers, steps });
  return { answers, external };
}

// CLI: node scripts/render-template.mjs <template.yaml> <parameters.yaml> <outDir>
