import { glob, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";

export const defaultBase = "https://github.com/Wertyk/second-coder/blob/v1.0-submission/";
const root = new URL("../", import.meta.url);

const local = "ONLY_ON_DEVICE";
const prefer = "PREFER_ON_DEVICE";
const cloud = "ONLY_IN_CLOUD";
const localData = "REAL / DEMO / SYNTHETIC / AGGREGATE (guarded writer)";
const cloudData = "CODEBOOK / SYNTHETIC / DEMO / REAL_CONSENTED / AGGREGATE";
const allData = `REAL / ${cloudData}`;
const lastResort = "cloud_last_resort_model";
const teacherKeys = `teacher_model → teacher_fallback_model → ${lastResort}`;
const demoKeys = `demo_cloud_model → teacher_fallback_model → ${lastResort}`;
const writerKeys = `writer_cloud_model → teacher_fallback_model → ${lastResort}`;
const auditorKeys = `auditor_model → auditor_fallback_model → ${lastResort}`;

// The AST supplies the call sites. The explanations and data policy are editorial.
const descriptions = {
  client: ["Shared client", "All modes", "—", "—", "Initialize after App Check and request limited-use tokens."],
  local: ["localCoder", local, localData, "Nano", "Code imported rows and score stress examples locally. Keep hybrid prompts on device during a cloud cooldown."],
  demo: ["demoCoder", prefer, "DEMO / SYNTHETIC", demoKeys, "Prefer Nano and let judges try fictional data without it."],
  teacher: ["teacher", cloud, "CODEBOOK / SYNTHETIC", teacherKeys, "Generate stress sets and rewrite from training errors."],
  auditor: ["auditor", cloud, "REAL_CONSENTED / DEMO", auditorKeys, "Measure agreement on approved rows. The ledger records imported rows as REAL_CONSENTED and fictional rows as DEMO."],
  writer: ["writer", prefer, "AGGREGATE", writerKeys, "Stream a draft from the descriptive Methods text even without Nano."],
  preflight: ["Pre-flight coder adapters", `${local} / ${prefer}`, "SYNTHETIC", `Nano / ${demoKeys}`, "Score stress sets locally or explicitly use the cloud stand-in."],
  hybrid: ["Shared hybrid factory", prefer, "DEMO / SYNTHETIC / AGGREGATE", `Nano / ${demoKeys} / ${writerKeys}`, "Apply the prompt and schema to both backends."],
  cloud: ["Shared cloud factory", cloud, "CODEBOOK / SYNTHETIC / DEMO / REAL_CONSENTED", `${teacherKeys} / ${auditorKeys}`, "Construct cloud-only requests after privacy checks."],
  probe: ["deviceProbe / download", prefer, "—", "Nano", "Initialize the browser model through Firebase after a user gesture."],
  availability: ["Device availability", "Chrome Prompt API check", "—", "Nano", "Require available English text I/O for guarded coding."],
  dispatch: ["Private dispatch", "All modes", allData, "By target", "Centralize routing, schema validation, ledger and SDK invocation."],
  stream: ["Private streaming dispatch", "All modes", "AGGREGATE / SYNTHETIC", "By target", "Check chunk sources and validate the final structured output."],
  devLocal: ["DEV spike / local probe", local, "SYNTHETIC / fixed probes", "Nano", "Measure structured output and on-device source."],
  devCloud: ["DEV spike / cloud probe", cloud, "CODEBOOK / SYNTHETIC / fixed probes", `${teacherKeys} / demo_cloud_model / probe override`, "Measure cloud reachability and teacher behavior."],
  devHybrid: ["DEV spike / hybrid probe", prefer, "SYNTHETIC", "demo_cloud_model", "Exercise safe fallback with a fictional row."],
  devGenerator: ["DEV demo generator", cloud, "CODEBOOK / SYNTHETIC", "demo_generator_model → demo_generator_fallback_model", "Create the fictional dataset with a separate model from the teacher."],
};

const roles = {
  getAI: "client",
  createLocalCoder: "local",
  prepareLocalCoder: "local",
  runGuardedLocal: "local",
  runGuardedLocalStream: "local",
  runConsentedAudit: "auditor",
  createDeviceProbe: "probe",
  initializeDeviceModel: "probe",
  getDeviceAvailability: "availability",
  availability: "availability",
  preflightTeacher: "teacher",
  codingRunModels: "local",
  cloudAuditor: "auditor",
  methodsWriter: "writer",
  generateContent: "dispatch",
  generateContentStream: "stream",
};

const shared = {
  createDemoCoder: "hybrid",
  createCloudModel: "cloud",
  getCloudModel: "dispatch",
  preflightCoders: "preflight",
  runTeacher: "teacher",
  runInference: "dispatch",
  runStream: "writer",
};
const declarations = new Set([
  "preflightTeacher", "codingRunModels", "preflightCoders", "cloudAuditor", "methodsWriter",
  "createDemoCoder", "createCloudModel",
]);
const calls = new Set(["getGenerativeModel", ...Object.keys(roles), ...Object.keys(shared)]);

function nameOf(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteral(expression.argumentExpression)) {
    return expression.argumentExpression.text;
  }
}

