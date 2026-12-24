import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { UsageReport, UsageScope } from "@getpaseo/plugin/server/usage";
import { discoverTriton, fetchTritonUsage } from "../server/tritonai.ts";

const KEY = "test-key";
const NOW = Date.parse("2026-12-24T12:00:00.000Z");

const INFO = {
  spend: 25,
  max_budget: 100,
  budget_duration: "30d",
  budget_reset_at: "2027-01-01T00:00:00+00:00",
  rpm_limit: 100,
  max_parallel_requests: 7,
};

beforeEach(() => {
  process.env.TRITONAI_API_KEY = KEY;
  mock.timers.enable({ apis: ["Date"], now: NOW });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  delete process.env.TRITONAI_API_KEY;
});

function respond(body: string, init?: ResponseInit) {
  return mock.method(globalThis, "fetch", async () => new Response(body, init));
}

function fetchBody(body: string, init?: ResponseInit): Promise<UsageReport> {
  respond(body, init);
  return fetchTritonUsage();
}

async function fetchInfo(fields: Record<string, unknown> = {}) {
  const report = await fetchBody(JSON.stringify({ key: "hash", info: { ...INFO, ...fields } }));
  assert.equal(report.status, "available");
  const details = Object.fromEntries((report.details ?? []).map(({ id, value }) => [id, value]));
  return { window: report.windows[0], details };
}

