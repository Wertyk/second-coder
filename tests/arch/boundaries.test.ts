import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

function sourceFiles(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const child = posix.join(path, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(child) ? [child] : [];
  });
}

function scan(visit: (node: ts.Node, file: string) => void) {
  for (const file of sourceFiles("src")) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function walk(node: ts.Node) {
      visit(node, file);
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
}

function importSpecifier(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
    return node.arguments[0];
  }
}

function isDevGuarded(node: ts.Node): boolean {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (ts.isIfStatement(parent) && parent.thenStatement === child &&
        parent.expression.getText() === "import.meta.env.DEV") return true;
  }
  return false;
}

describe("architecture boundaries", () => {
  it("restricts the sensitive-text marker to importDataset", () => {
    const sites: string[] = [];
    scan((node, file) => {
      if (!ts.isIdentifier(node) || node.text !== "markSensitive" || ts.isVariableDeclaration(node.parent)) return;
      sites.push(file);
    });
    expect([...new Set(sites)]).toEqual(["src/application/usecases/importDataset.ts"]);
  });

  it("creates ConsentedText only inside the audit consent release", () => {
    const sites: { file: string; functionName?: string }[] = [];
    scan((node, file) => {
      if ((!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) || node.type.getText() !== "ConsentedText") return;
      let owner = node.parent;
      while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent;
      sites.push({ file, functionName: owner && ts.isFunctionDeclaration(owner) ? owner.name?.text : undefined });
    });
    expect(sites).toEqual([{ file: "src/application/usecases/requestAudit.ts", functionName: "releaseConsent" }]);
  });

  it("keeps storage and CSV SDKs in their adapter directories and presentation outside infrastructure", () => {
    const violations: string[] = [];
    scan((node, file) => {
      const specifier = importSpecifier(node);
      if (!specifier || !ts.isStringLiteralLike(specifier)) return;
      const value = specifier.text;
      const path = value.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), value)) : value.replace(/^@\//, "src/");
      if ((/^dexie(?:\/|$)/.test(value) && !file.startsWith("src/infrastructure/persistence/")) ||
          (/^papaparse(?:\/|$)/.test(value) && !file.startsWith("src/infrastructure/io/")) ||
          (file.startsWith("src/presentation/") && path.startsWith("src/infrastructure/"))) {
        violations.push(`${file}: ${value}`);
      }
    });
    expect(violations).toEqual([]);
  });

  it("restricts firebase/ai to infrastructure/ai and other Firebase imports to infrastructure", () => {
    const violations: string[] = [];
    scan((node, file) => {
      const specifier = importSpecifier(node);
      if (!specifier || !ts.isStringLiteralLike(specifier) || !/^(?:firebase|@firebase)(?:\/|$)/.test(specifier.text)) return;
      const ai = /^(?:firebase\/ai|@firebase\/ai)(?:\/|$)/.test(specifier.text);
      const allowed = ai ? "src/infrastructure/ai/" : "src/infrastructure/";
      if (!file.startsWith(allowed)) violations.push(`${file}: ${specifier.text}`);
    });
    expect(violations).toEqual([]);
  });

  it("has one AI client entry point", () => {
    const sites: string[] = [];
    scan((node, file) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "getAI") {
        sites.push(file);
      }
    });
    expect(sites).toEqual(["src/infrastructure/ai/client.ts"]);
  });

  it("has a private inference dispatcher and constructs SDK local models only in localModel", () => {
    const invoke = readFileSync("src/infrastructure/ai/invoke.ts", "utf8");
    expect(invoke).not.toMatch(/export\s+(?:async\s+)?function\s+(?:invoke|generate)\b/);
    const local: string[] = [];
    const rawCalls: string[] = [];
    scan((node, file) => {
      if (ts.isPropertyAccessExpression(node) && node.getText() === "InferenceMode.ONLY_ON_DEVICE") local.push(file);
      const sdkMember = ts.isPropertyAccessExpression(node) ? node.name.text :
        ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
      if (sdkMember === "generateContent" || sdkMember === "generateContentStream") rawCalls.push(file);
    });
    expect(local).toEqual(["src/infrastructure/ai/localModel.ts"]);
    expect([...new Set(rawCalls)]).toEqual(["src/infrastructure/ai/invoke.ts"]);
  });

  it("restricts the raw local coder to guarded invocation", () => {
    const importers: string[] = [];
    scan((node, file) => {
      const specifier = importSpecifier(node);
      if (!specifier || !ts.isStringLiteralLike(specifier) || !specifier.text.startsWith(".")) return;
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.text)).replace(/\.[cm]?[jt]sx?$/, "");
      if (target === "src/infrastructure/ai/localModel") importers.push(file);
    });
    expect(importers).toEqual(["src/infrastructure/ai/invoke.ts"]);
  });

  it("keeps the generator's intended labels out of the app source", () => {
    const files = sourceFiles("src").filter(file => !file.startsWith("src/dev/"));
    expect(files.filter(file => /intended\.csv/.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("only enters dev code via an import in the DEV branch of the composition root", () => {
    const entries: unknown[] = [];
    scan((node, file) => {
      if (file.startsWith("src/dev/")) return;
      const specifier = importSpecifier(node);
      if (!specifier || !ts.isStringLiteralLike(specifier) || !specifier.text.startsWith(".")) return;
      const target = posix.normalize(posix.join(posix.dirname(file), specifier.text));
      if (!target.startsWith("src/dev/")) return;
      entries.push({
        file,
        target,
        dynamic: ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword,
        guarded: isDevGuarded(node),
      });
    });
    expect(entries).toEqual([{
      file: "src/main/main.tsx",
      target: "src/dev/router",
      dynamic: true,
      guarded: true,
    }]);
  });
});

it("keeps the retired assurance wording out of the app source", () => {
  const retired = ["veri", "fied"].join("");
  const files = sourceFiles("src").filter(file => readFileSync(file, "utf8").toLowerCase().includes(retired));
  expect(files).toEqual([]);
});
