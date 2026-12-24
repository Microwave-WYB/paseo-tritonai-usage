import {
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  windowFromReportedDuration,
  windowFromUsedPct,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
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
  // null means no limit; a missing field means the gateway did not say.
  rpm_limit: z.number().nullish(),
  max_parallel_requests: z.number().nullish(),
});
type KeyInfo = z.infer<typeof keyInfo>;

const keyInfoResponse = z.union([z.object({ info: keyInfo }).transform((body) => body.info), keyInfo]);

/** The key info in a response body, or null when the body is not JSON or has another shape. */
function parseKeyInfo(text: string): KeyInfo | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  return keyInfoResponse.safeParse(body).data ?? null;
}

type BudgetPeriod =
  | { kind: "fixed"; seconds: number }
  | { kind: "months"; count: number }
  | { kind: "unknown" };

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400, w: 604_800 };

/** The words LiteLLM accepts for a duration, with the lengths it gives them. */
const DURATION_WORDS: Record<string, string> = { hourly: "1h", daily: "24h", weekly: "7d", monthly: "30d" };

/** Reads a LiteLLM duration such as "30d", "1w" or "weekly". "1mo" is a calendar month, so it has no fixed length. */
function parseBudgetPeriod(duration: string | null): BudgetPeriod {
  if (duration === null) return { kind: "unknown" };
  const word = duration.trim().toLowerCase();
  const match = (DURATION_WORDS[word] ?? word).match(/^(\d+)(mo|[smhdw])$/);
  const count = Number(match?.[1]);
  if (!match || count === 0) return { kind: "unknown" };
  return match[2] === "mo"
    ? { kind: "months", count }
    : { kind: "fixed", seconds: count * UNIT_SECONDS[match[2]] };
}

/** Window names are built here because the SDK joins a scope and a period with a middle dot. */
function budgetWindowName(period: BudgetPeriod): Pick<UsageWindow, "id" | "label" | "shortLabel" | "durationSeconds"> {
  switch (period.kind) {
    case "fixed": {
      const named = windowFromReportedDuration({
        durationSeconds: period.seconds,
        unknown: { id: "budget", label: "Budget", shortLabel: "" },
        utilizationPct: null,
      });
      return {
        id: `budget:${named.id}`,
        label: `${named.label} budget`,
        shortLabel: `Budget ${named.shortLabel}`,
        durationSeconds: period.seconds,
      };
    }
    case "months":
      return {
        id: `budget:${period.count}mo`,
        label: period.count === 1 ? "Monthly budget" : `${period.count}-month budget`,
        shortLabel: `Budget ${period.count}mo`,
      };
    case "unknown":
      return { id: "budget", label: "Budget", shortLabel: "Budget" };
  }
}

function isoOrNull(ms: number): string | null {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** LiteLLM keeps reset times in UTC, so a time without an offset is read as UTC. */
function parseResetAt(value: string | null): string | null {
  if (value === null) return null;
  return isoOrNull(Date.parse(/T[\d:.]+$/.test(value) ? `${value}Z` : value));
}

/** `Retry-After` is a number of seconds or an HTTP date. Null when it is invalid or already over. */
function parseRetryAfter(header: string | null, now: number): string | null {
  const value = header?.trim() ?? "";
  let at = Number.NaN;
  if (/^\d+(\.\d+)?$/.test(value)) at = now + Number(value) * 1000;
  else if (/^[A-Za-z]+, .+ GMT$/.test(value)) at = Date.parse(value);
  return at > now ? isoOrNull(at) : null;
}

function limitText(limit: number | null | undefined): string {
  if (limit === undefined) return "unknown";
  return limit === null ? "unlimited" : String(limit);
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
    const retryAt = parseRetryAfter(response.headers.get("retry-after"), Date.now());
    return {
      status: "error",
      error: `TritonAI key/info returned ${response.status}`,
      ...(retryAt === null ? {} : { retryAt }),
    };
  }
  const info = parseKeyInfo(await response.text());
  if (info === null) {
    return { status: "error", error: "TritonAI key/info returned an unexpected response" };
  }
  const usedPct = usedPctOf(info.spend, info.max_budget);
  const spendValue =
    info.max_budget === null
      ? `$${info.spend.toFixed(2)} / no limit`
      : `$${info.spend.toFixed(2)} / $${info.max_budget.toFixed(2)}`;
  return {
    status: "available",
    planLabel: "UCSD TritonAI",
    windows: [
      windowFromUsedPct({
        ...budgetWindowName(parseBudgetPeriod(info.budget_duration)),
        utilizationPct: usedPct,
        resetsAt: parseResetAt(info.budget_reset_at),
        summary: true,
        tone: toneFromUsedPct(usedPct),
      }),
    ],
    details: [
      { id: "spend", label: "Spend", value: spendValue },
      { id: "rpm", label: "Requests per minute", value: limitText(info.rpm_limit) },
      { id: "parallel", label: "Parallel requests", value: limitText(info.max_parallel_requests) },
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
