// "syok schedule": manage scheduled GitHub workflows that run a prompt on a timetable.
// The prompt is stored in .syok/schedules/<name>.md; the workflow file is .github/workflows/syok-schedule-<name>.yml.
// The workflow only holds the cron timetable and the name; it never holds the prompt text: the job reads it from the
// committed file through "syok action --task-file".
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SECRET_LIKE } from "./perm.ts";
import { WORKFLOW_PATH } from "./action.ts";

// Shortcut parsing: --hourly, --daily HH:MM, --weekly mon HH:MM.
export function parseShortcut(shortcut: string): string[] {
  const s = shortcut.trim().toLowerCase();
  if (s === "--hourly") return ["0", "*", "*", "*", "*"];
  if (s.startsWith("--daily ")) {
    const time = s.slice(8).trim();
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error(`--daily must be followed by HH:MM (with leading zeros), got "${time}".`);
    const [hour, minute] = time.split(":").map(Number);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error(`--daily time must be HH:MM with 0-23 hours and 0-59 minutes, got "${time}".`);
    return [String(minute), String(hour), "*", "*", "*"];
  }
  if (s.startsWith("--weekly ")) {
    const rest = s.slice(9).trim();
    const parts = rest.split(/\s+/);
    if (parts.length !== 2) throw new Error(`--weekly must be followed by "day HH:MM", got "${rest}".`);
    const day = parts[0].toLowerCase();
    const time = parts[1];
    const dayOfWeek = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(day);
    if (dayOfWeek === -1) throw new Error(`--weekly day must be one of sun, mon, tue, wed, thu, fri, sat, got "${day}".`);
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error(`--weekly time must be HH:MM (with leading zeros), got "${time}".`);
    const [hour, minute] = time.split(":").map(Number);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error(`--weekly time must be HH:MM with 0-23 hours and 0-59 minutes, got "${time}".`);
    return [String(minute), String(hour), "*", "*", String(dayOfWeek)];
  }
  // Allow cron without the "--cron " prefix (e.g., "0 9 * * 1").
  const parts = s.trim().split(/\s+/);
  if (parts.length === 5) {
    return parts;
  }
  // Also allow cron with the "--cron " prefix (e.g., "--cron 0 9 * * 1").
  if (s.startsWith("--cron ")) {
    const cronExpr = s.slice(7).trim();
    const cronParts = cronExpr.split(/\s+/);
    if (cronParts.length === 5) {
      return cronParts;
    }
  }
  throw new Error(`Unknown shortcut "${shortcut}". Use --hourly, --daily HH:MM, or --weekly day HH:MM.`);
}

export interface Schedule {
  name: string;
  cron: string[];
  prompt: string;
}

const SCHEDULES_DIR = ".syok/schedules";
const WORKFLOW_DIR = ".github/workflows";
const SCHEDULE_FILE = (name: string, root: string) => join(root, SCHEDULES_DIR, name + ".md");
const WORKFLOW_FILE = (name: string, root: string) => join(root, WORKFLOW_DIR, "syok-schedule-" + name + ".yml");

