/** Reasoning effort: how hard the AI thinks before it answers. Pure functions, no network, no files. */
export const EFFORTS = ["low", "medium", "high", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Extended-thinking budgets for the direct Anthropic path. */
export const THINKING_BUDGET: Record<Effort, number> = { low: 2048, medium: 8192, high: 16384, max: 32000 };

/** One of low, medium, high, max (any letter case, spaces around are ignored); anything else gives undefined. */
export function parseEffort(v: unknown): Effort | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim().toLowerCase();
  return (EFFORTS as readonly string[]).includes(t) ? (t as Effort) : undefined;
}

/** Which level is in force: the flag first, then SYOK_EFFORT, then the setting. A value that is set but not valid is reported in `invalid` and skipped, never guessed at. */
export function resolveEffort(src: { flag?: string; env?: string; setting?: unknown }): { effort?: Effort; from?: "flag" | "env" | "settings"; invalid: { from: string; value: string }[] } {
  const invalid: { from: string; value: string }[] = [];
  const tries: ["flag" | "env" | "settings", unknown][] = [["flag", src.flag], ["env", src.env], ["settings", src.setting]];
  for (const [from, raw] of tries) {
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) continue;
    const e = parseEffort(raw);
    if (e) return { effort: e, from, invalid };
    invalid.push({ from, value: String(raw) });
  }
  return { invalid };
}

/** The body change for an OpenAI-style request: reasoning_effort (low, medium or high; max is sent as high). Nothing when no level is set. */
export function effortBody(level: Effort | undefined): { reasoning_effort?: "low" | "medium" | "high" } {
  if (!level) return {};
  return { reasoning_effort: level === "max" ? "high" : level };
}

/** The changes for a direct Anthropic Messages request: a thinking budget, and a max_tokens that is greater than it. Returns the pieces to merge; nothing when no level is set. */
export function thinkingBody(level: Effort | undefined, maxTokens: number): { thinking?: { type: "enabled"; budget_tokens: number }; max_tokens: number } {
  if (!level) return { max_tokens: maxTokens };
  const budget = THINKING_BUDGET[level];
  return { thinking: { type: "enabled", budget_tokens: budget }, max_tokens: maxTokens > budget ? maxTokens : budget + 4096 };
}

/** The level from the environment (SYOK_EFFORT), or undefined. */
export function effortFromEnv(env: Record<string, string | undefined> = process.env): Effort | undefined { return parseEffort(env.SYOK_EFFORT); }

/** What /effort prints and does. `current` is the level now; `arg` is what was typed after /effort. */
export function effortCommand(current: Effort | undefined, arg: string): { text: string; set?: Effort | null } {
  const a = arg.trim();
  const choices = "Choices: " + EFFORTS.join(", ") + " (or off to send nothing).";
  if (!a) return { text: "Reasoning effort: " + (current ?? "not set (the AI's own default)") + ". " + choices };
  if (/^(off|none|unset|default)$/i.test(a)) return { text: "Reasoning effort: not set (the AI's own default).", set: null };
  const e = parseEffort(a);
  if (!e) return { text: `Unknown effort "${a}". ${choices} The effort stays ${current ?? "not set"}.` };
  return { text: "Reasoning effort: " + e + (e === "max" ? " (sent as high to routers; full thinking budget on Anthropic direct)" : ""), set: e };
}
