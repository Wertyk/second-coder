import { AIError, AIErrorCode } from "firebase/ai";
import { expect, it } from "vitest";
import { quotaType } from "../../src/infrastructure/ai/quota";

const model = "gemini-3.5-flash-lite";
const response = (violations: unknown) => new AIError(AIErrorCode.FETCH_ERROR, "raw quota text", {
  status: 429, errorDetails: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations }],
});

it.each([
  ["generate_content_free_tier_requests", "GenerateRequestsPerDayPerProjectPerModel-FreeTier", "per day"],
  ["generate_content_free_tier_requests", "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "per minute"],
  ["generate_content_free_tier_input_token_count", "GenerateContentInputTokensPerModelPerMinute-FreeTier", "tokens per minute"],
])("classifies %s with quota id %s", (metric, quotaId, kind) => {
  expect(quotaType(response([{
    quotaMetric: `generativelanguage.googleapis.com/${metric}`, quotaId, quotaDimensions: { model, location: "global" },
  }]), model)).toBe(kind);
});

it("ignores malformed and other-model violations", () => {
  expect(quotaType(response([null, { quotaMetric: [], quotaId: {}, quotaDimensions: 12 },
    { quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaDimensions: { model: "gemini-other" } },
  ]), model)).toBe("other");
  expect(quotaType(response("invalid"), model)).toBe("other");
});
