// 登录信息只存系统凭据库（macOS 钥匙串、Windows 凭据管理器、Linux Secret Service），不写文件、不打印。
import { Entry } from '@napi-rs/keyring';

const SERVICE = 'thu-learn-mcp';
// Windows 每条凭据最多 2560 字节（UTF-16 下 1280 个字符），会话 Cookie 可能超过，所以分段存
const PART_LENGTH = process.platform === 'win32' ? 1000 : Infinity;
const PARTS = /^parts:(\d+)$/;

export function createStore({ service = SERVICE, partLength = PART_LENGTH, KeyringEntry = Entry } = {}) {
  const entry = (account) => new KeyringEntry(service, account);
  const partCount = (raw) => Number(PARTS.exec(raw ?? '')?.[1] ?? 0);

  function read(account) {
    let raw = entry(account).getPassword();
    const count = partCount(raw);
    if (count) raw = Array.from({ length: count }, (_, i) => entry(`${account}.${i}`).getPassword() ?? '').join('');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function remove(account) {
    const raw = entry(account).getPassword();
    if (!raw) return false;
    for (let i = 0; i < partCount(raw); i++) {
      if (entry(`${account}.${i}`).getPassword()) entry(`${account}.${i}`).deletePassword();
    }
    return entry(account).deletePassword();
  }

  function write(account, value) {
    // 非 ASCII 字符转义，保证按字符数分段时字节数也不超限
    const raw = JSON.stringify(value).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const before = partCount(entry(account).getPassword());
    if (before) remove(account);
    if (raw.length <= partLength) return entry(account).setPassword(raw);
    const count = Math.ceil(raw.length / partLength);
    for (let i = 0; i < count; i++) entry(`${account}.${i}`).setPassword(raw.slice(i * partLength, (i + 1) * partLength));
    entry(account).setPassword(`parts:${count}`);
  }

  return {
    // { username, password, fingerPrint, fingerGenPrint, fingerGenPrint3, savedAt, blocked? }
    loadLogin: () => read('login'),
    saveLogin: (login) => write('login', login),
    // { savedAt, csrf, jar }：复用会话，少向统一认证发登录请求
    loadSession: () => read('session'),
    saveSession: (session) => write('session', session),
    clear: () => [remove('login'), remove('session')].some(Boolean),
  };
}

export const keychainStore = createStore();
