import { tmpProject } from './helpers.ts';
import { spawn } from 'child_process';
import { join } from 'path';

const d = tmpProject({});
const bun = '/home/runner/.syok/bin/bun';
const p = spawn(bun, [join(import.meta.dir, 'src/main.ts'), 'acp'], { cwd: d, stdio: ['pipe', 'pipe', 'pipe'] });
const line = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'unknownMethod', params: {} }) + '\n';
p.stdin.write(line);
p.stdin.end();
const out = await new Response(p.stdout).text();
const err = await new Response(p.stderr).text();
console.log('stdout:', out);
console.log('stderr:', err);
console.log('exited:', p.exited);
p.kill();