// Cron validation: 5 fields, minute must be a single number (0-59), hour may be *, */n (n 1-23), a comma list of 0-23, or a single number.
// Day of month, month, day of week accept *, numbers, lists and */n within range (day of week 0-7).
// Refuse anything that would run more than once an hour.
export function validateCron(cron: string): { ok: boolean; message: string } {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return { ok: false, message: `Cron must have 5 fields, got ${parts.length}.` };
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  // Minute must be a single number (0-59).
  if (!/^\d{1,2}$/.test(minute)) return { ok: false, message: `Minute field must be a single number (0-59), got "${minute}".` };
  const minuteNum = parseInt(minute, 10);
  if (minuteNum > 59) return { ok: false, message: `Minute field must be between 0 and 59, got ${minute}.` };
  // Hour may be *, */n (n 1-23), a comma list of 0-23, or a single number.
  if (!/^[*]$|^[*]\/\d+$|^\d+$|^\d+(,\s*\d+)+$/.test(hour)) return { ok: false, message: `Hour field must be *, */n (n 1-23), a list of 0-23, or a number, got "${hour}".` };
  if (/^\d+$/.test(hour)) {
    const hourNum = parseInt(hour, 10);
    if (hourNum > 23) return { ok: false, message: `Hour field must be between 0 and 23, got ${hourNum}.` };
  }
  if (/^\d+(,\s*\d+)+$/.test(hour)) {
    const parts = hour.split(",").map((h) => parseInt(h.trim(), 10));
    if (parts.some((h) => h > 23)) return { ok: false, message: `Hour field must be between 0 and 23, got ${hour}.` };
  }
  // Day of month may be *, */n (n 1-31), a list of 1-31, or a number.
  if (!/^[*]$|^[*]\/\d+$|^\d+$|^\d+(,\s*\d+)+$/.test(dayOfMonth)) return { ok: false, message: `Day of month field must be *, */n (n 1-31), a list of 1-31, or a number, got "${dayOfMonth}".` };
  if (/^\d+$/.test(dayOfMonth)) {
    const domNum = parseInt(dayOfMonth, 10);
    if (domNum > 31) return { ok: false, message: `Day of month field must be between 1 and 31, got ${domNum}.` };
  }
  if (/^\d+(,\s*\d+)+$/.test(dayOfMonth)) {
    const parts = dayOfMonth.split(",").map((d) => parseInt(d.trim(), 10));
    if (parts.some((d) => d > 31)) return { ok: false, message: `Day of month field must be between 1 and 31, got ${dayOfMonth}.` };
  }
  // Month may be *, */n (n 1-12), a list of 1-12, or a number.
  if (!/^[*]$|^[*]\/\d+$|^\d+$|^\d+(,\s*\d+)+$/.test(month)) return { ok: false, message: `Month field must be *, */n (n 1-12), a list of 1-12, or a number, got "${month}".` };
  if (/^\d+$/.test(month)) {
    const monthNum = parseInt(month, 10);
    if (monthNum > 12) return { ok: false, message: `Month field must be between 1 and 12, got ${monthNum}.` };
  }
  if (/^\d+(,\s*\d+)+$/.test(month)) {
    const parts = month.split(",").map((m) => parseInt(m.trim(), 10));
    if (parts.some((m) => m > 12)) return { ok: false, message: `Month field must be between 1 and 12, got ${month}.` };
  }
  // Day of week may be *, */n (n 0-7), a list of 0-7, or a number.
  if (!/^[*]$|^[*]\/\d+$|^\d+$|^\d+(,\s*\d+)+$/.test(dayOfWeek)) return { ok: false, message: `Day of week field must be *, */n (n 0-7), a list of 0-7, or a number, got "${dayOfWeek}".` };
  if (/^\d+$/.test(dayOfWeek)) {
    const dowNum = parseInt(dayOfWeek, 10);
    if (dowNum > 7) return { ok: false, message: `Day of week field must be between 0 and 7, got ${dowNum}.` };
  }
  if (/^\d+(,\s*\d+)+$/.test(dayOfWeek)) {
    const parts = dayOfWeek.split(",").map((d) => parseInt(d.trim(), 10));
    if (parts.some((d) => d > 7)) return { ok: false, message: `Day of week field must be between 0 and 7, got ${dayOfWeek}.` };
  }
  // Refuse anything that would run more than once an hour.
  // Hourly cron "0 * * * *" is allowed (once per hour).
  if (hour === "*") {
    if (minuteNum === 0) return { ok: true, message: "" };
    return { ok: false, message: `Hourly cron must have minute 0, got ${minute}.` };
  }
  return { ok: true, message: "" };
}

