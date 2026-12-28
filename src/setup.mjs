// 把服务注册到本机的 Claude Code 和 Codex。只调用它们自己的命令，不直接改配置文件。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = 'thu-learn';
const windows = process.platform === 'win32';

/** Homebrew 的 node 真实路径带版本号，升级后会失效，换成不变的链接 */
export function stableNode(path = process.execPath, exists = existsSync) {
  const link = /^(.*)\/Cellar\/node(?:@\d+)?\/[^/]+\/bin\/node$/.exec(path)?.[1];
  return link && exists(`${link}/bin/node`) ? `${link}/bin/node` : path;
}

export const registration = () => ({ command: stableNode(), args: [fileURLToPath(new URL('./cli.mjs', import.meta.url))] });

const quote = (a) => (windows && /[\s&()^]/.test(a) ? `"${a}"` : a);
export const run = (command, args, options = {}) =>
  spawnSync(windows ? quote(command) : command, windows ? args.map(quote) : args, { encoding: 'utf8', shell: windows, ...options });

/** 桌面版 Claude 自带的命令行程序，取版本最新的 */
function bundledClaude() {
  const root = join(homedir(), 'Library/Application Support/Claude/claude-code');
  if (process.platform !== 'darwin' || !existsSync(root)) return [];
  const order = new Intl.Collator('en', { numeric: true }).compare;
  return readdirSync(root)
    .filter((v) => /^\d/.test(v))
    .sort(order)
    .reverse()
    .flatMap((v) => readdirSync(join(root, v)).map((d) => join(root, v, d, 'claude.app/Contents/MacOS/claude')))
    .filter((p) => existsSync(p));
}

const CLIENTS = [
  { name: 'Claude Code', candidates: () => ['claude', ...bundledClaude()], add: ['mcp', 'add', '--scope', 'user', SERVER, '--'] },
  {
    name: 'Codex',
    candidates: () => ['codex', ...['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'].filter((p) => existsSync(p))],
    add: ['mcp', 'add', SERVER, '--'],
  },
];

export function register(log = console.log) {
  const { command, args } = registration();
  for (const client of CLIENTS) {
    const cli = client.candidates().find((c) => run(c, ['--version']).status === 0);
    if (!cli) {
      log(`· ${client.name}：没有找到，跳过。`);
    } else if (run(cli, ['mcp', 'get', SERVER]).status === 0) {
      log(`· ${client.name}：已注册过 ${SERVER}，保持不变。`);
    } else {
      const result = run(cli, [...client.add, command, ...args]);
      log(result.status === 0 ? `· ${client.name}：注册成功，新开会话后生效。` : `· ${client.name}：注册失败。${(result.stderr || '').trim().split('\n')[0]}`);
    }
  }
  log(`\n其他支持 MCP 的客户端，请加入这段配置：\n${JSON.stringify({ mcpServers: { [SERVER]: { command, args } } }, null, 2)}`);
}
