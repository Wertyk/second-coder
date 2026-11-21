import { fakeGuestAuth } from "../fakes/auth";
import { allowCloud } from "../fakes/ai";
import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import { defaults } from "../../src/application/config/defaults";
import { createAppRuntime } from "../../src/application/usecases/appRuntime";
// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Navigate, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CodingPage } from "../../src/presentation/routes/CodingPage";
import { compileCodebook } from "../../src/application/usecases/compileCodebook";
import { fakePreflightStores } from "../fakes/preflight";
import type { AppServices } from "../../src/application/services";
import type { NanoState } from "../../src/application/ports/deviceModel";
import { editCodebook } from "../../src/application/usecases/editCodebook";
import { getLedgerSummary } from "../../src/application/usecases/getLedgerSummary";
import { importDataset } from "../../src/application/usecases/importDataset";
import { loadDemoDataset } from "../../src/application/usecases/loadDemoDataset";
import { demoFiles } from "../../src/infrastructure/io/demoFiles";
import { createPreflightSync } from "../../src/infrastructure/firebase/firestore/preflightSync";
import { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexiePreflightQueue } from "../../src/infrastructure/persistence/dexie/preflight";
import { papaparseCsv } from "../../src/infrastructure/io/papaparseCsv";
import { demoCodebook } from "../../src/dev/demo/codebook";
import { listProjects } from "../../src/application/usecases/listProjects";
import { NanoCard } from "../../src/presentation/components/NanoCard";
import { ServicesProvider } from "../../src/presentation/viewmodels/context";
import { Workspace } from "../../src/presentation/routes/Workspace";
import { useWorkspaceState } from "../../src/presentation/state/workspace";
import { DataPage } from "../../src/presentation/routes/DataPage";
import { CodebookPage } from "../../src/presentation/routes/CodebookPage";
import { ReliabilityPage } from "../../src/presentation/routes/ReliabilityPage";
import { PreflightPage } from "../../src/presentation/routes/PreflightPage";
import { ExportPage } from "../../src/presentation/routes/ExportPage";
import { LedgerPage } from "../../src/presentation/routes/LedgerPage";
import { fakeData, fakeDevice, fakeLedger } from "../fakes/local";
import { entry } from "../fakes/fixtures";
import { diffWords } from "../../src/domain/reliability/wordDiff";
import { connection, demoProject, realProject } from "../fakes/coding";
import { prediction, reliabilityFixture, setCodebook } from "../fakes/reliability";
import { dexieRepositories } from "../../src/infrastructure/persistence/dexie/repositories";

afterEach(cleanup);
beforeEach(() => useWorkspaceState.setState({ onboardingDismissed: true }));

it("explains the first-run privacy split and restores focus when help is reopened and dismissed", async () => {
  useWorkspaceState.setState({ onboardingDismissed: false });
  const user = userEvent.setup();
  workspace(false, []);
  const dialog = await screen.findByRole("dialog", { name: "How it works" });
  expect(dialog).toHaveTextContent(/imported survey responses, labels, gold labels, and reviews/i);
  expect(dialog).toHaveTextContent(/chrome:\/\/on-device-internals/);
  await user.click(within(dialog).getByRole("button", { name: "Import my data" }));
  expect(screen.getByLabelText("CSV file")).toHaveFocus();
  const reopen = screen.getByRole("button", { name: "How it works" });
  await user.click(reopen);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close guide" }));
  expect(reopen).toHaveFocus();
  expect(JSON.parse(localStorage.getItem("second-coder.workspace")!).state.onboardingDismissed).toBe(true);
});

it("shows a current Data step and explains why downstream steps are blocked", async () => {
  workspace(false, []);
  const steps = screen.getByRole("list", { name: "Project steps" });
  expect(within(steps).getByText("Data").closest("li")).toHaveTextContent("Current");
  expect(within(steps).getByText("Coding").closest("li")).toHaveTextContent("Blocked · Activate a pre-flight prompt");
});

it.each([
  [{ kind: "checking" }, "Checking Chrome"],
  [{ kind: "unsupported" }, "Prompt API unavailable"],
  [{ kind: "unavailable" }, "On-device model unavailable"],
  [{ kind: "downloadable" }, "Download Nano"],
  [{ kind: "downloading", progress: 0.42 }, "42%"],
  [{ kind: "ready", warm: false }, "Nano is ready"],
  [{ kind: "error", message: "Try again" }, "Try again"],
] as [NanoState, string][])("renders the Nano card for %j", (state, label) => {
  render(<NanoCard state={state} requestDownload={vi.fn()} recheck={vi.fn()} />);
  expect(screen.getByText(label, { exact: false })).toBeVisible();
  if (state.kind === "downloading") expect(screen.getByRole("progressbar")).toHaveValue(0.42);
  if (state.kind === "unsupported" || state.kind === "unavailable") {
    expect(screen.getByText(/Gemma 4 for Built-in AI/)).toBeVisible();
    expect(screen.getByText("chrome://on-device-internals")).toBeVisible();
  }
});

