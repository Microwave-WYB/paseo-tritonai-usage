import {
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  windowFromReportedDuration,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

const KEY_ENV = "TRITONAI_API_KEY";
const KEY_INFO_URL = "https://tritonai-api.ucsd.edu/key/info";

export const tritonInput = z.object({ locator: z.literal(KEY_ENV) }).strict();

const keyInfo = z.object({
  spend: z.number(),
  max_budget: z.number().nullable(),
  budget_duration: z.string().nullable(),
  budget_reset_at: z.string().nullable(),
  rpm_limit: z.number().nullable(),
  max_parallel_requests: z.number().nullable(),
});

/** "30d" → seconds; LiteLLM also uses "h", "m" and "s" suffixes. */
function durationSeconds(duration: string | null): number | null {
  const match = duration?.match(/^(\d+)([dhms])$/);
  if (!match) return null;
  const unit = { d: 86_400, h: 3_600, m: 60, s: 1 }[match[2] as "d" | "h" | "m" | "s"];
  return Number(match[1]) * unit;
}

export async function fetchTritonUsage(): Promise<UsageReport> {
  const key = process.env[KEY_ENV];
  if (!key) throw new Error(`${KEY_ENV} is no longer set`);
  const response = await fetch(KEY_INFO_URL, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401 || response.status === 403) {
    return unavailable({ kind: "rejected", status: response.status });
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    return {
      status: "error",
      error: `TritonAI key/info returned ${response.status}`,
      ...(retryAfter > 0 ? { retryAt: new Date(Date.now() + retryAfter * 1000).toISOString() } : {}),
    };
  }
  const body = (await response.json()) as { info?: unknown };
  const info = keyInfo.parse(body.info ?? body);
  const usedPct = usedPctOf(info.spend, info.max_budget);
  const resetsAt = info.budget_reset_at ? new Date(info.budget_reset_at).toISOString() : null;
  return {
    status: "available",
    planLabel: "UCSD TritonAI",
    windows: [
      windowFromReportedDuration({
        durationSeconds: durationSeconds(info.budget_duration),
        scope: { id: "budget", label: "Budget" },
        unknown: { id: "budget", label: "Budget", shortLabel: "budget" },
        utilizationPct: usedPct,
        resetsAt,
        summary: true,
        tone: toneFromUsedPct(usedPct),
      }),
    ],
    balances: [
      {
        id: "spend",
        label: "Spend",
        shortLabel: "",
        used: info.spend,
        limit: info.max_budget,
        remaining: info.max_budget === null ? null : info.max_budget - info.spend,
        unit: "usd",
        resetsAt,
      },
    ],
    details: [
      { id: "rpm", label: "Requests per minute", value: String(info.rpm_limit ?? "unlimited") },
      { id: "parallel", label: "Parallel requests", value: String(info.max_parallel_requests ?? "unlimited") },
    ],
  };
}

/**
 * The account comes from the daemon's TRITONAI_API_KEY. A pi session counts only when it runs on a
 * tritonai/ model and carries that same key, as the built-in MiniMax source does.
 */
export async function discoverTriton(scope: UsageScope): Promise<UsageAccount[]> {
  const key = process.env[KEY_ENV];
  if (!key) return [];
  if (scope.kind === "session") {
    const isTritonSession =
      scope.provider === "pi" &&
      (scope.model ?? "").startsWith("tritonai/") &&
      scope.env[KEY_ENV] === key;
    if (!isTritonSession) return [];
  }
  // A stable identity that is not the credential: a hash of it.
  return [
    {
      key: hashAccountKey(`tritonai:${key}`),
      label: "TritonAI key",
      harness: "Pi",
      input: { locator: KEY_ENV },
    },
  ];
}
