import { expect, type Page, type Route } from "@playwright/test";

const inferenceOrigins = new Set(["https://firebasevertexai.googleapis.com", "https://generativelanguage.googleapis.com"]);
export const isInferenceOrigin = (url: URL) => inferenceOrigins.has(url.origin);
export const realMarker = "FICTIONAL_REAL_E2E";
export const previewOrigin = "http://127.0.0.1:4179";
const json = (route: Route, value: unknown, status = 200, headers?: Record<string, string>) => route.fulfill({
  status, json: value, headers: { "access-control-allow-origin": "*", ...headers },
});
const fixtureUid = "fixture-user";
const judgeUid = "fixture-judge";
type Options = {
  holdSync?: boolean;
  denySync?: boolean;
  cloudStatus?: { primary: number; fallback: number };
  quotaModels?: readonly string[];
  realtimeConfig?: Record<string, string>;
  remoteConfigFailure?: boolean;
  appCheckFailure?: boolean;
  standardRefreshFailure?: boolean;
  limitedUseFailure?: boolean;
  requireJudgeSignIn?: boolean;
  judgeCredentials?: { email: string; password: string };
};

function fixtureJwt(uid = fixtureUid) {
  const now = Math.floor(Date.now() / 1000);
  return ["e30", Buffer.from(JSON.stringify({ sub: uid, iat: now, exp: now + 7200 })).toString("base64url"), "fixture"].join(".");
}

function getDemoCode(index: number) {
  return ["WORKLOAD", "FLEXIBILITY", "OTHER"][index % 3];
}

export function assertNetworkIsolated(unexpected: readonly string[]) {
  expect(unexpected, "Unmatched network requests").toEqual([]);
}

