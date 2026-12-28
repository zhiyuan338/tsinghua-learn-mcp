// 跟踪 learnX 底层库，供 GitHub Actions 使用。
//   node scripts/lib.mjs status   比较当前版本与 npm 上的版本
//   node scripts/lib.mjs update <版本>   把底层库升到指定版本，其他直接依赖升到兼容的最新版
//   node scripts/lib.mjs verify   核对已锁定的版本确实由 learnX 作者的官方仓库构建
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LIB = '@robertying/thu-learn-lib';
const SOURCE = 'https://github.com/robertying/thu-learn-lib';
const STABLE = /^\d+\.\d+\.\d+$/;

const compare = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** 同一大版本内的最新版可以自动更新；更高的大版本可能改接口，需要人工处理 */
export function plan(current, versions) {
  const newer = versions.filter((v) => STABLE.test(v) && compare(v, current) > 0).sort(compare);
  const major = (v) => v.split('.')[0];
  const compatible = newer.filter((v) => major(v) === major(current)).at(-1) ?? '';
  const breaking = newer.filter((v) => major(v) !== major(current)).at(-1) ?? '';
  return { current, compatible, breaking };
}

/** package.json 写死版本，因为用户从网址安装时 npm 不看锁文件 */
export function updateArgs(dependencies, target) {
  if (!STABLE.test(target)) throw new Error(`版本号不对：${target}`);
  return Object.entries(dependencies).map(([name, version]) => (name === LIB ? `${name}@${target}` : `${name}@^${version}`));
}

/** 来源证明必须指向官方仓库，且对应的正是锁文件里的那个包 */
export function checkProvenance(attestations, { version, integrity }) {
  const sha512 = Buffer.from(integrity.replace(/^sha512-/, ''), 'base64').toString('hex');
  const slsa = attestations.find((a) => a.predicateType === 'https://slsa.dev/provenance/v1');
  if (!slsa) throw new Error(`${LIB}@${version} 没有来源证明`);
  const statement = JSON.parse(Buffer.from(slsa.bundle.dsseEnvelope.payload, 'base64').toString('utf8'));
  const repository = statement.predicate?.buildDefinition?.externalParameters?.workflow?.repository;
  if (repository !== SOURCE) throw new Error(`${LIB}@${version} 的构建来源是 ${repository}，不是 ${SOURCE}`);
  if (!statement.subject?.some((s) => s.digest?.sha512 === sha512)) throw new Error(`${LIB}@${version} 的来源证明与锁定的包不一致`);
}

async function getJson(url, tries = 3) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${url}：HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return getJson(url, tries - 1);
  }
}

const locked = () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const { version, integrity } = lock.packages[`node_modules/${LIB}`];
  return { version, integrity };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lib = locked();
  const encoded = LIB.replace('/', '%2f');
  if (process.argv[2] === 'status') {
    const { versions } = await getJson(`https://registry.npmjs.org/${encoded}`);
    const result = plan(lib.version, Object.keys(versions));
    console.log(result);
    const output = Object.entries(result).map(([k, v]) => `${k}=${v}\n`).join('');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
  } else if (process.argv[2] === 'update') {
    const { dependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const args = ['install', '--save-exact', '--ignore-scripts', ...updateArgs(dependencies, process.argv[3] ?? '')];
    process.exitCode = spawnSync('npm', args, { stdio: 'inherit' }).status ?? 1;
  } else if (process.argv[2] === 'verify') {
    const { attestations } = await getJson(`https://registry.npmjs.org/-/npm/v1/attestations/${encoded}@${lib.version}`);
    checkProvenance(attestations, lib);
    console.log(`${LIB}@${lib.version} 确由 ${SOURCE} 构建。`);
  } else {
    console.error('用法：node scripts/lib.mjs status|update <版本>|verify');
    process.exitCode = 1;
  }
}
