import { useEffect, useMemo, useRef, useState } from "react";
import { hashCanonical } from "../../domain/codebook/hash";
import { demoSpecGrid } from "../../domain/demo/specGrid";
import { inferenceAudit } from "../../main/container";
import { useServices } from "../../presentation/viewmodels/context";
import { demoCodebook } from "../demo/codebook";
import { demoArtifacts, demoSummary, generatorHashes } from "./artifacts";
import { generatorPromptTemplate, generatorSystemPrompt } from "./prompt";
import { createDemoRequest } from "./request";
import { createDemoRunner, type CompletedChunk } from "./runner";

const specs = demoSpecGrid(demoCodebook);
const cacheKey = "second-coder.demo-generation/v1";
const storage = {
  read: () => localStorage.getItem(cacheKey),
  write: (value: string) => localStorage.setItem(cacheKey, value),
  clear: () => localStorage.removeItem(cacheKey),
};

export function useDemoGenerator() {
  const { config, runtime } = useServices();
  const [chunks, setChunks] = useState<readonly CompletedChunk[]>([]);
  const [session, setSession] = useState<{
    runner: ReturnType<typeof createDemoRunner>; hashes: Awaited<ReturnType<typeof generatorHashes>>;
  }>();
  const [working, setWorking] = useState<"generate" | "save">();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const busy = useRef(false);

  useEffect(() => runtime.start(), [runtime]);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [hashes, fingerprint] = await Promise.all([
          generatorHashes(crypto.subtle),
          hashCanonical({ specs, demoCodebook, generatorSystemPrompt, generatorPromptTemplate }, crypto.subtle),
        ]);
        const runner = createDemoRunner({ specs, fingerprint, request: createDemoRequest(config, inferenceAudit), storage });
        const cached = runner.read();
        if (active) {
          setSession({ runner, hashes });
          setChunks(cached);
        }
      } catch {
        if (active) setError("The generator cache could not be initialized.");
      }
    })();
    return () => { active = false; };
  }, [config]);

  const summary = useMemo(() => demoSummary(specs, chunks), [chunks]);
  const complete = session !== undefined && chunks.length === session.runner.chunkCount;

  async function perform(operation: "generate" | "save", action: () => Promise<void>, failure: string) {
    if (busy.current) return;
    busy.current = true;
    setWorking(operation);
    setError("");
    setMessage("");
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      busy.current = false;
      setWorking(undefined);
    }
  }

  async function run() {
    if (!session || complete) return;
    await perform("generate", async () => {
      await session.runner.run(setChunks);
      setMessage("Generation finished. Review the counts before saving.");
    }, "The current chunk stopped. Check Firebase setup, quota, and the privacy ledger, then resume from the last finished chunk.");
  }

  async function save() {
    if (!session || !complete) return;
    await perform("save", async () => {
      const files = demoArtifacts(specs, chunks, session.hashes, new Date().toISOString());
      const response = await fetch("/__dev/save-demo", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ files }),
      });
      if (!response.ok) throw new Error("Save failed.");
      setMessage("Saved the five dataset files to public/demo/remote-work-wellbeing.");
    }, "Could not save the demo files. Check the Vite development server.");
  }

  function reset() {
    if (!session || busy.current) return;
    try {
      session.runner.reset();
      setChunks([]);
      setError("");
      setMessage("Generation cache reset.");
    } catch {
      setError("The generation cache could not be reset.");
    }
  }

  return { chunks, complete, error, message, ready: !!session, working, chunkCount: session?.runner.chunkCount,
    summary, run, save, reset };
}