test("a key/info response becomes a budget window and detail lines", async () => {
  const request = respond(JSON.stringify({ key: "hash", info: INFO }));
  assert.deepEqual(await fetchTritonUsage(), {
    status: "available",
    planLabel: "UCSD TritonAI",
    windows: [
      {
        id: "budget:2592000s",
        label: "30-day budget",
        shortLabel: "Budget 30d",
        usedPct: 25,
        remainingPct: 75,
        resetsAt: "2027-01-01T00:00:00.000Z",
        durationSeconds: 2_592_000,
        summary: true,
        tone: "ok",
      },
    ],
    details: [
      { id: "spend", label: "Spend", value: "$25.00 / $100.00" },
      { id: "rpm", label: "Requests per minute", value: "100" },
      { id: "parallel", label: "Parallel requests", value: "7" },
    ],
  });
  const [url, init] = request.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(url, "https://tritonai-api.ucsd.edu/key/info");
  assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${KEY}`);
});

test("key info without the info wrapper is accepted", async () => {
  const report = await fetchBody(JSON.stringify(INFO));
  assert.equal(report.status, "available");
});

const periods: [string | null, { id: string; label: string; shortLabel: string; durationSeconds?: number }][] = [
  ["7d", { id: "budget:weekly", label: "Weekly budget", shortLabel: "Budget wk", durationSeconds: 604_800 }],
  ["1w", { id: "budget:weekly", label: "Weekly budget", shortLabel: "Budget wk", durationSeconds: 604_800 }],
  ["weekly", { id: "budget:weekly", label: "Weekly budget", shortLabel: "Budget wk", durationSeconds: 604_800 }],
  ["2w", { id: "budget:1209600s", label: "14-day budget", shortLabel: "Budget 14d", durationSeconds: 1_209_600 }],
  ["daily", { id: "budget:86400s", label: "1-day budget", shortLabel: "Budget 1d", durationSeconds: 86_400 }],
  ["12h", { id: "budget:43200s", label: "12-hour budget", shortLabel: "Budget 12h", durationSeconds: 43_200 }],
  ["monthly", { id: "budget:2592000s", label: "30-day budget", shortLabel: "Budget 30d", durationSeconds: 2_592_000 }],
  ["1mo", { id: "budget:1mo", label: "Monthly budget", shortLabel: "Budget 1mo" }],
  ["3mo", { id: "budget:3mo", label: "3-month budget", shortLabel: "Budget 3mo" }],
  [null, { id: "budget", label: "Budget", shortLabel: "Budget" }],
  ["0d", { id: "budget", label: "Budget", shortLabel: "Budget" }],
  ["fortnight", { id: "budget", label: "Budget", shortLabel: "Budget" }],
];
for (const [duration, expected] of periods) {
  test(`budget period ${duration} is named "${expected.label}"`, async () => {
    const { window } = await fetchInfo({ budget_duration: duration });
    const { id, label, shortLabel, durationSeconds } = window;
    assert.deepEqual({ id, label, shortLabel, durationSeconds }, { durationSeconds: undefined, ...expected });
    assert.equal(window.usedPct, 25);
    assert.equal(window.resetsAt, "2027-01-01T00:00:00.000Z");
  });
}

test("a key without a budget shows the spend and no percentage", async () => {
  const { window, details } = await fetchInfo({ max_budget: null, budget_duration: null, budget_reset_at: null });
  assert.equal(window.usedPct, null);
  assert.equal(window.resetsAt, null);
  assert.equal(details.spend, "$25.00 / no limit");
});

test("a zero budget shows the spend and no percentage", async () => {
  const { window, details } = await fetchInfo({ max_budget: 0 });
  assert.equal(window.usedPct, null);
  assert.equal(details.spend, "$25.00 / $0.00");
});

test("an overspent budget is marked as danger", async () => {
  const { window } = await fetchInfo({ spend: 140 });
  assert.equal(window.usedPct, 140);
  assert.equal(window.remainingPct, 0);
  assert.equal(window.tone, "danger");
});

test("a null limit is unlimited and a missing limit is unknown", async () => {
  const { details } = await fetchInfo({ rpm_limit: null, max_parallel_requests: undefined });
  assert.equal(details.rpm, "unlimited");
  assert.equal(details.parallel, "unknown");
});

test("an unreadable reset time is dropped and the budget stays", async () => {
  const { window } = await fetchInfo({ budget_reset_at: "soon" });
  assert.equal(window.resetsAt, null);
  assert.equal(window.usedPct, 25);
});

test("a reset time without an offset is read as UTC", async () => {
  const { window } = await fetchInfo({ budget_reset_at: "2027-01-01T00:00:00" });
  assert.equal(window.resetsAt, "2027-01-01T00:00:00.000Z");
});

const malformed: [string, string][] = [
  ["HTML", "<html>Sign in</html>"],
  ["an empty body", ""],
  ["null", "null"],
  ["an empty object", "{}"],
  ["a missing spend", JSON.stringify({ info: { ...INFO, spend: undefined } })],
  ["a spend of the wrong type", JSON.stringify({ info: { ...INFO, spend: "25" } })],
];
for (const [name, body] of malformed) {
  test(`a 200 response with ${name} gives a readable error`, async () => {
    assert.deepEqual(await fetchBody(body), {
      status: "error",
      error: "TritonAI key/info returned an unexpected response",
    });
  });
}

for (const status of [401, 403]) {
  test(`${status} reports a rejected key`, async () => {
    assert.deepEqual(await fetchBody("{}", { status }), {
      status: "unavailable",
      problem: { kind: "rejected", status },
    });
  });
}

const retries: [string, string | undefined][] = [
  ["60", "2026-12-24T12:01:00.000Z"],
  ["Thu, 24 Dec 2026 12:05:00 GMT", "2026-12-24T12:05:00.000Z"],
  ["Thu, 24 Dec 2026 11:55:00 GMT", undefined],
  ["0", undefined],
  ["-5", undefined],
  ["99999999999999999999", undefined],
  ["later", undefined],
];
for (const [header, retryAt] of retries) {
  test(`429 with Retry-After "${header}" ${retryAt ? `waits until ${retryAt}` : "sets no retry time"}`, async () => {
    assert.deepEqual(await fetchBody("{}", { status: 429, headers: { "retry-after": header } }), {
      status: "error",
      error: "TritonAI key/info returned 429",
      ...(retryAt ? { retryAt } : {}),
    });
  });
}

test("a server error without Retry-After reports its status", async () => {
  assert.deepEqual(await fetchBody("Service Unavailable", { status: 503 }), {
    status: "error",
    error: "TritonAI key/info returned 503",
  });
});

test("fetching without a key fails before any request", async () => {
  const request = respond("{}");
  delete process.env.TRITONAI_API_KEY;
  await assert.rejects(fetchTritonUsage(), /TRITONAI_API_KEY is no longer set/);
  assert.equal(request.mock.callCount(), 0);
});

const session: UsageScope = {
  kind: "session",
  provider: "pi",
  model: "tritonai/api-default",
  env: { TRITONAI_API_KEY: KEY },
};

test("the global scope and a matching pi session find the same account", async () => {
  const accounts = await discoverTriton({ kind: "global" });
  assert.equal(accounts.length, 1);
  assert.ok(!JSON.stringify(accounts).includes(KEY));
  assert.deepEqual(await discoverTriton(session), accounts);
});

const otherSessions: [string, UsageScope][] = [
  ["another key", { ...session, env: { TRITONAI_API_KEY: "other-key" } }],
  ["no key", { ...session, env: {} }],
  ["a model from another provider", { ...session, model: "openai/gpt" }],
  ["no model", { ...session, model: undefined }],
  ["another harness", { ...session, provider: "claude" }],
];
for (const [name, scope] of otherSessions) {
  test(`a session with ${name} has no TritonAI account`, async () => {
    assert.deepEqual(await discoverTriton(scope), []);
  });
}

test("no account is listed when the key is not set", async () => {
  delete process.env.TRITONAI_API_KEY;
  assert.deepEqual(await discoverTriton({ kind: "global" }), []);
});
