import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = new URL('../tests/unit/', import.meta.url);
const files = readdirSync(directory).filter((name) => name.endsWith('.test.ts')).sort()
  .map((name) => fileURLToPath(new URL(name, directory)));
if (!files.length) throw new Error('找不到 TypeScript 单元测试');

const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
