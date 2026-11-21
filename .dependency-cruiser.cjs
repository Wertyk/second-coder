const aiSdk = "(?:^|/)node_modules/(?:firebase/ai|@firebase/ai)(?:/|$)|^(?:firebase/ai|@firebase/ai)(?:/|$)";
const firebaseSdk = "(?:^|/)node_modules/(?:firebase|@firebase)(?:/|$)|^(?:firebase|@firebase)(?:/|$)";

const packagePath = name => `(?:^|/)node_modules/${name}(?:/|$)|^${name}(?:/|$)`;
const uiPackages = "(?:react(?:-dom|-router)?|lucide-react|zustand|clsx|tailwind-merge|class-variance-authority|@radix-ui/react-slot)";

module.exports = {
  forbidden: [
    { name: "domain-only", severity: "error", from: { path: "^src/domain/" }, to: { pathNot: "^src/domain/" } },
    { name: "application-only-domain-and-application", severity: "error", from: { path: "^src/application/" },
      to: { pathNot: "^src/(?:domain|application)/" } },
    { name: "infrastructure-no-ui-or-composition", severity: "error", from: { path: "^src/infrastructure/" },
      to: { path: "^src/(?:presentation|main|application/(?!ports/))" } },
    { name: "presentation-only-ui-application-and-domain", severity: "error", from: { path: "^src/presentation/" },
      to: { pathNot: `^src/(?:presentation|application|domain)/|${packagePath(uiPackages)}` } },
    { name: "dexie-only-in-persistence", severity: "error", from: { pathNot: "^src/infrastructure/persistence/" },
      to: { path: packagePath("dexie") } },
    { name: "papaparse-only-in-io", severity: "error", from: { pathNot: "^src/infrastructure/io/" },
      to: { path: packagePath("papaparse") } },
    { name: "sensitive-brand-only-in-import", severity: "error", from: { pathNot: "^src/application/usecases/importDataset\\.ts$" },
      to: { path: "^src/domain/privacy/markSensitive\\.ts$" } },
    { name: "local-model-only-in-invoke", severity: "error", from: { pathNot: "^src/infrastructure/ai/invoke\\.ts$" },
      to: { path: "^src/infrastructure/ai/localModel\\.ts$" } },
    { name: "firebase-ai-only-in-ai", severity: "error", from: { pathNot: "^src/infrastructure/ai/" }, to: { path: aiSdk } },
    { name: "firebase-only-in-infrastructure", severity: "error", from: { pathNot: "^src/infrastructure/" }, to: { path: firebaseSdk } },
    { name: "dev-only-from-composition-entry", severity: "error", from: { pathNot: "^src/(?:dev/|main/main\\.tsx$)" },
      to: { path: "^src/dev/" } },
    { name: "one-lazy-dev-entry", severity: "error", from: { path: "^src/main/main\\.tsx$" },
      to: { path: "^src/dev/", pathNot: "^src/dev/router\\.ts$" } },
    { name: "dev-entry-must-be-dynamic", severity: "error", from: { path: "^src/main/main\\.tsx$" },
      to: { path: "^src/dev/", dynamic: false } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};
