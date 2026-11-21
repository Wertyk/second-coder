import Papa from "papaparse";

self.addEventListener("message", (event: MessageEvent<{ text: string; delimiter: string }>) => {
  const { text, delimiter } = event.data;
  self.postMessage(Papa.parse<string[]>(text, { delimiter }));
});
