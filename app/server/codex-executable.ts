import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const envValue = (env, name) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
const isFile = async (file) => (await stat(file).catch(() => null))?.isFile() === true;

async function installedDesktop(env) {
  const windows = envValue(env, 'SystemRoot') || 'C:\\Windows';
  const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      'Get-AppxPackage -Name OpenAI.Codex | Where-Object PackageFamilyName -eq OpenAI.Codex_2p2nqsd0c76g0 | Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation'],
    { env, timeout: 3500, windowsHide: true });
    return stdout.split(/\r?\n/u).map((line) => line.trim()).filter(isAbsolute);
  } catch {
    return [];
  }
}

export async function codexCommand(env = process.env, { findDesktop = installedDesktop } = {}) {
  const configured = envValue(env, 'AUTO_PICK_CODEX_BIN')?.trim();
  if (configured) return { file: configured, prefixArgs: [] };
  const windows = process.platform === 'win32';
  const directories = (envValue(env, 'PATH') || '').split(windows ? ';' : ':')
    .map((entry) => entry.trim().replace(/^"(.*)"$/u, '$1'));
  if (windows) {
    const appData = envValue(env, 'APPDATA');
    const local = envValue(env, 'LOCALAPPDATA');
    if (appData) directories.push(join(appData, 'npm'));
    if (local) directories.push(join(local, 'Microsoft', 'WinGet', 'Links'));
  }
  for (const directory of new Set(directories.filter(isAbsolute))) {
    const file = join(directory, windows ? 'codex.exe' : 'codex');
    if (await isFile(file) && (windows || await access(file, constants.X_OK).then(() => true, () => false))) {
      return { file, prefixArgs: [] };
    }
    if (windows && await isFile(join(directory, 'codex.cmd'))) {
      // npm 的 Windows shim 由 cmd.exe 解释。直接通过 Node 调用其包入口，避免把搜索词交给 shell。
      const entry = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (await isFile(entry)) return { file: process.execPath, prefixArgs: [entry] };
    }
  }
  if (windows) {
    for (const location of await findDesktop(env)) {
      const file = join(location, 'app', 'resources', 'codex.exe');
      if (await isFile(file)) return { file, prefixArgs: [] };
    }
  }
  return { file: 'codex', prefixArgs: [] };
}
