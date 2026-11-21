type Mode = "available" | "downloadable" | "absent";
type Prompt = string | { content: { value: string }[] }[];
type Item = { code: string; confidence: "low" | "high"; evidence: string };

// Passed as the entire init script, so the fake cannot close over Node state.
export function installLanguageModel({ mode, latencyMs }: { mode: Mode; latencyMs: number }) {
  Reflect.deleteProperty(globalThis, "LanguageModel");
  if (mode === "absent" || sessionStorage.getItem("fixture-nano-absent")) return;

  const promptText = (input: Prompt) => typeof input === "string" ? input : input.flatMap(part => part.content.map(item => item.value)).join("\n");
  let availability = mode === "available" ? "available" : "downloadable";
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  Object.defineProperty(globalThis, "LanguageModel", {
    configurable: true,
    value: {
      availability: async () => availability,
      async create(options: { monitor?: (target: EventTarget) => void }) {
        if (availability === "downloadable") {
          if (!navigator.userActivation.isActive) throw new DOMException("User activation required.", "NotAllowedError");
          availability = "downloading";
          const monitor = new EventTarget();
          options.monitor?.(monitor);
          for (const loaded of [0.15, 0.6, 1]) {
            await delay(160);
            monitor.dispatchEvent(new ProgressEvent("downloadprogress", { lengthComputable: true, loaded, total: 1 }));
          }
          availability = "available";
        }
        return {
          async prompt(input: Prompt) {
            const prompt = promptText(input);
            if (prompt.includes("FICTIONAL_REAL_E2E")) await delay(latencyMs);
            const answers: Record<string, Item> = {};
            for (const [, id, text] of prompt.matchAll(/^(a\d+): (.*)$/gm)) {
              answers[id] = {
                code: /^(?:SPEC|FICTIONAL_REAL_E2E) ([A-Z_]+)/.exec(text)?.[1] ?? "OTHER",
                confidence: text.includes("needs a careful review") ? "low" : "high",
                evidence: text.split(" ").slice(2, 6).join(" "),
              };
            }
            return JSON.stringify(answers);
          },
          promptStreaming(input: Prompt) {
            const paragraph = promptText(input).replace("The dataset contained", "The dataset included");
            const json = JSON.stringify({ paragraph });
            const midpoint = Math.floor(json.length / 2);
            return new ReadableStream<string>({
              start(controller) {
                controller.enqueue(json.slice(0, midpoint));
                controller.enqueue(json.slice(midpoint));
                controller.close();
              },
            });
          },
          destroy() {},
        };
      },
    },
  });
}
