// 更新到最新发布版。每个发布版都带着当时测试过的 learnX 底层库。
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { run } from './setup.mjs';
import { isNewer, latestVersion, PACKAGE_URL, version } from './version.mjs';

export async function update() {
  const latest = await latestVersion();
  if (!latest) {
    console.error('查不到最新版本，请检查能否访问 GitHub。');
    return 1;
  }
  if (!isNewer(latest, version)) {
    console.log(`已是最新版本 ${version}。`);
    return 0;
  }
  const root = fileURLToPath(new URL('../', import.meta.url));
  const steps = existsSync(new URL('../.git', import.meta.url))
    ? [['git', ['pull', '--ff-only']], ['npm', ['ci']]]
    : [['npm', ['install', '--global', '--ignore-scripts', PACKAGE_URL]]];
  for (const [command, args] of steps) {
    if (run(command, args, { cwd: root, stdio: 'inherit' }).status !== 0) {
      console.error('更新失败，原因见上方输出。');
      return 1;
    }
  }
  console.log(`已从 ${version} 更新到 ${latest}。重开 AI 会话后生效。`);
  return 0;
}
