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
<button onclick="i_user.value='2026000000';i_pass.value='fake$&pw';sm2pass.value='ENC';theform.fingerGenPrint.value='g1';theform.submit()">登录</button>`;
const TRUST = `<script>const x=new XMLHttpRequest();x.open('POST','/b/doubleAuth/personal/saveFinger');
x.onload=()=>location.replace('https://learn.tsinghua.edu.cn/f/j_spring_security_thauth_roaming_entry?ticket=T');
x.send('fingerprint=page&deviceName=page&radioVal=%E5%90%A6')</script>`;

const launch = () => chromium.launch({ channel: 'chrome', headless: true }).catch(() => null);

test('读到账号密码，指纹一致并登记为受信任设备，ticket 不外流', async (t) => {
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
    const body = url.href === SSO_LOGIN_URL ? FORM : url.pathname.endsWith('/login/check') ? TRUST : '{}';
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
  });
  context.on('page', (page) => page.once('load', () => page.click('button')));

  const login = await captureLogin(context, 'a'.repeat(32));
  assert.deepEqual(login, { username: '2026000000', password: 'fake$&pw', fingerPrint: 'a'.repeat(32), fingerGenPrint: 'g1', fingerGenPrint3: 'g3' });
  const check = posts['/do/off/ui/auth/login/check'];
  assert.equal(check.get('i_pass'), 'ENC');
  assert.equal(check.get('fingerPrint'), 'a'.repeat(32));
  assert.equal(check.get('singleLogin'), 'on');
  const finger = posts['/b/doubleAuth/personal/saveFinger'];
  assert.deepEqual([finger.get('fingerprint'), finger.get('radioVal')], ['a'.repeat(32), '是']);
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
