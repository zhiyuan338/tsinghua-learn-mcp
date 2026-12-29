// 用户本人登录：打开独立的浏览器窗口显示清华官方登录页，验证通过后把登录信息存入系统凭据库。
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ROAMING_ENTRY_URL, SSO_LOGIN_URL } from '@robertying/thu-learn-lib';
import { chromium } from 'playwright-core';
import { createClient, explain, UserError } from './client.mjs';
import { register } from './setup.mjs';
import { injectSSO } from './sso-inject.mjs';
import { keychainStore } from './store.mjs';
import { updatesFile } from './updates.mjs';

const ID_ORIGIN = 'https://id.tsinghua.edu.cn';
const LEARN_ORIGIN = 'https://learn.tsinghua.edu.cn';
const LOGIN_WAIT_MS = 15 * 60_000;
// 统一认证最多存 50 个字符，超出会登记失败；带上电脑名，多台设备时才分得清
export const deviceName = (host = hostname()) => `${host.replace(/\.local$/, '').slice(0, 30)},tsinghua-learn-mcp`;

/** 登录成功后统一认证会带着 ticket 跳到网络学堂 */
export const isRoamingUrl = (url) => {
  const https = url.href.replace(/^http:/, 'https:');
  return https.startsWith(ROAMING_ENTRY_URL) || (https.startsWith(`${LEARN_ORIGIN}/`) && url.searchParams.has('ticket'));
};

/** 在 context 里走完登录，返回静默登录需要的全部信息 */
export async function captureLogin(context, fingerPrint) {
  let captured = null;
  let declined = false;
  let finish;
  const roamed = new Promise((resolve) => (finish = resolve));

  await context.exposeBinding('__thuLearnLogin', ({ page, frame }, login) => {
    if (frame === page.mainFrame() && new URL(frame.url()).origin === ID_ORIGIN) captured = login;
  });
  await context.addInitScript(injectSSO, { fingerPrint, deviceName: deviceName() });
  context.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const url = new URL(request.url());
    if (url.origin === ID_ORIGIN && url.pathname.endsWith('/b/doubleAuth/personal/saveFinger')) {
      declined = new URLSearchParams(request.postData() ?? '').get('radioVal') === '否';
    }
  });
  await context.route(isRoamingUrl, async (route) => {
    // ticket 不在这里用掉：随后由程序自己登录一次，验证保存的信息确实能静默登录
    await route.abort();
    finish();
  });
  // 页面自己的提示框（如“信任浏览器数量已达到上限”）留给用户看和点
  context.on('dialog', (dialog) => console.log(`页面提示：${dialog.message()}`));

  const page = await context.newPage();
  const closed = new Promise((_, reject) => {
    page.on('close', () => reject(new UserError('登录窗口已关闭，没有保存任何信息。')));
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UserError('等待超过 15 分钟，请重新运行。')), LOGIN_WAIT_MS);
  });
  closed.catch(() => {});
  try {
    await page.goto(SSO_LOGIN_URL);
    await Promise.race([roamed, closed, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (declined) throw new UserError('你选择了不信任本机，无法配置自动续期。本次登录信息没有保存。');
  if (!captured?.username || !captured.password) {
    throw new UserError('没有读到账号密码。请用“账号密码”方式登录，不要用扫码或无密码登录。');
  }
  return captured;
}

/** 依次尝试本机已装的 Chrome 和 Edge；其他 Chromium 浏览器用 THU_LEARN_BROWSER 指定 */
async function launchBrowser() {
  const custom = process.env.THU_LEARN_BROWSER;
  const attempts = custom ? [{ executablePath: custom }] : [{ channel: 'chrome' }, { channel: 'msedge' }];
  let error;
  for (const attempt of attempts) {
    try {
      return await chromium.launch({ ...attempt, headless: false });
    } catch (e) {
      error ??= e;
    }
  }
  throw new UserError(
    `打不开浏览器：${error.message.split('\n')[0]}\n需要桌面环境和 Chrome 或 Edge；用其他 Chromium 浏览器时，把程序路径设为环境变量 THU_LEARN_BROWSER。`,
  );
}

async function login() {
  // 沿用旧指纹，免得每次重新登录都多占一个受信任设备名额
  const fingerPrint = keychainStore.loadLogin()?.fingerPrint ?? randomUUID().replaceAll('-', '');
  console.log(`即将打开浏览器，显示清华统一身份认证页面（${ID_ORIGIN}）。

  · 请选“账号密码”方式登录，并完成二次认证。
  · 账号密码会存进系统凭据库，用于自动续期，不会写入文件，也不会发给 AI。
  · 自动续期需要信任本机。你可以拒绝，本次登录信息将不会保存。
  · 同意后设备名为“${deviceName()}”，可随时在 id.tsinghua.edu.cn 删除。
`);

  const browser = await launchBrowser();
  let captured;
  try {
    captured = await captureLogin(await browser.newContext({ viewport: null }), fingerPrint);
  } finally {
    await browser.close().catch(() => {});
  }

  console.log('正在验证能否自动登录……');
  // 先在内存里试，成功了才写凭据库
  const memory = { login: { ...captured, savedAt: Date.now() }, session: null };
  const client = createClient({
    store: {
      loadLogin: () => memory.login,
      saveLogin: (v) => (memory.login = v),
      loadSession: () => memory.session,
      saveSession: (v) => (memory.session = v),
    },
  });
  const user = await client.use((h) => h.getUserInfo());
  keychainStore.locked(() => {
    keychainStore.saveLogin(memory.login);
    if (memory.session) keychainStore.saveSession(memory.session);
  });
  console.log(`\n登录成功：${user.name}。现在可以直接向 AI 问网络学堂的事了。`);
}

export function logout(store, updates) {
  return store.locked(() => {
    try {
      return store.clear();
    } finally {
      updates.clear();
    }
  });
}

/** 命令行入口，返回退出码 */
export async function main(command) {
  try {
    if (command === 'logout') {
      console.log(logout(keychainStore, updatesFile()) ? '已删除本机保存的登录信息。' : '本机没有保存登录信息。');
      console.log(`如需一并取消受信任设备，请到 ${ID_ORIGIN} 删除“${deviceName()}”。`);
    } else if (command === 'setup') {
      if (keychainStore.loadLogin()) console.log('本机已经登录过，跳过登录。');
      else await login();
      console.log('\n正在注册到 AI 客户端……');
      register();
    } else {
      await login();
    }
    return 0;
  } catch (e) {
    console.error(`\n没有完成：${explain(e)}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.includes('--logout') ? 'logout' : 'login');
}
