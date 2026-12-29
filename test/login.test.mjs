// 用无头 Chrome 跑登录页注入。所有请求都在本地应答，不联网；账号密码是假的。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SSO_LOGIN_URL } from '@robertying/thu-learn-lib';
import { chromium } from 'playwright-core';
import { captureLogin } from '../src/login.mjs';

const FORM = `<form id="theform" method="post" action="/do/off/ui/auth/login/check">
<input id="i_user" name="i_user"><input type="password" id="i_pass"><input type="hidden" id="sm2pass" name="i_pass">
<input type="checkbox" name="singleLogin"><input type="hidden" name="fingerPrint" value="page"><input type="hidden" name="fingerGenPrint">
<input type="hidden" name="fingerGenPrint3" value="g3"></form>
<button onclick="i_user.value='mock-user';i_pass.value='fake$&pw';sm2pass.value='ENC';theform.fingerGenPrint.value='g1';theform.submit()">登录</button>`;
const trustForm = (choice) => `<script>const x=new XMLHttpRequest();x.open('POST','/b/doubleAuth/personal/saveFinger');
x.onload=()=>location.replace('https://learn.tsinghua.edu.cn/f/j_spring_security_thauth_roaming_entry?ticket=T');
x.send('fingerprint=page&deviceName=page&radioVal=${encodeURIComponent(choice)}')</script>`;

async function launch(start = () => chromium.launch({ channel: 'chrome', headless: true }), required = process.env.THU_LEARN_REQUIRE_CHROME === '1') {
  try {
    return await start();
  } catch (error) {
    if (!required && error.message.includes("Chromium distribution 'chrome' is not found")) return null;
    throw error;
  }
}

test('只在本地确认没有 Chrome 时允许跳过，启动失败和要求 Chrome 的任务必须报错', async () => {
  const missing = async () => { throw new Error("Chromium distribution 'chrome' is not found"); };
  assert.equal(await launch(missing, false), null);
  await assert.rejects(launch(missing, true), /is not found/);
  await assert.rejects(launch(async () => { throw new Error('启动失败'); }, false), /启动失败/);
});

for (const choice of ['是', '否']) test(`保留信任设备选择“${choice}”，仅在同意时配置续期，ticket 不外流`, async (t) => {
  const browser = await launch();
  if (!browser) return t.skip('没有 Chrome');
  t.after(() => browser.close());
  const context = await browser.newContext();
  const posts = {};
  let learnHits = 0;
  await context.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'learn.tsinghua.edu.cn') learnHits++;
    if (request.method() === 'POST') posts[url.pathname] = new URLSearchParams(request.postData());
    const body = url.href === SSO_LOGIN_URL ? FORM : url.pathname.endsWith('/login/check') ? trustForm(choice) : '{}';
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
  });
  context.on('page', (page) => page.once('load', () => page.click('button')));

  const pending = captureLogin(context, 'a'.repeat(32));
  if (choice === '否') await assert.rejects(pending, /不信任本机.*没有保存/);
  else assert.deepEqual(await pending, { username: 'mock-user', password: 'fake$&pw', fingerPrint: 'a'.repeat(32), fingerGenPrint: 'g1', fingerGenPrint3: 'g3' });
  const check = posts['/do/off/ui/auth/login/check'];
  assert.equal(check.get('i_pass'), 'ENC');
  assert.equal(check.get('fingerPrint'), 'a'.repeat(32));
  assert.equal(check.has('singleLogin'), false);
  const finger = posts['/b/doubleAuth/personal/saveFinger'];
  assert.deepEqual([finger.get('fingerprint'), finger.get('radioVal')], [choice === '是' ? 'a'.repeat(32) : 'page', choice]);
  if (choice === '否') assert.equal(finger.get('deviceName'), 'page');
  assert.ok(finger.get('deviceName').length <= 50);
  assert.equal(learnHits, 0);
});

test('关掉窗口时明确报错', async (t) => {
  const browser = await launch();
  if (!browser) return t.skip('没有 Chrome');
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: FORM }));
  context.on('page', (page) => page.once('load', () => page.close()));
  await assert.rejects(captureLogin(context, 'b'.repeat(32)), /登录窗口已关闭/);
});
