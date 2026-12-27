// The first import of main.ts: runs before any other part reads a setting. See start-clean.ts.
import { existsSync } from "node:fs";
import { dropProjectEnv, healLauncher, oldWindowsLauncher, originalEnvNames, unusedSyokSettings, WINDOWS_AGAIN } from "./start-clean.ts";
const self = process.argv[1] || "", here = process.cwd(), job = process.argv[2] === "__jobrun";
if (!job) healLauncher(self);
const gone = dropProjectEnv(here, process.env, process.execArgv, originalEnvNames());
const said = [...new Set([...gone, ...unusedSyokSettings(here, process.env)])];
if (said.length && !job) console.error(`Note: ${said.join(", ")} from this folder's .env file ${said.length > 1 ? "are" : "is"} not used by Syok Code. To set ${said.length > 1 ? "them" : "it"} yourself, use your terminal or: syok setup`);
if (!job && existsSync("bunfig.toml") && oldWindowsLauncher(self)) console.error("Note: " + WINDOWS_AGAIN);
