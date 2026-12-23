import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { existsSync, readFileSync, writeFileSync } from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const mockFetch = async (url: string, options: any) => {
  if (url.includes("syok-ai-router") || url.includes("api.openai.com")) {
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { total_tokens: 10 } }), { status: 200 });
  }
  return fetch(url, options);
};

export default async function mockLoader(url: string) {
  if (url.endsWith(".ts")) {
    const filePath = join(__dirname, "..", url.slice(1));
    if (existsSync(filePath)) {
      const code = readFileSync(filePath, "utf8");
      // Replace fetch with mockFetch
      const modifiedCode = code.replace(
        "export async function runAgent",
        "const originalFetch = globalThis.fetch; globalThis.fetch = mockFetch; export async function runAgent"
      );
      return {
        format: "module",
        source: modifiedCode,
      };
    }
  }
  return null;
}
