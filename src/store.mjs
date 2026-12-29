// 登录信息只存系统凭据库。跨进程写入仅用空目录做互斥，不往磁盘写凭据。
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Entry } from '@napi-rs/keyring';

const SERVICE = 'thu-learn-mcp';
// Windows 每条凭据最多 2560 字节（UTF-16 下 1280 个字符），会话 Cookie 可能超过，所以分段存
const PART_LENGTH = process.platform === 'win32' ? 1000 : Infinity;
const PARTS = /^parts:(\d+)(?::([\da-f-]+))?$/; // 兼容旧的 parts:N

/** 仅在同步检查和落盘期间持锁。异常退出留下的空目录两分钟后可回收。 */
export function withStoreLock(dir, action) {
  const start = Date.now();
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(dir, { mode: 0o700 });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() - start > 5000) throw new Error('本机登录信息正在更新，请稍后重试。');
      try {
        if (Date.now() - statSync(dir).mtimeMs > 120_000) rmdirSync(dir);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      Atomics.wait(pause, 0, 0, 20);
    }
  }
  try {
    return action();
  } finally {
    rmdirSync(dir);
  }
}

export function createStore({ service = SERVICE, partLength = PART_LENGTH, KeyringEntry = Entry } = {}) {
  const entry = (account) => new KeyringEntry(service, account);

  function parts(account, marker) {
    const match = PARTS.exec(marker ?? '');
    if (!match) return [];
    const prefix = match[2] ? `${account}.${match[2]}` : account;
    return Array.from({ length: Number(match[1]) }, (_, i) => entry(`${prefix}.${i}`));
  }

  function read(account) {
    let raw = entry(account).getPassword();
    if (!raw) return null;
    if (PARTS.test(raw)) {
      const values = parts(account, raw).map((part) => part.getPassword());
      if (values.some((v) => !v)) return null;
      raw = values.join('');
    }
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // 主条目始终指向完整的一批。日志仅记录新旧分段的编号和数量，
  // 即使进程中断，也可以根据主条目判断哪一批需要清除。
  function recover(account) {
    const pending = entry(`${account}.pending`);
    const journal = pending.getPassword();
    if (!journal) return;
    const active = entry(account).getPassword();
    for (const marker of journal.split('\n')) {
      if (marker !== active) for (const part of parts(account, marker)) part.deletePassword();
    }
    pending.deletePassword();
  }

  function remove(account) {
    recover(account);
    const main = entry(account);
    const raw = main.getPassword();
    for (const part of parts(account, raw)) part.deletePassword();
    // 旧版首次写入失败时没有主条目，只有连续的编号分段。
    if (partLength !== Infinity && !PARTS.test(raw)) {
      for (let i = 0; entry(`${account}.${i}`).getPassword(); i++) entry(`${account}.${i}`).deletePassword();
    }
    return main.deletePassword();
  }

  function write(account, value) {
    // 非 ASCII 字符转义，保证按字符数分段时字节数也不超限
    const raw = JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const main = entry(account);
    if (partLength === Infinity) return main.setPassword(raw);
    recover(account);
    const before = main.getPassword();
    const next = raw.length <= partLength ? raw : `parts:${Math.ceil(raw.length / partLength)}:${randomUUID()}`;
    const journal = [before, next].filter((v) => PARTS.test(v));
    if (!journal.length) return main.setPassword(raw);
    entry(`${account}.pending`).setPassword(journal.join('\n'));
    try {
      parts(account, next).forEach((part, i) => part.setPassword(raw.slice(i * partLength, (i + 1) * partLength)));
      main.setPassword(next);
    } finally {
      recover(account);
    }
  }

  return {
    // 组合操作（核对登录版本后写入、退出等）共用同一把锁。
    locked: (fn) => withStoreLock(join(homedir(), `.${service}.lock`), fn),
    loadLogin: () => read('login'),
    saveLogin: (login) => write('login', login),
    loadSession: () => read('session'),
    saveSession: (session) => write('session', session),
    clear() {
      let removed;
      try {
        removed = remove('login');
      } finally {
        removed = remove('session') || removed;
      }
      return removed;
    },
  };
}

export const keychainStore = createStore();
