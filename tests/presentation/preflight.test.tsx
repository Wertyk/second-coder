// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { PreflightResults } from "../../src/presentation/components/PreflightResults";
import { RecordedPreflightResults } from "../../src/presentation/components/RecordedPreflightResults";

import { defaults } from "../../src/application/ports/config";
import { preflightFixture } from "../fakes/preflight";

afterEach(cleanup);

it("renders a cloud stand-in report, code changes, and the chosen routing threshold", async () => {
  const fixture = await preflightFixture(["baseline", "improved", "worse"]);
  const report = await fixture.start({ activate: false }).result;
  const activate = vi.fn();
  render(<PreflightResults target={defaults.compile_target_val_acc} report={report} activeId={null} activating={false} activate={activate} />);
  expect(screen.getByText("Cloud stand-in")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Auto-accept threshold" })).toBeVisible();
  expect(screen.getByText("High confidence only")).toBeVisible();
  expect(screen.getByText(/87.5% coverage/)).toBeVisible();
  const calibration = within(screen.getByRole("table", { name: "Validation confidence calibration" }));
  expect(calibration.getByRole("row", { name: /^medium/ })).toHaveTextContent("To human");
  expect(calibration.getByRole("row", { name: /^high/ })).toHaveTextContent("Auto-accept");
  expect(within(screen.getByRole("table", { name: "Per-code validation results" })).getByText("AA")).toBeVisible();
  const user = userEvent.setup();
  await user.click(screen.getByText("Show changes to AA"));
  expect(screen.getByText("Rewritten definition 1")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Use this prompt version" }));
  expect(activate).toHaveBeenCalledOnce();
});

it("renders a passed run as success and labels the on-device source", async () => {
  const fixture = await preflightFixture(["perfect"], { onDevice: true });
  const report = await fixture.run();
  render(<PreflightResults target={defaults.compile_target_val_acc} report={report} activeId={report.iterations[0].prompt.id} activating={false} activate={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Passed pre-flight" })).toBeVisible();
  expect(screen.getByText("On-device · Nano")).toBeVisible();
  expect(screen.getByText("High confidence only")).toBeVisible();
  expect(screen.getByRole("button", { name: "Prompt version active" })).toBeDisabled();
  expect(screen.queryByText("Cloud stand-in")).toBeNull();
  expect(screen.queryByRole("list", { name: "Validation watchlist" })).toBeNull();
});

it("names held-out misses in the headline, summary, and per-code table for a training pass", async () => {
  const fixture = await preflightFixture(["val-only-weak"], { onDevice: true });
  const report = await fixture.run();
  render(<PreflightResults target={defaults.compile_target_val_acc} report={report} activeId={null} activating={false} activate={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "No weak codes in training · 1 code below target on the held-out check" })).toBeVisible();
  const flag = `Below target on the held-out check (n = ${report.iterations[0].val.perCode.AA.support})`;
  const summary = screen.getByRole("list", { name: "Validation watchlist" });
  expect(summary).toHaveTextContent("AA");
  expect(summary).toHaveTextContent(flag);
  expect(summary).toHaveTextContent("Rewrites use training results");
  const table = within(screen.getByRole("table", { name: "Per-code validation results" }));
  expect(table.getByRole("row", { name: /^AA / })).toHaveTextContent(flag);
  expect(table.getByRole("row", { name: /^BB / })).not.toHaveTextContent("Below target");
});

it("labels replay with Chrome, model and date and shows the read-only curve", async () => {
  const fixture = await preflightFixture(["baseline", "improved"], { onDevice: true });
  const report = await fixture.run();
  render(<RecordedPreflightResults target={defaults.compile_target_val_acc} report={{ ...report, createdAt: Date.UTC(2026, 10, 20), portablePrompt: true,
    environment: { recordedAt: "2026-11-20T00:00:00Z" },
    recording: { chromeVersion: "157.0.0.0", onDeviceModel: "Gemini Nano", machine: "Fixture", notes: "" },
  }} />);
  expect(screen.getByText("Recorded on Chrome 157.0.0.0 · Gemini Nano · 2026-11-20")).toBeVisible();
  expect(screen.getByRole("table", { name: "Recorded validation curve" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Use this prompt version" })).toBeNull();
});
