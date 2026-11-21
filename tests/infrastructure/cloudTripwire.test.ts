import { expect, it, vi } from "vitest";
import { importDataset } from "../../src/application/usecases/importDataset";
import { cloudTripwire } from "../../src/infrastructure/ai/guards/cloudTripwire";
import { fakeData } from "../fakes/local";

it("indexes 5,000 rows once per project change and checks a 100 KB payload quickly", async () => {
  const data = fakeData();
  const fixture = Array.from({ length: 5_000 }, (_, i) => ({
    answer: `Row ${i} follows the shared mailbox instructions every weekday before the office opens in the morning.`,
  }));
  const importRows = (records: typeof fixture) => importDataset({ ...data, csv: {
    preview: async () => { throw new Error("Not used."); },
    parse: async () => ({ ok: true, value: { headers: ["answer"], records } }),
  } }).commit({ name: "survey.csv", size: 100, text: async () => "" }, "answer");
  await importRows(fixture);
  const list = vi.spyOn(data.rows, "list");
  const guard = cloudTripwire(data.projects, data.rows);
  const payload = "The shared mailbox instructions were changed this afternoon to reflect the new office hours. ".repeat(1150);
  const started = performance.now();
  for (let i = 0; i < 3; ++i) await guard([payload]);
  expect(performance.now() - started).toBeLessThan(2_500);
  expect(list).toHaveBeenCalledTimes(1);
  const added = "Nobody checks the red book beside the printer before opening.";
  await importRows([{ answer: added }]);
  await expect(guard([added])).rejects.toMatchObject({ code: "real-text-in-cloud-prompt" });
  expect(list.mock.calls).toEqual([["project-1"], ["project-2"]]);
  await expect(guard(["The office keeps the shared mailbox instructions in a binder."])).resolves.toBeUndefined();
});
