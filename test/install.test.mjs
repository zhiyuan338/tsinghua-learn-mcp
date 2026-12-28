// 安装、更新和跟踪底层库的逻辑。不联网，不碰真实凭据库。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { checkProvenance, LIB, plan, updateArgs } from '../scripts/lib.mjs';
import { deviceName } from '../src/login.mjs';
import { registration, stableNode } from '../src/setup.mjs';
import { createStore } from '../src/store.mjs';
import { isNewer, latestVersion } from '../src/version.mjs';

function fakeKeyring(limit) {
  const items = new Map();
  class KeyringEntry {
    constructor(service, account) { this.key = `${service}/${account}`; }
    getPassword() { return items.get(this.key) ?? null; }
    setPassword(v) {
      if (v.length > limit) throw new Error('too long');
      items.set(this.key, v);
    }
    deletePassword() { return items.delete(this.key); }
  }
  return { items, KeyringEntry };
}

test('Windows 上过长的会话分段保存，改写和清除后不留残余', () => {
  const { items, KeyringEntry } = fakeKeyring(1280);
  const store = createStore({ partLength: 1000, KeyringEntry });
  const session = { jar: '甲'.repeat(900), csrf: 'x' };
  store.saveSession(session);
  assert.ok(items.size > 3);
  assert.deepEqual(store.loadSession(), session);
  store.saveSession({ csrf: 'y' });
  assert.equal(items.size, 1);
  store.saveSession(session);
  assert.equal(store.clear(), true);
  assert.equal(items.size, 0);
  assert.equal(store.loadLogin(), null);
});

test('设备名不超过统一认证的 50 字符上限', () => {
  assert.equal(deviceName('MacBook.local'), 'MacBook,tsinghua-learn-mcp');
  assert.ok(deviceName('很长的电脑名'.repeat(20)).length <= 50);
});

test('Homebrew 的 node 用不随版本变化的路径', () => {
  assert.equal(stableNode('/opt/homebrew/Cellar/node/26.1.0/bin/node', () => true), '/opt/homebrew/bin/node');
  assert.equal(stableNode('/opt/homebrew/Cellar/node@24/24.1.0/bin/node', () => false), '/opt/homebrew/Cellar/node@24/24.1.0/bin/node');
  assert.equal(stableNode('/usr/bin/node'), '/usr/bin/node');
  assert.match(registration().args[0], /cli\.mjs$/);
});

test('从发布页跳转地址读出最新版本，失败时不报错', async () => {
  const redirect = (location) => async () => ({ headers: new Headers({ location }) });
  assert.equal(await latestVersion(redirect('https://github.com/a/b/releases/tag/v1.20.3')), '1.20.3');
  assert.equal(await latestVersion(redirect('https://github.com/a/b/releases')), null);
  assert.equal(await latestVersion(async () => { throw new Error('offline'); }), null);
  assert.ok(isNewer('1.10.0', '1.9.9') && !isNewer('1.0.0', '1.0.0') && !isNewer('0.9.0', '1.0.0'));
});

test('同一大版本自动更新，大版本只提醒，忽略预发布版', () => {
  assert.deepEqual(plan('9.3.4', ['9.3.4', '9.10.0', '9.4.0', '9.11.0-beta.1', '10.1.0', '8.0.0']), {
    current: '9.3.4', compatible: '9.10.0', breaking: '10.1.0',
  });
  assert.deepEqual(plan('9.3.4', ['9.3.4']), { current: '9.3.4', compatible: '', breaking: '' });
});

test('直接依赖都写死版本，更新时底层库用指定版本、其余在兼容范围内升级', () => {
  const { dependencies } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const [name, range] of Object.entries(dependencies)) assert.match(range, /^\d+\.\d+\.\d+$/, name);
  assert.deepEqual(updateArgs({ zod: '4.1.0', [LIB]: '9.3.4' }, '9.4.0'), ['zod@^4.1.0', `${LIB}@9.4.0`]);
  assert.throws(() => updateArgs({}, '9.4.0; rm'), /版本号不对/);
});

test('来源不是 learnX 官方仓库，或包内容对不上时拒绝更新', () => {
  const make = (repository, sha512) => [{
    predicateType: 'https://slsa.dev/provenance/v1',
    bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify({
      subject: [{ digest: { sha512 } }],
      predicate: { buildDefinition: { externalParameters: { workflow: { repository } } } },
    })).toString('base64') } },
  }];
  const lib = { version: '9.9.9', integrity: `sha512-${Buffer.from('abcd', 'hex').toString('base64')}` };
  const official = 'https://github.com/robertying/thu-learn-lib';
  checkProvenance(make(official, 'abcd'), lib);
  assert.throws(() => checkProvenance(make('https://github.com/evil/thu-learn-lib', 'abcd'), lib), /不是/);
  assert.throws(() => checkProvenance(make(official, 'ffff'), lib), /不一致/);
  assert.throws(() => checkProvenance([], lib), /没有来源证明/);
});
