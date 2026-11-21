// Lints GitHub workflow and action YAML without external binaries:
// 1. YAML parses; 2. validates against the SchemaStore JSON Schemas (vendored in scripts/schemas/);
// 3. semantic checks: local `uses: ./path` exists, composite `run` steps declare a shell,
//    `steps.<id>` references point at real step ids, `${{ }}` expressions are balanced.
// Usage: node scripts/lint-workflows.mjs [files...]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));
const schema = (name) => JSON.parse(readFileSync(join(root, "scripts", "schemas", `${name}.json`), "utf8"));
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const validateWorkflow = ajv.compile(schema("github-workflow"));
const validateAction = ajv.compile(schema("github-action"));

const wfDir = join(root, ".github", "workflows");
const files = process.argv.slice(2).length
  ? process.argv.slice(2).map((f) => resolve(process.cwd(), f))
  : [
      ...(existsSync(wfDir) ? readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(wfDir, f)) : []),
      join(root, "action", "action.yml"),
    ];

let problems = 0;
const report = (file, msg) => {
  problems++;
  console.log(`${relative(root, file)}: ${msg}`);
};

function checkSteps(file, steps, where, composite) {
  const ids = new Set(steps.map((s) => s.id).filter(Boolean));
  steps.forEach((step, i) => {
    const label = `${where} step ${i + 1}${step.name ? ` "${step.name}"` : ""}`;
    if (typeof step.uses === "string" && step.uses.startsWith("./")) {
      const dir = join(root, step.uses);
      if (!existsSync(join(dir, "action.yml")) && !existsSync(join(dir, "action.yaml"))) report(file, `${label}: local action ${step.uses} not found`);
    }
    if (typeof step.uses === "string" && !step.uses.startsWith("./") && !/@[\w.-]+$/.test(step.uses)) {
      report(file, `${label}: action ${step.uses} is not pinned to a version`);
    }
    if (composite && step.run && !step.shell) report(file, `${label}: composite run steps need "shell"`);
    const text = JSON.stringify(step);
    for (const m of text.matchAll(/steps\.([A-Za-z0-9_-]+)\./g)) {
      if (!ids.has(m[1])) report(file, `${label}: references unknown step id "${m[1]}"`);
    }
  });
}

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const opens = (text.match(/\$\{\{/g) ?? []).length;
  const closes = (text.match(/\}\}/g) ?? []).length;
  if (opens !== closes) report(file, `unbalanced \${{ }} expressions (${opens} open, ${closes} close)`);
  let doc;
  try {
    doc = parse(text);
  } catch (err) {
    report(file, `YAML error: ${err.message}`);
    continue;
  }
  const isAction = /action\.ya?ml$/.test(file);
  const validate = isAction ? validateAction : validateWorkflow;
  if (!validate(doc)) {
    for (const e of validate.errors ?? []) report(file, `schema: ${e.instancePath || "/"} ${e.message}`);
  }
  if (isAction && doc?.runs?.using === "composite") checkSteps(file, doc.runs.steps ?? [], "runs", true);
  if (!isAction) for (const [name, job] of Object.entries(doc?.jobs ?? {})) checkSteps(file, job.steps ?? [], `job ${name}`, false);
}

console.log(problems ? `\n${problems} problem(s) in ${files.length} file(s).` : `OK: ${files.length} file(s) valid.`);
process.exit(problems ? 1 : 0);