export function findTouchPoints(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = new Map();
  const namespaces = new Set();
  const points = [];

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const sdk = ["firebase/ai", "@firebase/ai"].includes(statement.moduleSpecifier.text);
    const bindings = statement.importClause?.namedBindings;
    if (sdk && bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const { name, propertyName } of bindings.elements) {
      const original = (propertyName ?? name).text;
      if (sdk || calls.has(original)) imports.set(name.text, original);
    }
  }

  function record(node, name, details = {}) {
    points.push({ name, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, ...details });
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = nameOf(node.expression);
      const imported = ts.isIdentifier(node.expression) && imports.get(callee);
      const name = imported || callee;
      const expression = node.expression;
      const namespace = (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression))
        && namespaces.has(nameOf(expression.expression));
      if (name && (imported || namespace || calls.has(name))) {
        const params = node.arguments[1];
        const mode = name === "getGenerativeModel" && params && ts.isObjectLiteralExpression(params)
          ? params.properties.find(property => ts.isPropertyAssignment(property) && nameOf(property.name) === "mode")
          : undefined;
        if (mode) {
          let scope = node.parent;
          while (scope && !ts.isFunctionDeclaration(scope)) scope = scope.parent;
          const factory = scope?.name?.text;
          record(expression, name, { mode: nameOf(mode.initializer), ...(factory && { factory }) });
        } else {
          record(expression, name);
        }
      }
    } else if (ts.isFunctionDeclaration(node) && declarations.has(node.name?.text)) {
      record(node.name, node.name.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return points.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name, "en"));
}

export async function inventory() {
  const files = (await Array.fromAsync(glob("src/**/*.{ts,tsx,mts,cts}", { cwd: root }))).sort();
  return (await Promise.all(files.map(async file => {
    const path = file.replaceAll("\\", "/");
    return findTouchPoints(path, await readFile(new URL(path, root), "utf8")).map(point => ({ ...point, file: path }));
  }))).flat();
}

function describe({ name, file, mode, factory }) {
  if (name === "getGenerativeModel") {
    if (mode === local) return "local";
    if (mode === cloud) return "cloud";
    if (mode === prefer) return factory === "createDeviceProbe" ? "probe" : "hybrid";
    return undefined;
  }
  if (file.startsWith("src/dev/generateDemo/") && name === "runTeacher") return "devGenerator";
  if (file.startsWith("src/dev/spike/")) {
    if (["prepareLocalCoder", "runGuardedLocal", "runGuardedLocalStream"].includes(name)) return "devLocal";
    if (["runTeacher", "createCloudModel", "runStream"].includes(name)) return "devCloud";
    if (name === "createDemoCoder") return "devHybrid";
  }
  if (name === "createDemoCoder" || name === "runInference") {
    if (file.endsWith("/adapters/coders.ts")) return "demo";
    if (file.endsWith("/adapters/writer.ts")) return "writer";
    if (file.endsWith("/ai/teacher.ts")) return "teacher";
  }
  if (name === "createCloudModel") {
    if (file.endsWith("/adapters/auditor.ts")) return "auditor";
    if (file.endsWith("/ai/teacher.ts")) return "teacher";
  }
  return roles[name] ?? shared[name];
}

function escapeCell(text) {
  return text.replaceAll("|", "\\|");
}

export function renderTable(points, base = defaultBase) {
  const groups = new Map(Object.keys(descriptions).map(role => [role, new Map()]));
  for (const point of points) {
    const role = describe(point);
    if (!groups.has(role)) throw new Error(`Describe ${point.name} at ${point.file}:${point.line} in the AI inventory.`);
    const sites = groups.get(role);
    const key = `${point.file}:${point.line}`;
    if (!sites.has(key)) sites.set(key, point);
  }
  const header = "| Role / instance | Inference mode | Data classes | Model key | Why this mode | File:line |";
  const rows = [header, "| --- | --- | --- | --- | --- | --- |"];
  for (const [role, sites] of groups) {
    if (sites.size === 0) continue;
    const links = [...sites].map(([label, { file, line }]) => base
      ? `[${label}](${base.replace(/\/$/, "")}/${file}#L${line})` : `\`${label}\``).join("<br>");
    rows.push(`| ${[...descriptions[role], links].map(escapeCell).join(" | ")} |`);
  }
  return rows.join("\n");
}

export function updateReadme(readme, table) {
  const begin = "<!-- AI-CALLS:BEGIN -->";
  const end = "<!-- AI-CALLS:END -->";
  const start = readme.indexOf(begin);
  const stop = readme.indexOf(end);
  if (start < 0 || stop < start || readme.lastIndexOf(begin) !== start || readme.lastIndexOf(end) !== stop) {
    throw new Error("README must contain one ordered pair of AI inventory markers.");
  }
  const eol = readme.includes("\r\n") ? "\r\n" : "\n";
  return [readme.slice(0, start + begin.length), table.replaceAll("\n", eol), readme.slice(stop)].join(eol);
}

async function main() {
  const { values } = parseArgs({ options: {
    base: { type: "string" }, check: { type: "boolean" }, write: { type: "boolean" },
  } });
  const table = renderTable(await inventory(), values.base);
  if (!values.check && !values.write) {
    console.log(table);
    return;
  }
  const path = new URL("README.md", root);
  const readme = await readFile(path, "utf8");
  const updated = updateReadme(readme, table);
  if (values.check) {
    if (updated !== readme) throw new Error("README AI inventory is stale. Run pnpm docs:ai-calls.");
    console.log("README AI inventory is current.");
  } else {
    await writeFile(path, updated);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