export async function mockFirebase(page: Page, options: Options, origin = previewOrigin) {
  const unexpected: string[] = [];
  const reject = (route: Route) => {
    unexpected.push(route.request().url());
    return route.abort();
  };
  const documents = new Map<string, Record<string, unknown>>();
  const state = { inferenceRequests: 0, syncAttempts: 0, commits: 0, teacherCalls: 0, demoCalls: 0, auditCalls: 0, limitedExchanges: 0, rejectedStandardRefreshes: 0, realtimeRequests: 0 };
  const quotaRequests: string[] = [];
  let serial = 0;

  async function ai(route: Route, url: URL) {
    state.inferenceRequests++;
    const body = route.request().postDataJSON();
    const prompt: string = body.contents[0].parts[0].text;
    const system: string = body.systemInstruction?.parts?.[0]?.text ?? "";
    // Fail any REAL payload before acknowledging the fixture, even outside the coding listener window.
    expect(JSON.stringify(body)).not.toContain(realMarker);
    expect(route.request().headers()["x-firebase-appcheck"]).toBe("fixture-attestation");
    const model = /\/models\/([^:]+)/.exec(url.pathname)?.[1];
    if (model && options.quotaModels?.includes(model)) {
      quotaRequests.push(model);
      return json(route, { error: {
        code: 429, message: "raw-fixture-sdk-error", status: "RESOURCE_EXHAUSTED",
        details: [
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "57638s" },
          { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{
            quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
            quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaDimensions: { model },
          }] },
        ],
      } }, 429);
    }
    if (options.cloudStatus) {
      const status = url.pathname.includes("/gemini-3.5-flash-lite:") ? options.cloudStatus.primary : options.cloudStatus.fallback;
      return json(route, { error: {
        code: status, message: "raw-fixture-sdk-error", status: status === 429 ? "RESOURCE_EXHAUSTED" : status === 403 ? "PERMISSION_DENIED" : "UNAVAILABLE",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "0.025s" }],
      } }, status);
    }

    let result: unknown;
    if (prompt.includes("SPECS (JSONL):")) {
      state.teacherCalls++;
      const specs = prompt.split("SPECS (JSONL):\n")[1].split("\n").map(line => JSON.parse(line) as {
        id: string; code: string; words: [number, number];
      });
      result = { items: specs.map(({ id, code, words: [min] }) => {
        const row = ++serial;
        const words = Array.from({ length: Math.max(1, min - 2) }, (_, i) => `fixture${row}term${i}`);
        return { specId: id, text: `SPEC ${code} ${words.join(" ")}` };
      }) };
    } else if (prompt.startsWith("Answers:")) {
      state.demoCalls++;
      result = Object.fromEntries([...prompt.matchAll(/^(a\d+): (.*)$/gm)].map(([, id, text], i) => [
        id, { code: /^SPEC ([A-Z_]+)/.exec(text)?.[1] ?? getDemoCode(i), confidence: "high", evidence: text.split(" ").slice(0, 4).join(" ") },
      ]));
    } else if (prompt.startsWith("[{")) {
      state.auditCalls++;
      result = { items: (JSON.parse(prompt) as { id: string }[]).map(({ id }, i) => ({ id, code: getDemoCode(i + 1), confidence: "high" })) };
    } else if (system.startsWith("Rewrite the Methods paragraph")) {
      result = { paragraph: prompt.replace("The dataset contained", "The dataset included") };
    } else {
      unexpected.push("Unknown AI fixture prompt shape");
      return route.abort();
    }

    const content = { candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(result) }] }, finishReason: "STOP" }] };
    return url.pathname.endsWith(":streamGenerateContent")
      ? route.fulfill({ status: 200, contentType: "text/event-stream", headers: { "access-control-allow-origin": "*" },
        body: `data: ${JSON.stringify(content)}\n\n` })
      : json(route, content);
  }

  const context = page.context();
  await context.routeWebSocket("**/*", socket => {
    unexpected.push(socket.url());
    // A routed socket cannot reach the network unless explicitly connected to its server.
    void socket.close({ code: 1008, reason: "Unexpected test WebSocket" });
  });
  // Context protection covers new pages and page routes are the explicit fixture allowlist.
  await context.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : reject(route));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    const { origin: requestedOrigin, pathname } = url;
    if (requestedOrigin === origin) {
      if (pathname.endsWith("/intended.csv")) {
        unexpected.push("The app requested intended.csv");
        return route.abort();
      }
      if (pathname !== "/__e2e/firestore") return route.fallback();
      const { operation, data } = route.request().postDataJSON();
      state.syncAttempts++;
      if (options.holdSync) return json(route, { code: "offline" }, 503);
      if (options.denySync) return json(route, { code: "permission-denied" }, 403);
      if (operation === "exists") return json(route, documents.has(data));
      if (operation === "list") return json(route, [...documents.keys()].filter(path => path.startsWith(data + "/")));
      if (operation === "commit") {
        expect(JSON.stringify(data)).not.toContain(realMarker);
        for (const { path, fields } of data) {
          if (fields) documents.set(path, fields);
          else documents.delete(path);
        }
        state.commits++;
        return json(route, true);
      }
    }
    // The production Hosting spec uses the real Firestore SDK and can hold its independent sync queue.
    if (options.holdSync && requestedOrigin === "https://firestore.googleapis.com" &&
        pathname === "/google.firestore.v1.Firestore/Listen/channel") {
      return json(route, { error: { status: "UNAVAILABLE" } }, 503);
    }
    if (requestedOrigin === "https://www.google.com" && pathname === "/recaptcha/enterprise.js") return route.fulfill({
      status: 200, contentType: "application/javascript", body: `
        window.grecaptcha = { enterprise: {
          ready: callback => callback(),
          render: (_container, options) => { window.fixtureCaptcha = options; return 1; },
          execute: async () => { window.fixtureCaptcha.callback(); return "fixture-recaptcha"; }
        } };
      `,
    });
    if (requestedOrigin === "https://content-firebaseappcheck.googleapis.com" && pathname.endsWith(":exchangeRecaptchaEnterpriseToken")) {
      const limited = route.request().postDataJSON().limited_use === true;
      if (limited) state.limitedExchanges++;
      const rejectStandard = !limited && options.standardRefreshFailure;
      if (rejectStandard) state.rejectedStandardRefreshes++;
      return (options.appCheckFailure || rejectStandard || limited && options.limitedUseFailure) ? json(route, { error: { code: 403 } }, 403)
        : json(route, { token: "fixture-attestation", ttl: "3600s" });
    }
    if (requestedOrigin === "https://identitytoolkit.googleapis.com" && /\/accounts:(signUp|lookup|signInWithPassword)$/.test(pathname)) {
      const request = route.request().postDataJSON();
      if (pathname.endsWith(":signInWithPassword")) {
        const expected = options.judgeCredentials;
        if (!expected || request.email !== expected.email || request.password !== expected.password) {
          return json(route, { error: { code: 400, message: "INVALID_LOGIN_CREDENTIALS" } }, 400);
        }
        return json(route, { email: expected.email, idToken: fixtureJwt(judgeUid), refreshToken: "fixture-judge-session",
          expiresIn: "7200", localId: judgeUid });
      }
      if (pathname.endsWith(":lookup")) {
        const claims = JSON.parse(Buffer.from(String(request.idToken).split(".")[1], "base64url").toString());
        if (claims.sub === judgeUid && options.judgeCredentials) {
          const { email } = options.judgeCredentials;
          return json(route, { users: [{ localId: judgeUid, email, createdAt: "1730000000000",
            providerUserInfo: [{ providerId: "password", email, rawId: email }] }] });
        }
        return json(route, { users: [{ localId: fixtureUid, createdAt: "1730000000000" }] });
      }
      return json(route, { idToken: fixtureJwt(), refreshToken: "fixture-refresh", expiresIn: "7200", localId: fixtureUid });
    }
    if (requestedOrigin === "https://firebaseinstallations.googleapis.com" && pathname.endsWith("/installations")) return json(route, {
      fid: route.request().postDataJSON().fid, name: "projects/demo-second-coder/installations/fixture",
      refreshToken: "fixture-installation", authToken: { token: "fixture-installation-auth", expiresIn: "7200s" },
    });
    if (requestedOrigin === "https://firebaseinstallations.googleapis.com" && route.request().method() === "POST" &&
        /^\/v1\/projects\/demo-second-coder\/installations\/[\w-]+\/authTokens:generate$/.test(pathname)) {
      return json(route, { token: "fixture-installation-refresh", expiresIn: "7200s" });
    }
    if (requestedOrigin === "https://firebaseremoteconfigrealtime.googleapis.com" && pathname.endsWith(":streamFetchInvalidations")) {
      state.realtimeRequests++;
      if (!options.realtimeConfig) return json(route, { error: { status: "PERMISSION_DENIED" } }, 403);
      return json(route, state.realtimeRequests === 1 ? { latestTemplateVersionNumber: 2 } : { retryIntervalSeconds: 3600 });
    }
    if (requestedOrigin === "https://firebaseremoteconfig.googleapis.com" && pathname.endsWith(":fetch")) {
      if (options.remoteConfigFailure) return json(route, { error: { code: 500 } }, 500);
      const updated = state.realtimeRequests > 0 ? options.realtimeConfig : undefined;
      const templateVersion = updated ? "2" : "1";
      return json(route, { state: "UPDATE", templateVersion, entries: {
        cloud_max_rpm: "6000", teacher_timeout_ms: "3000", retry_max_attempts: options.quotaModels ? "4" : "1",
        retry_base_delay_ms: "10", ...(!options.requireJudgeSignIn && { feature_cloud_requires_sign_in: "false" }), ...updated,
      } }, 200, { etag: `fixture-remote-config-${templateVersion}`, "access-control-expose-headers": "etag" });
    }
    if (isInferenceOrigin(url) && /:(?:streamGenerateContent|generateContent)$/.test(pathname)) return ai(route, url);
    return reject(route);
  });

  return { state, unexpected, quotaRequests };
}
