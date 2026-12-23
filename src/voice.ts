// Voice input: "/voice" in a chat, or "syok --voice". The microphone is recorded with a program already installed on
// this computer (sox "rec", "arecord" or "ffmpeg"), turned into text by a speech program already installed here
// (whisper.cpp or the "whisper" command), and the text is shown to you before it is used.
// The sound never leaves this computer: Syok Code has no code that sends audio anywhere, the recording is a temporary
// file that is deleted straight after, and only the text you approve is sent to the AI like anything else you type.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export type RecorderKind = "sox" | "arecord" | "ffmpeg";
export type TranscriberKind = "whisper-cpp" | "whisper";
export interface Found<K> { kind: K; path: string }

export function which(name: string, env: Record<string, string | undefined> = process.env): string {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const d of (env.PATH || "").split(delimiter)) { if (!d) continue; for (const e of exts) { const p = join(d, name + e); try { if (statSync(p).isFile()) return p; } catch {} } }
  return "";
}
export function findRecorder(env = process.env): Found<RecorderKind> | null {
  for (const [name, kind] of [["rec", "sox"], ["arecord", "arecord"], ["ffmpeg", "ffmpeg"]] as const) { const p = which(name, env); if (p) return { kind, path: p }; }
  return null;
}
export function findTranscriber(env = process.env): Found<TranscriberKind> | null {
  for (const [name, kind] of [["whisper-cli", "whisper-cpp"], ["whisper-cpp", "whisper-cpp"], ["whisper", "whisper"]] as const) { const p = which(name, env); if (p) return { kind, path: p }; }
  return null;
}
/** whisper.cpp needs a model file: SYOK_WHISPER_MODEL, "voiceModel" in the settings, or a ggml-*.bin in a usual place. */
export function findModel(env = process.env, setting = "", home = homedir()): string {
  for (const c of [env.SYOK_WHISPER_MODEL || "", setting]) if (c && existsSync(c)) return c;
  for (const d of [join(home, ".syok", "models"), join(home, ".cache", "whisper"), join(home, "whisper.cpp", "models"), "/usr/local/share/whisper.cpp/models", "/usr/share/whisper.cpp/models"]) {
    try { const f = readdirSync(d).filter((x) => /^ggml-.*\.bin$/.test(x) && !/-(test|for-tests)/.test(x)).sort(); if (f.length) return join(d, f.find((x) => /base|small/.test(x)) || f[0]); } catch {}
  }
  return "";
}

export const INSTALL_STEPS = `Voice input needs two programs on this computer. Syok Code never uploads audio, so nothing is sent anywhere to turn speech into text.
1. A recorder (any one of these):
     macOS:           brew install sox
     Debian / Ubuntu: sudo apt install sox      (or: alsa-utils, which gives arecord)
     Windows:         winget install ffmpeg
2. A speech-to-text program (either one):
     whisper.cpp:     brew install whisper-cpp   (or build it from github.com/ggml-org/whisper.cpp)
                      then download a model, for example:  whisper-cpp-download-ggml-model base   and put the .bin file in ~/.syok/models
                      (or point SYOK_WHISPER_MODEL at the file)
     whisper (Python): pip install openai-whisper
Then run /voice again. To check what Syok found: /voice check`;

export interface Setup { recorder: Found<RecorderKind> | null; transcriber: Found<TranscriberKind> | null; model: string; problems: string[] }
export function voiceSetup(env = process.env, setting = "", home = homedir()): Setup {
  const recorder = findRecorder(env), transcriber = findTranscriber(env), model = findModel(env, setting, home); const problems: string[] = [];
  if (!recorder) problems.push("No recorder found (sox rec, arecord or ffmpeg)."); if (!transcriber) problems.push("No speech-to-text program found (whisper-cli / whisper-cpp / whisper).");
  else if (transcriber.kind === "whisper-cpp" && !model) problems.push("whisper.cpp is installed but no model file was found (a ggml-*.bin).");
  return { recorder, transcriber, model, problems };
}
export function describeSetup(s: Setup): string {
  return `Recorder:    ${s.recorder ? `${s.recorder.kind} (${s.recorder.path})` : "none"}\nTranscriber: ${s.transcriber ? `${s.transcriber.kind} (${s.transcriber.path})${s.transcriber.kind === "whisper-cpp" ? ", model " + (s.model || "none") : ""}` : "none"}\nThe audio stays on this computer.` + (s.problems.length ? "\n\n" + s.problems.join("\n") + "\n\n" + INSTALL_STEPS : "");
}

