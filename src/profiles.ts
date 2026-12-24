// Per-model tuning. Each profile changes how the loop talks to one family of models.
// The eval runner (evals/run.ts) scores a profile; keep a change only if the score goes up.
export interface Profile {
  name: string;
  temperature: number;
  maxSteps: number;
  compactAtChars: number; // when the chat grows past this, old tool output is shortened
  keepRecent: number;     // how many of the newest tool results stay in full
  cacheTtlSec: number;    // how long the provider's prompt cache stays warm after a request (idle-compact.ts)
  maxMessages: number;    // when the chat has more messages than this, the oldest turns are folded into one note
  maxToolChars: number;   // one tool result is cut to this many characters
  fuzzyEdit: boolean;     // let edit_file match text that differs only in spaces/indentation
  nudgeTests: boolean;    // after edits with no test run, ask once whether tests were run
  systemExtra: string;
}
export const DEFAULT: Profile = {
  name: "default", temperature: 0.2, maxSteps: 40, compactAtChars: 120_000, keepRecent: 6, maxMessages: 180,
  maxToolChars: 12_000, fuzzyEdit: true, nudgeTests: true, systemExtra: "", cacheTtlSec: 300,
};
// Small or free models run with short context, so compact earlier and keep outputs short.
const SMALL: Partial<Profile> = { name: "small-context", compactAtChars: 40_000, keepRecent: 4, maxToolChars: 6_000, maxSteps: 50 };
// Models with a 1M-token window (GLM-5.x on Workers AI: 1,048,576 tokens; syok-glm's free fallback Nemotron 3 Ultra: 1M). 400,000
// characters is about 100k tokens, still inside a 128k model if the preset ever falls further back, and Syok trims to each model's
// window anyway. Shortening less often also keeps the start of the chat unchanged, so the provider's cached-input price applies.
const LONG: Partial<Profile> = { name: "long-context", compactAtChars: 400_000, keepRecent: 12 };
const RULES: Array<[RegExp, Partial<Profile>]> = [
  [/(syok-glm|glm-5)/i, LONG],
  [/(^|[-/:])(7b|8b|9b|3b|4b|1b|mini|nano|small|haiku|flash-lite)/i, SMALL],
  [/(qwen|llama|mistral|devstral|gemma|deepseek)/i, { name: "open-model", compactAtChars: 60_000, keepRecent: 5, maxToolChars: 8_000 }],
];
// Prompt cache lifetime in seconds, per model family, from each provider's own documentation. Everything not listed gets 300:
//  - Claude: 300, the default 5-minute cache (Syok Code sets no longer "ttl"), counted from the start of the request.
//    https://platform.claude.com/docs/en/build-with-claude/prompt-caching
//  - GPT before 5.6: 300. In-memory entries are stated as typically 5 to 10 minutes of inactivity; the low end is used.
//  - GPT-5.6 and later: 1800, a stated minimum of 30 minutes (written there for the Responses API).
//    https://developers.openai.com/api/docs/guides/prompt-caching
//  - DeepSeek: not stated as a number ("a few hours to a few days"), default 300. https://api-docs.deepseek.com/guides/kv_cache/
//  - Cloudflare Workers AI (GLM and others there): not stated by the provider, default 300.
//    https://developers.cloudflare.com/workers-ai/features/prompt-caching/
//  - Other models and Syok's own presets (who answers is not known in advance): default 300, their providers were not looked up.
const CACHE_TTL: Array<[RegExp, number]> = [[/gpt-(5\.([6-9]|\d\d)|[6-9])(?!\d)/i, 1800]];
const cacheTtlFor = (model: string): number => CACHE_TTL.find(([re]) => re.test(model))?.[1] ?? DEFAULT.cacheTtlSec;
export function pickProfile(model: string, override?: string, table: Record<string, Partial<Profile>> = {}): Profile {
  const cacheTtlSec = cacheTtlFor(model);
  if (override && table[override]) return { ...DEFAULT, cacheTtlSec, ...table[override], name: override };
  for (const [re, p] of RULES) if (re.test(model)) return { ...DEFAULT, cacheTtlSec, ...p };
  return { ...DEFAULT, cacheTtlSec };
}
