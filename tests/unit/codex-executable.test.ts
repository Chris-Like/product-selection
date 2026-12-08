import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexCommand } from '../../app/server/codex-executable.ts';

test('优先用显式 CLI 配置，其次在带空格的 PATH 目录内查找', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'codex path test '));
  try {
    const binary = join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex');
    await writeFile(binary, '', { mode: 0o755 });
    const options = { findDesktop: async () => [] };
    assert.deepEqual(await codexCommand({ PATH: directory }, options), { file: binary, prefixArgs: [] });
    assert.deepEqual(await codexCommand({ PATH: directory, AUTO_PICK_CODEX_BIN: 'configured-cli' }, options),
      { file: 'configured-cli', prefixArgs: [] });
    assert.deepEqual(await codexCommand({}, options), { file: 'codex', prefixArgs: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Windows 可发现当前桌面安装，npm 安装使用 Node 入口', { skip: process.platform !== 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'codex desktop test '));
  try {
    const currentInstall = join(directory, 'current package');
    const resources = join(currentInstall, 'app', 'resources');
    await mkdir(resources, { recursive: true });
    const binary = join(resources, 'codex.exe');
    await writeFile(binary, '');
    const options = { findDesktop: async () => [join(directory, 'old package'), currentInstall] };
    assert.deepEqual(await codexCommand({}, options), { file: binary, prefixArgs: [] });
    const npmBin = join(directory, 'npm');
    const npmEntry = join(npmBin, 'node_modules', '@openai', 'codex', 'bin');
    await mkdir(npmEntry, { recursive: true });
    await writeFile(join(npmBin, 'codex.cmd'), '');
    const entry = join(npmEntry, 'codex.js');
    await writeFile(entry, '');
    assert.deepEqual(await codexCommand({ APPDATA: directory }, options), { file: process.execPath, prefixArgs: [entry] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
