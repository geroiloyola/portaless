/**
 * Executive Desk aggregation metrics & smart onboarding state.
 * Pure module: zero external dependencies (only relative type import).
 */
import type { ApwcSearchRecord } from "./apwc-search";

export const ONBOARDING_DISMISSED_KEY = "portaless.admin.onboardingDismissed";

export interface AgentBreakdownEntry {
  label: string;
  query: string;
  count: number;
}

export interface DeskMetrics {
  totals: {
    publishedPublications: number;
    publishedPages: number;
    drafts: number;
    scheduled: number;
    reviewQueue: number;
  };
  authorship: {
    human: number;
    auto: number;
    agents: AgentBreakdownEntry[];
  };
  recentPublished: ApwcSearchRecord[];
  onboarding: {
    completed: boolean;
    stepsDone: number;
    totalSteps: number;
    dismissed: boolean;
    showProminent: boolean;
    showCompletedFooter: boolean;
    showRestoreLink: boolean;
  };
}

export interface ComputeDeskMetricsOptions {
  localDraftCount?: number;
  connected?: boolean;
  onboardingDismissed?: boolean;
}

function toTs(iso: string | null): number {
  if (!iso) return 0;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : 0;
}

function inferAgentFromRuntime(runtime: string | null): string | null {
  if (!runtime) return null;
  const parts = runtime.split(":").filter(Boolean);
  // e.g. urn:apw:agent:provider:harness:model:effort
  if (parts.length >= 6 && parts[0] === "urn") {
    return `${parts[3]} ${parts[5]}`.trim();
  }
  return parts[parts.length - 1] ?? null;
}

export function computeDeskMetrics(
  records: readonly ApwcSearchRecord[],
  opts: ComputeDeskMetricsOptions = {}
): DeskMetrics {
  const localDrafts = Math.max(0, opts.localDraftCount ?? 0);
  const connected = opts.connected !== false;
  const dismissed = opts.onboardingDismissed === true;

  let publishedPublications = 0;
  let publishedPages = 0;
  let repoDrafts = 0;
  let scheduled = 0;
  let reviewQueue = 0;
  let human = 0;
  let auto = 0;

  const agentCounts = new Map<string, AgentBreakdownEntry>();
  const publishedList: ApwcSearchRecord[] = [];

  for (const r of records) {
    if (r.kind === "publication") {
      if (r.status === "draft") {
        repoDrafts += 1;
      } else if (r.status === "scheduled") {
        scheduled += 1;
      } else {
        publishedPublications += 1;
        publishedList.push(r);
      }
      if (r.status !== "draft" && r.authorship === "auto") {
        reviewQueue += 1;
      }
    } else if (r.status === "published") {
      publishedPages += 1;
    }

    if (r.status !== "draft") {
      if (r.authorship === "auto") auto += 1;
      else human += 1;

      const labels =
        r.agentLabels.length > 0
          ? r.agentLabels
          : r.agentRuntime
            ? [inferAgentFromRuntime(r.agentRuntime)].filter((x): x is string => !!x)
            : [];
      for (const label of labels) {
        const key = label.toLowerCase();
        const entry = agentCounts.get(key) ?? { label, query: label, count: 0 };
        entry.count += 1;
        agentCounts.set(key, entry);
      }
    }
  }

  const agents = Array.from(agentCounts.values()).sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label)
  );

  const recentPublished = publishedList
    .sort((a, b) => toTs(b.pubDate) - toTs(a.pubDate))
    .slice(0, 5);

  const totalDrafts = repoDrafts + localDrafts;
  const hasAnyContent = publishedPublications + publishedPages + totalDrafts + scheduled > 0;
  const completed = connected && publishedPublications >= 1;
  const stepsDone = !connected ? 0 : completed ? 3 : hasAnyContent ? 2 : 1;

  return {
    totals: {
      publishedPublications,
      publishedPages,
      drafts: totalDrafts,
      scheduled,
      reviewQueue,
    },
    authorship: { human, auto, agents },
    recentPublished,
    onboarding: {
      completed,
      stepsDone,
      totalSteps: 3,
      dismissed,
      showProminent: connected && !completed,
      showCompletedFooter: completed && !dismissed,
      showRestoreLink: completed && dismissed,
    },
  };
}

type StorageLike = {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem?(k: string): void;
};

export function readOnboardingDismissed(storage: StorageLike | null | undefined): boolean {
  try {
    return storage?.getItem(ONBOARDING_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeOnboardingDismissed(
  storage: StorageLike | null | undefined,
  dismissed: boolean
): void {
  try {
    if (!storage) return;
    if (dismissed) storage.setItem(ONBOARDING_DISMISSED_KEY, "1");
    else if (storage.removeItem) storage.removeItem(ONBOARDING_DISMISSED_KEY);
    else storage.setItem(ONBOARDING_DISMISSED_KEY, "0");
  } catch {
    // ignore storage errors
  }
}

/** Compares two semver strings (returns >0 if latest > current, 0 if equal, <0 if current > latest). */
export function compareSemver(current: string, latest: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(current);
  const b = parse(latest);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i += 1) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
