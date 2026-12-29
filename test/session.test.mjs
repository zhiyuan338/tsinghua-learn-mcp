// 用真正的 thu-learn-lib 配模拟的清华服务器，验证登录、续期和拒绝后的行为。不联网。
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import { FailReason } from '@robertying/thu-learn-lib';
import { createClient } from '../src/client.mjs';

// 登录页上的 SM2 公钥（未压缩点），测试时临时生成
const KEY = generateKeyPairSync('ec', { namedCurve: 'SM2' }).publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
const FORM = `<form id="theform" action="/do/off/ui/auth/login/check"><input id="i_pass"><div id="sm2publicKey">${KEY}</div></form>`;
const TICKET = '<a href="https://learn.tsinghua.edu.cn/f/j_spring_security_thauth_roaming_entry?ticket=T">跳转</a>';
const realFetch = globalThis.fetch;
let server;

beforeEach(() => {
  server = { logins: 0, valid: null, answer: TICKET, hosts: new Set(), bodies: [] };
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    server.hosts.add(url.hostname);
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    const html = (body, headers = {}, status = 200) => {
      const res = new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } });
      Object.defineProperty(res, 'url', { value: url.href });
      return res;
    };
    if (url.hostname === 'id.tsinghua.edu.cn') {
      if (!url.pathname.endsWith('/login/check')) return html(FORM);
      server.logins++;
      server.bodies.push(Object.fromEntries(init.body.entries()));
      return html(server.answer);
    }
    if (url.pathname.includes('roaming_entry')) {
      server.valid = `S${server.logins}`;
      return html('ok', { 'set-cookie': `JSESSIONID=${server.valid}; Path=/` });
    }
    if (!server.valid || !cookie.includes(`JSESSIONID=${server.valid}`)) return html('', {}, 403);
    if (url.pathname.endsWith('/tjzy')) {
      server.form = init.body;
      return html('{"result":"success"}', { 'content-type': 'application/json' });
    }
    return html(`<a href="/x?a=1&_csrf=token-${server.valid}">x</a><a class="user-log">测试同学</a>`);
  };
});
afterEach(() => (globalThis.fetch = realFetch));

const makeStore = () => {
  const data = { login: { username: 'u', password: 'SECRET-PW', fingerPrint: 'f'.repeat(32), savedAt: 1 }, session: null };
  return { data, loadLogin: () => data.login, saveLogin: (v) => (data.login = v), loadSession: () => data.session, saveSession: (v) => (data.session = v) };
};
const twice = (h) => Promise.all([h.getUserInfo(), h.getUserInfo()]);

test('并发请求只登录一次，会话存下后新进程不再登录，过期后自动续期', async () => {
  const store = makeStore();
  assert.equal((await createClient({ store }).use(twice))[0].name, '测试同学');
  assert.equal(server.logins, 1);
  assert.equal(store.data.session.csrf, 'token-S1');

  const next = createClient({ store });
  await next.use(twice);
  assert.equal(server.logins, 1);

  server.valid = 'expired';
  await next.use(twice);
  assert.equal(server.logins, 2);
  assert.equal(store.data.session.csrf, 'token-S2');
});

test('真库按网页的表单格式提交作业', async () => {
  const attachment = { filename: '作业1.pdf', content: new Blob(['内容']) };
  await createClient({ store: makeStore() }).use((h) => h.submitHomework('X1', { content: '<p>a</p>', attachment }));
  assert.deepEqual(['xszyid', 'zynr', 'isDeleted'].map((k) => server.form.get(k)), ['X1', '<p>a</p>', '0']);
  assert.equal(server.form.get('fileupload').name, '作业1.pdf');
  assert.equal(await server.form.get('fileupload').text(), '内容');
});

test('密码只以密文发往统一认证，且只访问清华两个站点', async () => {
  await createClient({ store: makeStore() }).use((h) => h.getUserInfo());
  assert.deepEqual([...server.hosts].sort(), ['id.tsinghua.edu.cn', 'learn.tsinghua.edu.cn']);
  assert.ok(!JSON.stringify(server.bodies).includes('SECRET-PW'));
});

for (const [name, answer, reason] of [
  ['密码错误', FORM, FailReason.BAD_CREDENTIAL],
  ['设备不受信任', '<script src="/v2/dist/doubleauth/x.js"></script>二次认证', FailReason.DEVICE_NOT_TRUSTED],
  ['无法识别的页面', '系统维护', FailReason.UNEXPECTED_ID_RESPONSE],
]) {
  test(`${name}：只发送一次密码，重试和新进程都不再发送`, async () => {
    const store = makeStore();
    server.answer = answer;
    const client = createClient({ store });
    for (const c of [client, client, createClient({ store })]) {
      await assert.rejects(c.use(twice), (e) => e.reason === reason);
    }
    assert.equal(server.logins, 1);
    assert.equal(store.data.login.blocked.reason, reason);
  });
}

test('无法识别的页面 30 分钟后允许再试，成功后解除限制', async () => {
  const store = makeStore();
  store.data.login.blocked = { reason: FailReason.UNEXPECTED_ID_RESPONSE, at: Date.now() - 31 * 60_000 };
  await createClient({ store }).use((h) => h.getUserInfo());
  assert.equal(store.data.login.blocked, undefined);
});

for (const [label, answer, expected] of [
  ['再次遇到维护页面', '维护中', FailReason.UNEXPECTED_ID_RESPONSE],
  ['密码被拒', FORM, FailReason.BAD_CREDENTIAL],
  ['设备不再受信任', '二次认证', FailReason.DEVICE_NOT_TRUSTED],
]) {
  test(`临时冷却过期后${label}，再次阻断后续请求和新进程`, async () => {
    const store = makeStore();
    const old = Date.now() - 31 * 60_000;
    store.data.login.blocked = { reason: FailReason.UNEXPECTED_ID_RESPONSE, at: old };
    server.answer = answer;
    const first = createClient({ store });
    for (const client of [first, first, createClient({ store })]) {
      await assert.rejects(client.use(twice), (e) => e.reason === expected);
    }
    assert.equal(server.logins, 1);
    assert.equal(store.data.login.blocked.reason, expected);
    assert.ok(store.data.login.blocked.at > old);
  });
}

test('旧请求不会使用新账号登录，也不能写入新账号的本地记录', async () => {
  const store = makeStore();
  const client = createClient({ store });
  await assert.rejects(client.use(async (h, _fetch, scope) => {
    store.data.login = { ...store.data.login, username: 'another', savedAt: 2 };
    assert.throws(() => scope.write(() => assert.fail('不该写入')), /已更改/);
    await h.getUserInfo();
  }), /已更改/);
  assert.equal(server.logins, 0);
  assert.equal(store.data.session, null);
  await client.use(twice);
  assert.equal(store.data.session.savedAt, 2);
});

test('请求完成前退出或重新登录，旧会话不会写回', async () => {
  for (const logout of [true, false]) {
    const store = makeStore();
    await createClient({ store }).use(async (h) => {
      await h.getUserInfo();
      store.data.login = logout ? null : { ...store.data.login, savedAt: 2 };
      store.data.session = null;
    });
    assert.equal(store.data.session, null);
  }
});