/** The command that records to a wav file for at most this many seconds. */
export function recordCommand(r: Found<RecorderKind>, file: string, secs: number, platform = process.platform): { cmd: string; args: string[] } {
  if (r.kind === "sox") return { cmd: r.path, args: ["-q", "-r", "16000", "-c", "1", "-b", "16", file, "trim", "0", String(secs)] };
  if (r.kind === "arecord") return { cmd: r.path, args: ["-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", String(secs), file] };
  const input = platform === "darwin" ? ["-f", "avfoundation", "-i", ":0"] : platform === "win32" ? ["-f", "dshow", "-i", "audio=default"] : ["-f", "alsa", "-i", "default"];
  return { cmd: r.path, args: ["-loglevel", "error", "-y", ...input, "-t", String(secs), "-ar", "16000", "-ac", "1", file] };
}
/** The command that turns a wav file into text. whisper.cpp prints the text; whisper writes <name>.txt into outDir. */
export function transcribeCommand(t: Found<TranscriberKind>, file: string, model: string, outDir: string, lang = ""): { cmd: string; args: string[] } {
  if (t.kind === "whisper-cpp") return { cmd: t.path, args: ["-m", model, "-f", file, "-nt", "-np", ...(lang ? ["-l", lang] : [])] };
  return { cmd: t.path, args: [file, "--model", "base", "--output_format", "txt", "--output_dir", outDir, "--fp16", "False", ...(lang ? ["--language", lang] : [])] };
}
/** Whisper marks silence and noises as [BLANK_AUDIO], (music) and the like: not words. */
export function cleanTranscript(s: string): string { return s.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim(); }

export interface VoiceIO { ask: (q: string) => Promise<string>; print: (s: string) => void; /** resolves when the person presses Enter; must stop waiting (and swallow nothing) when the signal aborts */ enter: (signal: AbortSignal) => Promise<void> }
export interface VoiceOpts { env?: Record<string, string | undefined>; seconds?: number; model?: string; lang?: string; home?: string }

/** Records, transcribes, shows the text and asks. Returns the text to use as the user's message, or "" for nothing. */
export async function voiceMessage(io: VoiceIO, o: VoiceOpts = {}): Promise<string> {
  const env = o.env || process.env; const s = voiceSetup(env as any, o.model || "", o.home);
  if (s.problems.length) { io.print(describeSetup(s)); return ""; }
  const secs = Math.max(2, Math.min(300, Math.floor(o.seconds || 30)));
  const tmp = mkdtempSync(join(tmpdir(), "syok-voice-"));
  try {
    const wav = join(tmp, "speech.wav"); const rc = recordCommand(s.recorder!, wav, secs);
    io.print(`Recording from the microphone (up to ${secs} seconds). Speak now; press Enter when you are done.`);
    const child = spawn(rc.cmd, rc.args, { stdio: ["pipe", "ignore", "pipe"], env: env as any });
    let err = ""; child.stderr?.on("data", (d) => { err += String(d).slice(0, 2000); });
    const done = new Promise<number>((ok) => { child.on("close", (c) => ok(c ?? 1)); child.on("error", () => ok(127)); });
    const ac = new AbortController(); const stopped = io.enter(ac.signal).then(() => "enter" as const, () => "ended" as const); const ended = done.then(() => "ended" as const);
    const first = await Promise.race([stopped, ended]); ac.abort();
    if (first === "enter") { try { if (s.recorder!.kind === "ffmpeg") child.stdin?.write("q"); else child.kill("SIGINT"); } catch {} setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000).unref(); }
    const code = await done;
    if (!existsSync(wav) || statSync(wav).size < 100) { io.print("Nothing was recorded" + (err ? ": " + err.trim().split("\n").slice(-1)[0] : "") + (code ? ` (the recorder stopped with code ${code})` : "") + ". Check that a microphone is connected and allowed."); return ""; }
    io.print("Turning speech into text on this computer...");
    const tc = transcribeCommand(s.transcriber!, wav, s.model, tmp, o.lang);
    const r = spawnSync(tc.cmd, tc.args, { encoding: "utf8", timeout: 300000, env: env as any, cwd: tmp });
    if (r.status !== 0) { io.print("The speech-to-text program failed" + (r.stderr ? ": " + r.stderr.trim().split("\n").slice(-1)[0].slice(0, 200) : "") + "."); return ""; }
    let text = r.stdout || ""; if (s.transcriber!.kind === "whisper") { try { text = readFileSync(join(tmp, "speech.txt"), "utf8"); } catch { text = r.stdout || ""; } }
    text = cleanTranscript(text);
    if (!text) { io.print("No words were heard. Try again, closer to the microphone."); return ""; }
    io.print("\nI heard:\n  " + text);
    for (;;) {
      const a = (await io.ask("Use this as your message? [Y]es / [n]o / [e]dit: ")).trim().toLowerCase();
      if (a === "" || a === "y" || a === "yes") return text;
      if (a === "n" || a === "no") { io.print("Discarded."); return ""; }
      if (a === "e" || a === "edit") { const t = cleanTranscript(await io.ask("Type the corrected message: ")); if (t) return t; io.print("Nothing typed."); return ""; }
    }
  } finally { try { rmSync(tmp, { recursive: true, force: true }); } catch {} }
}

/** The questions and the Enter key, on a terminal readline. The wait for Enter ends cleanly when the recorder stops by itself. */
export function ttyIO(rl: any): VoiceIO {
  return { ask: (q) => rl.question(q), print: (s) => console.log(s), enter: (signal) => new Promise<void>((ok, no) => { if (signal.aborted) return no(new Error("stopped")); signal.addEventListener("abort", () => no(new Error("stopped")), { once: true }); rl.question("", { signal }, () => ok()); }) };
}