// Cron allows 7 for Sunday, GitHub Actions only 0-6: rewrite a 7 in the day-of-week field to 0, once.
// A */n field and a cron that has no 7 are returned as they are.
export function sundayAsZero(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts[4].startsWith("*")) return cron;
  const days = parts[4].split(",");
  if (!days.some((d) => Number(d) === 7)) return cron;
  const byDay = new Map(days.map((d) => (Number(d) === 7 ? [0, "0"] : [Number(d), d])));
  parts[4] = [...byDay.values()].join(",");
  return parts.join(" ");
}

// Generate the next 3 run times in UTC from a cron expression.
export function nextRunTimes(cron: string): string[] {
  const parts = sundayAsZero(cron).trim().split(/\s+/);
  const [minuteStr, hourStr, dayOfMonthStr, monthStr, dayOfWeekStr] = parts;
  const minute = parseField(minuteStr, 0, 59);
  const hour = parseField(hourStr, 0, 23);
  const dayOfMonth = parseField(dayOfMonthStr, 1, 31);
  const month = parseField(monthStr, 1, 12);
  const dayOfWeek = parseField(dayOfWeekStr, 0, 7);
  const now = new Date();
  const times: string[] = [];
  const maxDays = 400;
  const maxMinutes = maxDays * 24 * 60;
  // The standard cron rule, as GitHub Actions runs it: when day-of-month and day-of-week are both restricted
  // (neither starts with "*"), a day matches if either one matches; otherwise both must match.
  const eitherDay = !dayOfMonthStr.startsWith("*") && !dayOfWeekStr.startsWith("*");
  let minutesAhead = 0;
  while (times.length < 3 && minutesAhead < maxMinutes) {
    const d = new Date(now.getTime() + minutesAhead * 60 * 1000);
    const dMin = d.getUTCMinutes();
    const dHour = d.getUTCHours();
    const dDom = d.getUTCDate();
    const dMonth = d.getUTCMonth() + 1;
    const dDow = d.getUTCDay();
    const domOk = dayOfMonth.includes(dDom), dowOk = dayOfWeek.includes(dDow);
    if (minute.includes(dMin) && hour.includes(dHour) && month.includes(dMonth) && (eitherDay ? domOk || dowOk : domOk && dowOk)) {
      times.push(d.toISOString().replace("T", " ").slice(0, 19) + " UTC");
    }
    minutesAhead++;
  }
  return times;
}

// Parse a cron field into an array of allowed values.
function parseField(field: string, min: number, max: number): number[] {
  if (field === "*") {
    const arr: number[] = [];
    for (let i = min; i <= max; i++) arr.push(i);
    return arr;
  }
  if (field.startsWith("*")) {
    const step = parseInt(field.slice(2), 10);
    if (isNaN(step) || step < 1) throw new Error(`Invalid step in field "${field}"`);
    const arr: number[] = [];
    for (let i = min; i <= max; i += step) arr.push(i);
    return arr;
  }
  if (field.includes(",")) {
    const arr: number[] = [];
    for (const part of field.split(",")) {
      const num = parseInt(part.trim(), 10);
      if (isNaN(num) || num < min || num > max) throw new Error(`Invalid value in field "${field}"`);
      arr.push(num);
    }
    return arr;
  }
  const num = parseInt(field, 10);
  if (isNaN(num) || num < min || num > max) throw new Error(`Invalid value in field "${field}"`);
  return [num];
}

// Validate schedule name: lowercase letters, digits, dashes, at most 40 characters.
export function validateScheduleName(name: string): { ok: boolean; message: string } {
  if (!/^[a-z0-9-]{1,40}$/.test(name)) return { ok: false, message: `Schedule name must be lowercase letters, digits, and dashes, at most 40 characters, got "${name}".` };
  return { ok: true, message: "" };
}

