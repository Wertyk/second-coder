import type { DemoDatasetSource } from "../../application/ports/demoDataset";
import { codebookJson } from "./codebookJson";

export const demoFiles: DemoDatasetSource = {
  async load(name) {
    const base = `${import.meta.env.BASE_URL}demo/${encodeURIComponent(name)}`;
    const [csv, codes] = await Promise.all([fetch(`${base}/responses.csv`), fetch(`${base}/codebook.json`)]);
    // An SPA host may respond with index.html for a path with no static asset.
    if ([csv, codes].some(response => response.status === 404 || response.headers.get("content-type")?.includes("text/html"))) return null;
    if (!csv.ok || !codes.ok) throw new Error("The demo files could not be read.");
    const decoded = codebookJson.decode(await codes.json());
    if (!decoded.ok) throw new Error("The demo codebook has an invalid format.");
    return { responses: new File([await csv.blob()], "responses.csv"), codebook: decoded.value };
  },
};

export async function loadDemoGold() {
  const responses = await fetch(`${import.meta.env.BASE_URL}demo/remote-work-wellbeing/gold.csv`);
  if (!responses.ok || responses.headers.get("content-type")?.includes("text/html")) return null;
  return new File([await responses.blob()], "gold.csv");
}
