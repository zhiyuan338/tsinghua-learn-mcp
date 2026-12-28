#!/usr/bin/env node
const HELP = `用法：tsinghua-learn-mcp <命令>

  setup     登录，并注册到本机的 Claude Code 和 Codex
  login     登录，或改密码后重新登录
  logout    删除本机保存的登录信息
  update    更新到最新版
  version   显示版本

不带命令时作为 MCP 服务运行，由 AI 客户端启动。`;

const command = process.argv[2];
switch (command) {
  case undefined:
    if (process.stdin.isTTY) console.log(HELP);
    else await (await import('./server.mjs')).serve();
    break;
  case 'setup':
  case 'login':
  case 'logout':
    process.exitCode = await (await import('./login.mjs')).main(command);
    break;
  case 'update':
    process.exitCode = await (await import('./update.mjs')).update();
    break;
  case 'version':
  case '--version': {
    const { version, libraryVersion } = await import('./version.mjs');
    console.log(`tsinghua-learn-mcp ${version}（learnX 底层库 ${libraryVersion()}）`);
    break;
  }
  default:
    console.log(HELP);
    if (!['help', '--help', '-h'].includes(command)) process.exitCode = 1;
}
