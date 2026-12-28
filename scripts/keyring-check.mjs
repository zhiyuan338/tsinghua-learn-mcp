// 在真实的系统凭据库里读写一次，用独立的条目名，不碰登录信息。主要确认 Windows 的长度限制处理正确。
import assert from 'node:assert/strict';
import { createStore } from '../src/store.mjs';

const store = createStore({ service: 'thu-learn-mcp-selftest' });
const session = { savedAt: 1, csrf: '令牌', jar: { cookies: Array.from({ length: 40 }, (_, i) => ({ key: `K${i}`, value: 'v'.repeat(100) })) } };
try {
  store.saveSession(session);
  assert.deepEqual(store.loadSession(), session);
  store.saveSession({ savedAt: 2 });
  assert.deepEqual(store.loadSession(), { savedAt: 2 });
} finally {
  store.clear();
}
assert.equal(store.loadSession(), null);
console.log(`${process.platform} 凭据库读写正常`);