it("calls the download handler directly from the Nano button", async () => {
  const user = userEvent.setup();
  const requestDownload = vi.fn();
  render(<NanoCard state={{ kind: "downloadable" }} requestDownload={requestDownload} recheck={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Download Nano" }));
  expect(requestDownload).toHaveBeenCalledOnce();
});

function workspace(withDemo = false, records = [entry({ items: 7, inferenceSource: "in_cloud" })], path = "/", overrides?: Partial<AppServices>) {
  const data = fakeData();
  const ledger = fakeLedger(records);
  const parsed = {
    ok: true as const, value: { headers: ["id", "answer"], records: [
      { id: "1", answer: "A written response." }, { id: "2", answer: "" },
    ] },
  };
  const connectivity = { isOnline: () => true, subscribe: () => () => {} };
  const config = { init: async () => ({ source: "remote" as const, warnings: ["A fixture setting was clamped."] }), get: () => defaults };
  const auth = fakeGuestAuth(async () => ({ uid: "abcd5678" }));
  const services: AppServices = {
    connectivity, config, auth, cloudAccess: allowCloud, runtime: createAppRuntime({ connectivity, config, auth }),
    fileSink: { download: vi.fn() },
    nano: fakeDevice({ kind: "unsupported" }),
    ledger: getLedgerSummary(ledger),
    cloudSync: { subscribe(update) { update([]); return () => {}; }, retry: async () => {}, dismiss: async () => {} },
    projects: listProjects(data.projects, data.rows),
    deleteProject: async () => ({ cloudQueued: false }),
    datasets: importDataset({ ...data, csv: {
      parse: async () => parsed,
      preview: async () => ({ ok: true, value: { ...parsed.value, rowCount: 2 } }),
    } }),
    demo: withDemo ? loadDemoDataset({ ...data, csv: papaparseCsv, demo: demoFiles })
      : async () => ({ ok: false, error: "demo-not-available" }),
    codebook: editCodebook({ ...data, codebookJson }),
    coding: {
      live: () => null, subscribeLive: () => () => {}, subscribe: () => () => {},
      read: async () => { throw new Error("Not used."); },
      start: async () => {}, resume: async () => {}, pause: () => {}, cancel: async () => {}, review: async () => {},
    },
    reliability: {
      subscribe: () => () => {}, read: async () => { throw new Error("Not used."); },
      drawGoldSample: async () => {}, recordGoldLabel: async () => {}, completeIndependentRound: async () => {},
      resolveDisagreement: async () => {}, exportGold: async () => null,
    },
    requestAudit: async () => {},
    results: { read: async () => { throw new Error("Not used."); }, download: async () => {} },
    methods: { read: async () => null, enabled: () => false, polish: async () => { throw new Error("Not used."); } },
    recordedPreflight: { load: async () => null, useRecorded: async () => false },
    preflight: compileCodebook({
      ...fakePreflightStores(), cloudAccess: allowCloud, codebooks: data.codebooks, config, connectivity,
      ids: data.ids, clock: { now: Date.now }, device: fakeDevice({ kind: "unsupported" }),
      teacher: { generate: async () => { throw new Error("Not used."); }, rewrite: async () => { throw new Error("Not used."); } },
      demoCoder: { code: async () => [] }, localCoder: { code: async () => [] },
    }),
    ...overrides,
  };
  const router = createMemoryRouter([{ path: "/", Component: Workspace, children: [
    { index: true, Component: DataPage },
    { path: "data", Component: DataPage },
    { path: "codebook", Component: CodebookPage },
    { path: "pre-flight", Component: PreflightPage },
    { path: "preflight", element: <Navigate to="/pre-flight" replace /> },
    { path: "coding", Component: CodingPage },
    { path: "reliability", Component: ReliabilityPage },
    { path: "ledger", Component: LedgerPage },
    { path: "export", Component: ExportPage },
  ] }], { initialEntries: [path] });
  render(<ServicesProvider value={services}><RouterProvider router={router} /></ServicesProvider>);
  return { services, rows: data.rows, router };
}

it("redirects the preflight alias to the canonical Pre-flight page", async () => {
  const { router } = workspace(false, [], "/preflight");
  expect(await screen.findByRole("heading", { name: "Pre-flight" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/pre-flight");
  expect(router.state.historyAction).toBe("REPLACE");
});

it("previews a file, defaults to no row ID column, and imports a selected ID column", async () => {
  const user = userEvent.setup();
  const { rows } = workspace();
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  expect(await screen.findByRole("table", { name: "CSV preview" })).toHaveTextContent("A written response.");
  await user.selectOptions(screen.getByLabelText("Response column"), "answer");
  const idColumn = screen.getByLabelText("Row ID column (optional)");
  expect(idColumn).toHaveValue("");
  await user.selectOptions(idColumn, "id");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  expect(await screen.findByText(/1 imported/)).toHaveTextContent("1 skipped");
  expect(await rows.list("project-1")).toMatchObject([{ sourceId: "1", ordinal: 1 }]);
  expect(within(screen.getByRole("list", { name: "Local projects" })).getByRole("button", { name: /^survey/ })).toBeVisible();
});

it("renders the privacy counter from the ledger and gives a typed missing-demo message", async () => {
  const user = userEvent.setup();
  workspace();
  await waitFor(() => expect(screen.getByRole("banner")).toHaveTextContent("Real rows that left this device: 7"));
  await user.click(screen.getByRole("button", { name: "Load demo dataset" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Demo dataset is unavailable");
});

it("validates codebook fields, saves a version and includes it in history", async () => {
  const user = userEvent.setup();
  const { services: data } = workspace();
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Codebook" }));
  const add = await screen.findByRole("button", { name: "Add code" });
  const save = screen.getByRole("button", { name: "Save codebook" });
  expect(save).toBeDisabled();
  for (let index = 0; index < 4; index++) await user.click(add);
  expect(screen.getAllByLabelText("Label")[0]).toHaveAttribute("aria-invalid", "true");
  screen.getAllByLabelText("Label").forEach((field, index) => fireEvent.change(field, { target: { value: `Code ${index + 1}` } }));
  screen.getAllByLabelText("Definition", { exact: true }).forEach((field, index) => fireEvent.change(field, { target: { value: `Definition ${index + 1}` } }));
  await user.click(screen.getByRole("checkbox", { name: "Exclude examples from teacher" }));
  await user.click(save);
  expect(await screen.findByText(/Saved version 1 · [a-f0-9]{8}/)).toBeVisible();
  expect(screen.getByText("v1")).toBeVisible();
  expect((await data.codebook.load("project-1")).head?.json.settings?.excludeExamplesFromTeacher).toBe(true);
});

it("shows ledger rows and exports the same metadata as JSON", async () => {
  const user = userEvent.setup();
  const { services: data } = workspace();
  await user.click(screen.getByRole("link", { name: "Ledger" }));
  expect(await screen.findByRole("table", { name: "Inference records" })).toHaveTextContent("in_cloud");
  await user.click(screen.getByRole("button", { name: "Export ledger JSON" }));
  expect(data.fileSink.download).toHaveBeenCalledWith(
    "second-coder-ledger.json", await data.ledger.exportJson(), "application/json",
  );
});

it("loads the demo file format, keeps source IDs, and shows the fictional banner across routes", async () => {
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/responses.csv")) return new Response('row_id,text\r\nr001,"I pick my own hours, which helps."\r\nr002,My kitchen chair is uncomfortable.\r\n');
    if (url.endsWith("/codebook.json")) return Response.json({ ...demoCodebook, hash: "fixture" });
    throw new Error("Unexpected demo asset request.");
  });
  vi.stubGlobal("fetch", fetch);
  try {
    const user = userEvent.setup();
    const { rows } = workspace(true);
    await user.click(screen.getByRole("button", { name: "Load demo dataset" }));
    expect(await screen.findByText("SYNTHETIC — fictional data")).toBeVisible();
    expect(within(screen.getByRole("list", { name: "Local projects" })).getByText("SYNTHETIC: Remote Work Wellbeing (fictional)")).toBeVisible();
    expect(await rows.list("project-1")).toMatchObject([
      { synthetic: true, sourceId: "r001", text: "I pick my own hours, which helps." },
      { synthetic: true, sourceId: "r002" },
    ]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/demo/remote-work-wellbeing/responses.csv",
      "/demo/remote-work-wellbeing/codebook.json",
    ]);
    await user.click(screen.getByRole("link", { name: "Codebook" }));
    expect(screen.getByText("SYNTHETIC — fictional data")).toBeVisible();
    await user.click(screen.getByRole("link", { name: "Pre-flight" }));
    expect(await screen.findByRole("heading", { name: "Pre-flight" })).toBeVisible();
    expect(await screen.findByText(/Codebook v1 · [a-f0-9]{8}/)).toBeVisible();
    expect(screen.getByText(/only the codebook and fictional answers/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Run pre-flight" })).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows the actual config source and warnings and truncates the anonymous uid", async () => {
  const user = userEvent.setup();
  const { services } = workspace();
  await user.click(screen.getByRole("link", { name: "Ledger" }));
  expect(screen.getByText("default")).toBeVisible();
  await act(async () => { const stop = services.runtime.start(); stop(); });
  expect(await screen.findByText("remote")).toBeVisible();
  expect(screen.getByText("A fixture setting was clamped.")).toBeVisible();
  expect(screen.getByText("Signed in (anonymous) · uid abcd…")).toBeVisible();
  expect(screen.queryByText(/abcd5678/)).toBeNull();
});

it("counts an interrupted cloud-capable REAL dispatch and still warns about its unknown outcome", async () => {
  const user = userEvent.setup();
  workspace(false, [entry({ mode: "prefer_on_device", status: "interrupted", inferenceSource: null })]);
  await user.click(screen.getByRole("link", { name: "Ledger" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/privacy warning/i);
  expect(screen.getByText("interrupted (outcome unknown)")).toBeVisible();
  expect(screen.getByRole("banner")).toHaveTextContent("Real rows that left this device: 1");
});

it("shows the violation count and late source from reconciled ledger entries", async () => {
  const user = userEvent.setup();
  workspace(false, [entry({ items: 3, status: "violation", inferenceSource: "in_cloud", lateSource: "in_cloud",
    awaitingSource: false, errorCode: "unexpected-inference-source" })]);
  await user.click(screen.getByRole("link", { name: "Ledger" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("1 inference source violation");
  expect(screen.getByRole("table", { name: "Inference records" })).toHaveTextContent("Late source in_cloud");
  expect(screen.getByRole("banner")).toHaveTextContent("Real rows that left this device: 3");
});

it("enables Coding in the workspace navigation", async () => {
  workspace(false, [], "/");
  await userEvent.click(screen.getByRole("link", { name: "Coding" }));
  expect(screen.getByRole("heading", { name: "Coding" })).toBeVisible();
});

it("imports a codebook into a REAL project, lists inline errors, and exports the saved version", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Codebook" }));

  const file = await screen.findByLabelText("Import codebook (JSON)");
  const exportButton = screen.getByRole("button", { name: "Export codebook (JSON)" });
  expect(exportButton).toBeDisabled();
  await user.upload(file, new File([JSON.stringify({ ...demoCodebook, codes: [] })], "codebook.json", { type: "application/json" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Add between 4 and 10 codes.");
  expect((await services.codebook.load("project-1")).head).toBeNull();

  await user.upload(file, new File([JSON.stringify(demoCodebook)], "codebook.json", { type: "application/json" }));
  expect(await screen.findByText(/Imported version 1/)).toBeVisible();
  expect(screen.getByLabelText("Codebook name")).toHaveValue(demoCodebook.name);
  expect(screen.getByRole("checkbox", { name: "Exclude examples from teacher" })).toBeChecked();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(exportButton);
  expect(services.fileSink.download).toHaveBeenCalledWith(
    "codebook-v1.json", expect.stringContaining(demoCodebook.name), "application/json",
  );
});

it("offers only other local projects with codebooks and copies the selected version", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  const csv = (name: string) => new File(["id,answer\n1,hello"], name + ".csv", { type: "text/csv" });
  await services.datasets.commit(csv("Source survey"), "answer");
  await services.datasets.commit(csv("Empty survey"), "answer");
  const source = await services.codebook.importJson("project-1", JSON.stringify(demoCodebook), null);
  if (!source.ok) throw new Error("Fixture import failed.");

  await user.upload(screen.getByLabelText("CSV file"), csv("Target survey"));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Codebook" }));

  const select = await screen.findByLabelText("Copy codebook from another project");
  expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["Select a project", "Source survey"]);
  await user.selectOptions(select, "project-1");
  await user.click(screen.getByRole("button", { name: "Copy codebook" }));
  expect(await screen.findByText(/Copied version 1/)).toBeVisible();
  expect((await services.codebook.load("project-3")).head).toMatchObject({ hash: source.head.hash, projectId: "project-3" });
  expect((await services.codebook.load("project-1")).history).toHaveLength(1);
});

it("shows blocked cloud jobs and retries one from Ledger diagnostics", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  const retry = vi.fn(async () => {});
  Object.assign(services, { cloudSync: {
    subscribe(update: (jobs: unknown[]) => void) {
      update([
        { id: "a", kind: "preflight-stress", status: "blocked", attempts: 1, lastErrorCode: "permission-denied", lastAttemptAt: 100 },
        { id: "b", kind: "preflight-report", status: "completed", attempts: 1, lastAttemptAt: 200 },
        { id: "c", kind: "preflight-report", status: "pending", attempts: 0, createdAt: 300 },
      ]);
      return () => {};
    },
    retry,
    dismiss: async () => {},
  } });
  await user.click(screen.getByRole("link", { name: "Ledger" }));
  expect(await screen.findByText("1 sync job blocked")).toBeVisible();
  const table = screen.getByRole("table", { name: "Cloud sync jobs" });
  const blocked = within(table).getByRole("row", { name: /blocked.*permission-denied/i });
  expect(blocked.querySelector("time")).toHaveAttribute("datetime", new Date(100).toISOString());
  expect(within(table).getByText("Completed")).toBeVisible();
  expect(within(table).getByText("Pending")).toBeVisible();
  await user.click(within(blocked).getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledWith("a");
});

it("shows the teacher fallback notice in pre-flight while the circuit is open", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  const deadline = Date.now() + 60_000;
  services.preflight.teacherFallbackUntil = () => deadline;
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Pre-flight" }));
  expect(await screen.findByText("Using fallback model (primary unavailable)")).toBeVisible();
});

it("shows a leftover legacy sync job as blocked with an unknown error and completes it after Retry", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const network = connection(false);
  const save = vi.fn(async () => {});
  const sync = createPreflightSync(dexiePreflightQueue(db), { save }, network);
  const stop = sync.start();
  try {
    // Opening the current schema first reproduces a legacy row that survived the migration.
    await db.open();
    await db.stressSets.add({
      id: "stress", projectId: "project", codebookHash: "fixture", generatorVersion: "stress-v1",
      train: [], val: [], teacherModels: { train: "fixture", val: "fixture" },
    });
    await db.jobs.add({ id: "legacy", kind: "preflight-stress", payloadRef: "stress", status: "failed", attempts: 5, nextAt: 0 });

    const user = userEvent.setup();
    const { services } = workspace(false, []);
    services.cloudSync = sync;
    await user.click(screen.getByRole("link", { name: "Ledger" }));
    await screen.findByText("1 sync job blocked");
    const table = within(screen.getByRole("table", { name: "Cloud sync jobs" }));
    const blocked = table.getByRole("row", { name: /Blocked/ });
    expect(blocked).toHaveTextContent("unknown");

    await user.click(within(blocked).getByRole("button", { name: "Retry" }));
    expect(await table.findByRole("row", { name: /Pending 0/ })).toBeVisible();
    const pending = await db.jobs.get("legacy");
    expect(pending).toMatchObject({ status: "pending", attempts: 0, nextAt: 0 });
    expect(pending?.lastErrorCode).toBeUndefined();
    expect(save).not.toHaveBeenCalled();

    network.setOnline(true);
    expect(await table.findByRole("row", { name: /Completed 1/ })).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "legacy", attempts: 0 }));
    expect(await db.jobs.get("legacy")).toMatchObject({ status: "completed", attempts: 1 });
  } finally {
    stop();
    cleanup();
    await db.delete();
  }
});

it("offers Resume for a saved pre-flight waiting for network", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  services.connectivity.isOnline = () => false;
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  const saved = await services.codebook.importJson("project-1", JSON.stringify(demoCodebook), null);
  if (!saved.ok) throw new Error("Fixture codebook save failed.");
  vi.spyOn(services.preflight, "pending").mockResolvedValue({ id: "queued", codebookId: saved.head.id, stage: "generate" });
  const resume = vi.spyOn(services.preflight, "resumeSaved");
  await user.click(screen.getByRole("link", { name: "Pre-flight" }));
  expect(await screen.findByText("Paused — waiting for network")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Resume" }));
  expect(resume).toHaveBeenCalledExactlyOnceWith("project-1", expect.objectContaining({ onProgress: expect.any(Function) }));
});

it("shows and dismisses an interrupted pre-flight marker from before checkpoint storage", async () => {
  const { default: Dexie } = await import("dexie");
  const name = crypto.randomUUID();
  const legacy = new Dexie(name);
  legacy.version(4).stores({ jobs: "id, kind, status, nextAt, [status+nextAt]" });
  const db = new LocalDatabase(name);
  const save = vi.fn(async () => {});
  const sync = createPreflightSync(dexiePreflightQueue(db), { save }, connection());
  const message = "Interrupted pre-flight from an earlier version — run pre-flight again";
  try {
    await legacy.table("jobs").add({
      id: "preflight-cloud-legacy", kind: "preflight-cloud", payloadRef: "legacy", status: "pending", attempts: 0, nextAt: 0,
    });
    legacy.close();
    await db.open();
    await db.preflightRuns.add({
      id: "current", projectId: "project", codebookId: "codebook", config: defaults, activate: false,
      waiting: { stage: "generate", key: "train" }, results: { generation: {}, stress: {}, evaluation: {}, rewrite: {} },
    });
    await db.jobs.add({
      id: "preflight-cloud-current", kind: "preflight-cloud", payloadRef: "current", status: "blocked", attempts: 0, nextAt: 0,
    });

    const user = userEvent.setup();
    const { services } = workspace(false, []);
    services.cloudSync = sync;
    await user.click(screen.getByRole("link", { name: "Ledger" }));
    const notice = await screen.findByText(message);
    const row = within(notice.closest("tr")!);
    expect(row.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.click(row.getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByText("No cloud sync jobs yet.")).toBeVisible();
    expect(await db.jobs.get("preflight-cloud-legacy")).toBeUndefined();
    await sync.dismiss("preflight-cloud-current");
    expect(await db.jobs.get("preflight-cloud-current")).toBeDefined();
    expect(await db.preflightRuns.get("current")).toBeDefined();
    expect(save).not.toHaveBeenCalled();
  } finally {
    cleanup();
    legacy.close();
    await db.delete();
  }
});

it("opens Reliability, labels with 1 and O when Nano is ready, then reveals adjudication and codebook flags after submission", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const user = userEvent.setup();
  try {
    const prompt = await realProject(db, ["My first independent answer.", "My second independent answer."]);
    await setCodebook(db, prompt);
    const local = dexieRepositories(db);
    await db.labels.bulkAdd([
      prediction(prompt, "survey:1", { code: "DD", evidence: "first independent" }),
      prediction(prompt, "survey:2", { code: "CC", confidence: "medium", evidence: "second independent", routing: "review" }),
    ]);
    const { service, store } = reliabilityFixture(db);
    workspace(false, [], "/data", {
      reliability: service, projects: listProjects(local.projects, local.rows),
      nano: fakeDevice({ kind: "ready", warm: false }),
      codebook: editCodebook({ ...local, codebookJson, hash: { sha256: async () => "test" } }),
    });
    await user.click(screen.getByRole("link", { name: "Reliability" }));
    await user.click(await screen.findByRole("button", { name: "Draw gold sample" }));
    expect(await screen.findByRole("heading", { name: "Blind gold labeling" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Disagreements" })).not.toBeInTheDocument();
    expect(document.querySelector("mark")).toBeNull();
    await user.keyboard("1");
    expect(await screen.findByText(/1 \/ 2 labeled/)).toBeVisible();
    await user.keyboard("o");
    const submit = await screen.findByRole("button", { name: "Submit independent round" });
    expect(screen.queryByRole("heading", { name: "Reliability certificate" })).not.toBeInTheDocument();
    await user.click(submit);
    expect(await screen.findByRole("heading", { name: "Reliability certificate" })).toBeVisible();
    expect(screen.getByText("50% coverage")).toBeVisible();
    expect(document.querySelector("mark")).toHaveTextContent("first independent");
    screen.getByRole("region", { name: "Disagreement queue" }).focus();
    await user.keyboard("4");
    expect(await screen.findByText(/1 \/ 2 resolved/)).toBeVisible();
    const flagged = (await store.read("survey")).labels.find(label => label.resolution === "codebook_issue")!;
    await user.click(screen.getByRole("link", { name: "Codebook" }));
    expect(await screen.findByText(`Clarify ${[flagged.code, "DD"].sort().join(" vs ")} (1 flag)`)).toBeVisible();
  } finally {
    cleanup();
    await db.delete();
  }
});

it("previews the exact audit text and requires fresh checkbox consent after changing the selected rows", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const user = userEvent.setup();
  const run = vi.fn<AppServices["requestAudit"]>().mockResolvedValue(undefined);
  const answers = Array.from({ length: 35 }, (_, i) => `Response "${i + 1}" with original spacing.\nA second line.`);
  try {
    const prompt = await realProject(db, answers);
    await db.rows.update("survey:2", { sourceId: "researcher-local-id" });
    await setCodebook(db, prompt);
    const { service, store } = reliabilityFixture(db);
    const local = dexieRepositories(db);
    await db.labels.bulkAdd((await local.rows.list("survey")).map(row => prediction(prompt, row.id)));
    await service.drawGoldSample("survey");
    const sample = (await store.read("survey")).sample!;
    for (const rowId of sample.rowIds) await service.recordGoldLabel("survey", rowId, "AA");
    await service.completeIndependentRound("survey");
    workspace(false, [entry({ instance: "auditor", mode: "only_in_cloud", dataClass: "REAL_CONSENTED", inferenceSource: "in_cloud", items: 3 })], "/reliability", {
      reliability: service, projects: listProjects(local.projects, local.rows), requestAudit: run,
    });
    await waitFor(() => expect(screen.getByRole("banner")).toHaveTextContent("Real rows that left this device: 0"));
    expect(screen.getByText("Consented audit rows: 3")).toBeVisible();
    expect(await screen.findByText(/30 \/ 50 selected/)).toBeVisible();
    expect(screen.queryByText("researcher-local-id")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Preview selected responses" }));
    expect(screen.getByRole("heading", { name: /exact-text preview.*30 responses/i })).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm and run audit" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I consent/ }));
    await user.click(screen.getByRole("button", { name: "Edit sample" }));
    await user.click(screen.getByRole("button", { name: "Clear sample" }));
    await user.click(screen.getByRole("checkbox", { name: "Response 2" }));
    await user.click(screen.getByRole("button", { name: "Preview selected responses" }));
    const preview = screen.getByRole("list", { name: "Exact response text for the cloud audit" });
    expect(within(preview).getAllByRole("listitem")).toHaveLength(1);
    expect(within(preview).getByText(/second line/).textContent).toBe(answers[1]);
    expect(screen.getByRole("button", { name: "Confirm and run audit" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I consent/ }));
    await user.click(screen.getByRole("button", { name: "Confirm and run audit" }));
    expect(run).toHaveBeenCalledExactlyOnceWith("survey", { consent: true, preview: [{ id: "survey:2", text: answers[1] }] });
  } finally {
    cleanup();
    await db.delete();
  }
});

it.each([
  { source: "researcher", coder: undefined, panel: "Independent gold · frozen" },
  { source: "author", coder: "author", panel: "Independent gold · frozen" },
  { source: "ai_reviewed", coder: "ai_reviewed_by_author", panel: "Reference agreement · frozen" },
])("discloses $source provenance in the gold round and certificate", async ({ source, coder, panel }) => {
  const db = new LocalDatabase(crypto.randomUUID());
  const user = userEvent.setup();
  const disclosure = /^Reference labels: AI-generated, accepted by the author/;
  const publication = "κ here measures agreement between two models. For publication, label a gold sample yourself.";
  try {
    const prompt = await demoProject(db, ["A demo response"]);
    await setCodebook(db, prompt);
    await db.rows.toCollection().modify(row => { if (row.synthetic) row.sourceId = "r001"; });
    const csv = `row_id,code,coder,round\r\nr001,AA,${coder},independent\r\n`;
    const { service } = reliabilityFixture(db, { loadGold: async () => coder ? new File([csv], "gold.csv") : null });
    const local = dexieRepositories(db);
    await db.labels.add(prediction(prompt, "demo:1"));
    workspace(false, [], "/reliability", { reliability: service, projects: listProjects(local.projects, local.rows) });

    await user.click(await screen.findByRole("button", { name: "Draw gold sample" }));
    if (source === "researcher") {
      expect(await screen.findByRole("heading", { name: "Blind gold labeling" })).toBeVisible();
      await user.keyboard("1");
    } else if (source === "author") {
      expect(await screen.findByRole("heading", { name: "Author’s gold" })).toBeVisible();
    } else {
      expect(await screen.findByText(disclosure)).toBeVisible();
      expect(screen.getByText(publication)).toBeVisible();
      expect(screen.queryByText(/^Measure agreement with independent human labels/)).not.toBeInTheDocument();
    }
    await user.click(await screen.findByRole("button", { name: "Submit independent round" }));

    expect(await screen.findByRole("heading", { name: panel })).toBeVisible();
    expect((await service.read("demo")).certificate).toMatchObject({ referenceSource: source });
    if (source === "ai_reviewed") {
      expect(screen.getByText(disclosure).textContent).toMatchInlineSnapshot(
        `"Reference labels: AI-generated, accepted by the author — not independent human gold"`,
      );
      expect(screen.getByText(publication)).toBeVisible();
      expect(screen.queryByText(/Author’s gold|^Measure agreement with independent human labels/)).not.toBeInTheDocument();
    } else {
      expect(screen.getByText(/^Measure agreement with independent human labels/)).toBeVisible();
      expect(screen.queryByText(disclosure)).not.toBeInTheDocument();
      if (source === "author") expect(screen.getByText(/Author’s gold/)).toBeVisible();
    }
  } finally {
    cleanup();
    await db.delete();
  }
});

it("shows a project-specific erasure dialog and sends only the selected deletion options on confirmation", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  const user = userEvent.setup();
  try {
    await realProject(db, ["This project response stays local."]);
    const local = dexieRepositories(db);
    const erase = vi.fn<AppServices["deleteProject"]>().mockResolvedValue({ cloudQueued: true });
    workspace(false, [], "/data", { projects: listProjects(local.projects, local.rows), deleteProject: erase });
    const trigger = await screen.findByRole("button", { name: /Delete project.*survey/i });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: /Delete project/i });
    expect(within(dialog).getByText(/rows, labels, runs, gold sample, consents/)).toBeVisible();
    expect(within(dialog).getByText(/ledger metadata/i)).toBeVisible();
    expect(within(dialog).getByRole("checkbox", { name: /clear ledger entries/i })).not.toBeChecked();
    const cloud = within(dialog).getByRole("checkbox", { name: /delete this project's cloud copies/i });
    expect(cloud).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(erase).not.toHaveBeenCalled();
    await user.click(trigger);
    const reopened = await screen.findByRole("dialog");
    await user.click(within(reopened).getByRole("checkbox", { name: /delete this project's cloud copies/i }));
    await user.click(within(reopened).getByRole("button", { name: "Delete project" }));
    expect(erase).toHaveBeenCalledExactlyOnceWith("survey", { clearLedger: false, deleteCloudCopies: true });
    expect(await screen.findByText(/Cloud deletion queued/)).toBeVisible();
  } finally {
    cleanup();
    await db.delete();
  }
});

it("shows a REAL export warning only after text is explicitly included", async () => {
  const user = userEvent.setup();
  const download = vi.fn();
  workspace(false, [], "/", { results: {
    download,
    read: async () => ({ responseTextWarning: "This file will contain survey text.", enabled: {
      "labels.csv": true, "certificate.json": false, "compile_report.json": false, "codebook.json": false, "ledger.json": true,
    } }),
  } });
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Export" }));
  const labels = await screen.findByRole("button", { name: "labels.csv" });
  expect(screen.queryByText("This file will contain survey text.")).toBeNull();
  await user.click(labels);
  expect(download).toHaveBeenLastCalledWith(expect.any(String), "labels.csv", { includeText: false });
  await user.click(screen.getByRole("checkbox", { name: "Include response text" }));
  expect(screen.getByRole("alert")).toHaveTextContent("This file will contain survey text.");
  await user.click(labels);
  expect(download).toHaveBeenLastCalledWith(expect.any(String), "labels.csv", { includeText: true });
});

it("shows recorded calibration in Coding alongside the current cloud source", async () => {
  const db = new LocalDatabase(crypto.randomUUID());
  try {
    const version = await demoProject(db, ["A fictional response."]);
    const prompt = { ...version, calibrationSource: "recorded" as const };
    const data = dexieRepositories(db);
    const rows = await data.rows.list("demo");
    workspace(false, [], "/coding", {
      projects: listProjects(data.projects, data.rows),
      coding: {
        live: () => null, subscribeLive: () => () => {},
        subscribe: (_projectId, update) => {
          update({ active: prompt, prompt, rows, labels: [], results: [], queue: [],
            reviewedCount: 0, coverage: 0, coded: 0, rate: 0, codes: [] });
          return () => {};
        },
        read: async () => { throw new Error("Not used."); },
        start: async () => {}, resume: async () => {}, pause: () => {}, cancel: async () => {}, review: async () => {},
      },
    });
    expect(await screen.findByText("Prompt v0 · Recorded calibration")).toBeVisible();
    expect(screen.getByText("In-cloud")).toBeVisible();
  } finally { await db.delete(); }
});

it.each([
  ["on_device", "AI draft · numbers checked", "Wording was rewritten by Gemini Nano."],
  ["in_cloud", "AI draft (cloud) · numbers checked", "Wording was rewritten by a cloud model."],
] as const)("keeps exact Methods primary and shows a separate accessible %s draft diff", async (source, badge, attribution) => {
  const user = userEvent.setup();
  const descriptive = "The dataset contained N = 1 response.";
  const lockedDisclosures = "The data are synthetic.";
  const initialTemplate = { text: `${descriptive} ${lockedDisclosures}`, descriptive, lockedDisclosures, protectedTerms: [] };
  // The project's results can change between opening Export and requesting a draft.
  const original = "Of the 24 coded responses, 24 were routed to the researcher.";
  const revised = original.replace("routed", "reviewed");
  const template = { ...initialTemplate, descriptive: original, text: `${original} ${lockedDisclosures}` };
  const draft = { changes: diffWords(original, revised), source, text: `${revised} ${lockedDisclosures}` };
  workspace(false, [], "/", { methods: {
    read: async () => initialTemplate,
    enabled: () => true,
    polish: async () => ({ template, draft }),
  } });
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Export" }));
  const primary = await screen.findByRole("region", { name: "Methods paragraph" });
  expect(within(primary).getByText(initialTemplate.text).textContent).toBe(initialTemplate.text);
  await user.click(within(primary).getByRole("button", { name: "Copy Methods" }));
  expect(await navigator.clipboard.readText()).toBe(initialTemplate.text);

  await user.click(within(primary).getByRole("button", { name: "Generate draft" }));
  const panel = await screen.findByRole("region", { name: source === "on_device" ? "On-device draft" : "AI draft" });
  expect(within(primary).getByText(template.text).textContent).toBe(template.text);
  expect(within(primary).queryByText(/were reviewed/)).toBeNull();
  expect(within(panel).getByText(badge)).toBeVisible();
  expect(within(panel).getByText(attribution + " Only numbers, symbols and names were checked. The meaning may have changed. Compare it with the exact paragraph above before using it.")).toBeVisible();
  expect(panel.querySelector("del")).toHaveTextContent(/Deleted routed/);
  expect(panel.querySelector("ins")).toHaveTextContent(/Inserted reviewed/);
  expect(within(panel).getByText(lockedDisclosures).textContent).toBe(lockedDisclosures);
  await user.click(within(primary).getByRole("button", { name: "Copy Methods" }));
  expect(await navigator.clipboard.readText()).toBe(template.text);
  await user.click(within(panel).getByRole("button", { name: "Copy draft" }));
  expect(await navigator.clipboard.readText()).toBe(draft.text);
});

it("shows the blocked-draft message without replacing or copying over the exact paragraph", async () => {
  const user = userEvent.setup();
  const descriptive = "The dataset contained N = 1 response.";
  const lockedDisclosures = "The data are synthetic.";
  const template = { text: `${descriptive} ${lockedDisclosures}`, descriptive, lockedDisclosures, protectedTerms: [] };
  workspace(false, [], "/", { methods: {
    read: async () => template,
    enabled: () => true,
    polish: async () => ({ template, warning: "The draft changed protected content; no draft is shown." }),
  } });
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  await user.click(screen.getByRole("link", { name: "Export" }));
  await user.click(await screen.findByRole("button", { name: "Generate draft" }));
  const panel = await screen.findByRole("region", { name: "AI draft" });
  expect(within(panel).getByText("The draft changed protected content; no draft is shown.")).toBeVisible();
  expect(within(panel).queryByRole("button", { name: "Copy draft" })).toBeNull();
  expect(screen.getByText(template.text)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copy Methods" }));
  expect(await navigator.clipboard.readText()).toBe(template.text);
});

it("shows the model and count in generation and only renders a finite rate while coding on Nano", async () => {
  const user = userEvent.setup();
  const { services } = workspace(false, []);
  await user.upload(screen.getByLabelText("CSV file"), new File(["id,answer\n1,hello"], "survey.csv", { type: "text/csv" }));
  await user.selectOptions(await screen.findByLabelText("Response column"), "answer");
  await user.click(screen.getByRole("button", { name: "Import responses" }));
  await screen.findByText(/1 imported/);
  const saved = await services.codebook.importJson("project-1", JSON.stringify(demoCodebook), null);
  if (!saved.ok) throw new Error("Fixture codebook save failed.");
  const start = vi.spyOn(services.preflight, "start").mockReturnValue({
    result: new Promise(() => {}), cancel: () => {}, suspend: () => {}, pause: () => {}, resume: () => {},
  });
  await user.click(screen.getByRole("link", { name: "Pre-flight" }));
  await user.click(await screen.findByRole("button", { name: "Run pre-flight" }));
  const publish = start.mock.calls[0][1]?.onProgress;
  expect(publish).toBeDefined();
  const counts = { rowsDone: 94, rowsTotal: 100, iteration: 0 };
  act(() => publish?.({ ...counts, stage: "generate", model: "fixture-teacher", source: "in_cloud", rowsPerSecond: 13_428.57 }));
  expect(screen.getByText("94 / 100 answers", { exact: true })).toBeVisible();
  expect(screen.getByText("fixture-teacher", { exact: true })).toBeVisible();
  expect(screen.queryByText(/rows\/s/)).toBeNull();

  act(() => publish?.({ ...counts, stage: "code", source: "in_cloud", rowsPerSecond: 1.25 }));
  expect(screen.queryByText(/rows\/s/)).toBeNull();
  for (const rowsPerSecond of [undefined, Infinity, NaN, 0, 1.25]) {
    act(() => publish?.({ ...counts, stage: "recheck", source: "on_device", rowsPerSecond }));
    if (rowsPerSecond === 1.25) expect(screen.getByText("94 / 100 answers · 1.25 rows/s")).toBeVisible();
    else expect(screen.queryByText(/rows\/s/)).toBeNull();
  }
});
