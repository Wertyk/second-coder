// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { CodingLabel } from "../../src/application/ports/codingRun";
import { INVALID_CODE } from "../../src/domain/codebook/types";
import { markDemo } from "../../src/domain/privacy/brands";
import { CodingResults, CodingReview } from "../../src/presentation/components/CodingResults";

afterEach(cleanup);

const suggestion: CodingLabel = {
  id: "label", rowId: "row-1", codebookHash: "hash", promptVersionId: "prompt", coder: "nano", code: "AA",
  routing: "review", confidence: "medium", evidence: "survey", inferenceSource: "on_device", createdAt: 0,
};
const rows = Array.from({ length: 501 }, (_, index) => ({
  id: `row-${index + 1}`, ordinal: index + 1, projectId: "example", synthetic: true as const,
  text: markDemo(`A survey answer ${index + 1}`),
}));

it("paginates 501 responses and shows confidence, highlighted evidence, source, and routing", async () => {
  const results = rows.map((row, i) => ({ row, suggestion: i === 0 ? suggestion : undefined, review: undefined }));
  render(<CodingResults results={results} />);
  const table = screen.getByRole("table", { name: "Coding results" });
  expect(within(table).getAllByRole("row")).toHaveLength(26);
  const row = within(table).getByRole("row", { name: /survey answer 1 AA medium/ });
  expect(row.querySelector("mark")).toHaveTextContent("survey");
  expect(row).toHaveTextContent("On-device · Nano");
  expect(row).toHaveTextContent("review");
  await userEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(screen.getByText("Page 2 of 21")).toBeVisible();
  expect(within(table).getByText("A survey answer 26")).toBeVisible();
  expect(within(table).queryByText("A survey answer 25")).toBeNull();
});

it("reviews one response at a time with Enter and number keys, and requires a code for invalid suggestions", async () => {
  const review = vi.fn();
  const codes = [{ id: "AA", definition: "First" }, { id: "BB", definition: "Second" }, { id: "OTHER", definition: "Other" }];
  const first = { row: rows[0], suggestion, review: undefined };
  const second = { row: rows[1], suggestion: { ...suggestion, id: "invalid", code: INVALID_CODE }, review: undefined };
  const { rerender } = render(<CodingReview queue={[first, second]} codes={codes} reviewedCount={0} busy={false} review={review} />);
  const panel = screen.getByRole("region", { name: "Review queue" });
  expect(within(panel).getByText("0 reviewed · 2 remaining")).toBeVisible();
  expect(within(panel).queryByText("Row 2")).toBeNull();
  const user = userEvent.setup();
  await user.tab();
  expect(panel).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(review).toHaveBeenLastCalledWith("label", undefined);
  rerender(<CodingReview queue={[second]} codes={codes} reviewedCount={1} busy={false} review={review} />);
  await user.keyboard("{Enter}");
  expect(review).toHaveBeenCalledOnce();
  expect(within(panel).getByText("1 reviewed · 1 remaining")).toBeVisible();
  await user.keyboard("2");
  expect(review).toHaveBeenLastCalledWith("invalid", "BB");
});