// Generate the workflow YAML for a schedule.
export function workflowYaml(name: string, cron: string[]): string {
  const cronStr = sundayAsZero(cron.join(" "));
  return `name: "syok schedule: ${name}"
on:
  schedule:
    - cron: "${cronStr}"
  workflow_dispatch:
jobs:
  syok:
    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - name: Install Syok Code
        run: |
          curl -fsSL https://syok-ai.com/syok-code/install.sh | sh
          echo "$HOME/.syok/bin" >> "$GITHUB_PATH"
      - name: Let Syok Code confine the commands it runs
        run: |
          sudo apt-get update -qq && sudo apt-get install -y -qq bubblewrap
          sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 || true
      - name: Do what was asked
        env:
          SYOK_BASE_URL: \${{ secrets.SYOK_BASE_URL }}
          SYOK_API_KEY: \${{ secrets.SYOK_API_KEY }}
          GH_TOKEN: \${{ github.token }}
        run: syok action --task-file .syok/schedules/${name}.md
`;
}

// Add a schedule.
export function addSchedule(name: string, prompt: string, cron: string[], force = false, root: string = "."): { ok: boolean; message: string } {
  // Validate name.
  const nameOk = validateScheduleName(name);
  if (!nameOk.ok) return { ok: false, message: nameOk.message };
  // Validate prompt.
  if (prompt.length > 10000) return { ok: false, message: `Prompt must be at most 10000 characters, got ${prompt.length}.` };
  if (SECRET_LIKE.test(prompt)) return { ok: false, message: "Prompt must not look like it holds a key or token." };
  // Validate cron entries.
  const v = validateCron(cron.join(" "));
  if (!v.ok) return { ok: false, message: v.message };
  const cronStr = sundayAsZero(cron.join(" "));
  const cronEntries = [cronStr];
  if (cronEntries.length > 5) return { ok: false, message: "At most 5 cron entries are allowed." };
  // Check if schedule file already exists.
    const scheduleFile = SCHEDULE_FILE(name, root);
  if (existsSync(scheduleFile) && !force) return { ok: false, message: `Schedule "${name}" already exists. Use --force to replace it.` };
  // Write schedule file.
  mkdirSync(dirname(scheduleFile), { recursive: true });
  writeFileSync(scheduleFile, prompt);
  // Write workflow file.
    const workflowFile = WORKFLOW_FILE(name, root);
  mkdirSync(dirname(workflowFile), { recursive: true });
  writeFileSync(workflowFile, workflowYaml(name, cronEntries));
  const nextTimes = nextRunTimes(cronStr);
  return {
    ok: true,
    message: [
      `Added schedule "${name}".`,
      `Cron: ${cronStr}`,
      `Next runs: ${nextTimes.join(", ")}`,
      "",
      "Commit and push both files to the default branch:",
      `  git add ${basename(scheduleFile)} ${basename(workflowFile)}`,
      `  git commit -m "Add schedule ${name}"`,
      `  git push`,
      "",
      "One-time setup: run 'syok github-action' if syok.yml is missing, then add the two secrets (SYOK_BASE_URL, SYOK_API_KEY)."
    ].join("\n")
  };
}

// List all schedules.
export function listSchedules(root: string = "."): { ok: boolean; message: string } {
    const schedulesDir = join(root, SCHEDULES_DIR);
    if (!existsSync(schedulesDir)) return { ok: true, message: "No schedules yet." };
  const schedules: { name: string; cron: string[]; prompt: string }[] = [];
    for (const f of require("node:fs").readdirSync(schedulesDir)) {
    if (!f.endsWith(".md")) continue;
    const name = f.slice(0, -3);
    const nameOk = validateScheduleName(name);
    if (!nameOk.ok) continue; // Skip invalid names.
      const scheduleFile = join(schedulesDir, f);
    const prompt = readFileSync(scheduleFile, "utf8");
      const cronFile = WORKFLOW_FILE(name, root);
    const cronStr = existsSync(cronFile) ? require("node:fs").readFileSync(cronFile, "utf8") : "";
    const cron = cronStr.match(/cron:\s*"([^"]+)"/)?.[1]?.split(/\s+/) || [];
    schedules.push({ name, cron, prompt });
  }
  if (schedules.length === 0) return { ok: true, message: "No schedules yet." };
  const lines = schedules.map((s) => {
    const cronStr = s.cron.join(" ");
    const nextTimes = nextRunTimes(cronStr);
    const first60 = s.prompt.slice(0, 60).replace(/\s+/g, " ");
    const displayLine = first60.trim() || "(no prompt text)";
    return `  ${s.name} - ${cronStr} - ${displayLine}... (next: ${nextTimes[0]})`;
  });
  return { ok: true, message: "Schedules:\n" + lines.join("\n") };
}

