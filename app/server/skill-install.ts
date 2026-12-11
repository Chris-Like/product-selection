import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export async function installStudioSkill(host: 'codex' | 'workbuddy', root: string) {
  const hostDir = host === 'codex'
    ? process.env.CODEX_HOME || path.join(homedir(), '.codex')
    : path.join(homedir(), '.workbuddy');
  const skillsDir = path.join(hostDir, 'skills');
  const destination = path.join(skillsDir, 'auto-pick-studio');
  const exists = async () => lstat(destination).then(() => true, (error) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  if (await exists()) return { destination, installed: false };

  await mkdir(skillsDir, { recursive: true });
  const staging = await mkdtemp(path.join(hostDir, '.auto-pick-studio-'));
  const bundle = path.join(staging, 'skill');
  try {
    await cp(path.join(root, 'skills', 'auto-pick-studio'), bundle, { recursive: true });
    const manifest = path.join(bundle, 'SKILL.md');
    const instructions = await readFile(manifest, 'utf8');
    await writeFile(manifest, instructions.replace(
      '# 选品台（auto-pick-studio）',
      () => `# 选品台（auto-pick-studio）\n\n执行本 Skill 的项目命令时，将工作目录设为 \`${root}\`。相对路径从该目录解析。`,
    ));
    if (await exists()) return { destination, installed: false };
    try {
      await rename(bundle, destination);
    } catch (error) {
      if (await exists()) return { destination, installed: false };
      throw error;
    }
    return { destination, installed: true };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
