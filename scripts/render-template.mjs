// Render every test case of a software template into <outDir>/<name>/.
//   node scripts/render-template.mjs [template.yaml] [test-parameters.yaml] [outDir]
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { scaffold } from "./scaffolder.mjs";

const [
  templateFile = "templates/fastapi-service/template.yaml",
  parametersFile = "templates/fastapi-service/test-parameters.yaml",
  outDir = "build/rendered",
] = process.argv.slice(2);

for (const parameters of YAML.parse(readFileSync(parametersFile, "utf8"))) {
  const workspace = join(outDir, parameters.name);
  rmSync(workspace, { recursive: true, force: true });
  const { external } = scaffold(templateFile, parameters, workspace);
  console.log(`rendered ${parameters.name} -> ${workspace}`);
  for (const step of external) console.log(`  would run ${step.action} (${step.id})`);
}
