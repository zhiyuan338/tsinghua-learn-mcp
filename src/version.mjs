// 版本信息与发布地址。
import { readFileSync } from 'node:fs';

export const REPO = 'zhiyuan338/tsinghua-learn-mcp';
export const NAME = 'tsinghua-learn-mcp';
/** 始终指向最新发布版的安装包 */
export const PACKAGE_URL = `https://github.com/${REPO}/releases/latest/download/${NAME}.tgz`;

const readVersion = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')).version;
export const version = readVersion('../package.json');
/** learnX 底层库的版本 */
export const libraryVersion = () => {
  // 作为依赖安装时，库可能被提升到上一层 node_modules，所以按模块解析去找
  const entry = import.meta.resolve('@robertying/thu-learn-lib');
  return JSON.parse(readFileSync(new URL('../package.json', entry), 'utf8')).version;
};

/** 最新发布版的版本号；查不到时返回 null。只读跳转地址，不带任何用户信息 */
export async function latestVersion(fetch = globalThis.fetch) {
  try {
    const res = await fetch(`https://github.com/${REPO}/releases/latest`, { redirect: 'manual', signal: AbortSignal.timeout(4000) });
    return /\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') ?? '')?.[1] ?? null;
  } catch {
    return null;
  }
}

export const isNewer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