// The question asked before removing (y/N), or "" when the schedule does not exist.
export function confirmationText(name: string, root: string = "."): string {
  const scheduleFile = SCHEDULE_FILE(name, root), cronFile = WORKFLOW_FILE(name, root);
  if (!validateScheduleName(name).ok || (!existsSync(scheduleFile) && !existsSync(cronFile))) return "";
  const prompt = existsSync(scheduleFile) ? readFileSync(scheduleFile, "utf8").split("\n")[0].slice(0, 60) : "";
  const cronStr = existsSync(cronFile) ? readFileSync(cronFile, "utf8").match(/cron:\s*"([^"]+)"/)?.[1] || "" : "";
  return `Remove schedule "${name}"${prompt ? ` (prompt: "${prompt}")` : ""}${cronStr ? ` (cron: "${cronStr}")` : ""}? [y/N] `;
}

// Remove a schedule.
export function removeSchedule(name: string, yes = false, root: string = "."): { ok: boolean; message: string } {
  const nameOk = validateScheduleName(name);
  if (!nameOk.ok) return { ok: false, message: nameOk.message };
    const scheduleFile = SCHEDULE_FILE(name, root);
    const workflowFile = WORKFLOW_FILE(name, root);
  if (!existsSync(scheduleFile) && !existsSync(workflowFile)) return { ok: false, message: `Schedule "${name}" does not exist.` };
  if (!yes) {
    const prompt = existsSync(scheduleFile) ? readFileSync(scheduleFile, "utf8").split("\n")[0].slice(0, 60) : "";
      const cronFile = WORKFLOW_FILE(name, root);
    const cronStr = existsSync(cronFile) ? require("node:fs").readFileSync(cronFile, "utf8").match(/cron:\s*"([^"]+)"/)?.[1] || "" : "";
    if (!prompt && !cronStr) return { ok: false, message: `Schedule "${name}" does not exist.` };
    // Asking is the caller's job (see main.ts, which asks y/N on a terminal): here, without --yes, nothing is removed.
    return { ok: false, message: `Removing schedule "${name}" needs confirmation: run it again with --yes.` };
  }
  return doRemove(name, root);
}

  function doRemove(name: string, root: string): { ok: boolean; message: string } {
    const scheduleFile = SCHEDULE_FILE(name, root);
    const workflowFile = WORKFLOW_FILE(name, root);
  let removed = 0;
  if (existsSync(scheduleFile)) {
    require("node:fs").rmSync(scheduleFile);
    removed++;
  }
  if (existsSync(workflowFile)) {
    require("node:fs").rmSync(workflowFile);
    removed++;
  }
  if (removed === 0) return { ok: false, message: `Schedule "${name}" does not exist.` };
  return { ok: true, message: `Removed schedule "${name}".` };
}

// Run a schedule now through gh workflow run.
  export function runSchedule(name: string, root: string = "."): { ok: boolean; message: string } {
  const nameOk = validateScheduleName(name);
  if (!nameOk.ok) return { ok: false, message: nameOk.message };
    const workflowFile = WORKFLOW_FILE(name, root);
  if (!existsSync(workflowFile)) return { ok: false, message: `Schedule "${name}" workflow file does not exist yet. Run "syok schedule add ${name}" first.` };
  return {
    ok: true,
    message: [
      `To run schedule "${name}" by hand, use GitHub CLI:`,
      `  gh workflow run "${workflowFile}"`,
      "",
      "Or in a browser: go to Actions > Workflows > syok-schedule-" + name + " > Run workflow."
    ].join("\n")
  };
}
