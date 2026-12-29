// 包一层 learnX 的 @robertying/thu-learn-lib：取凭据、复用会话、失败后不反复发送密码。
import { createHash } from 'node:crypto';
import { FailReason, isRefusedLogin, Learn2018Helper } from '@robertying/thu-learn-lib';
import { CookieJar, cookieJarConfig } from '@robertying/thu-learn-lib/cookies';

/** 可以直接给用户看的错误 */
export class UserError extends Error {}

export const LOGIN_HINT = '请用户本人在终端运行 tsinghua-learn-mcp login 完成登录。不要在对话里索要密码。';
const UPDATE_HINT = '可能是学校改版。请运行 tsinghua-learn-mcp update 更新，重开会话后再试。';
const UNEXPECTED_WAIT_MS = 30 * 60_000;

export function explain(e) {
  if (e instanceof UserError) return e.message;
  switch (e?.reason) {
    case FailReason.NO_CREDENTIAL:
      return `还没有登录网络学堂。${LOGIN_HINT}`;
    case FailReason.BAD_CREDENTIAL:
      return `统一认证拒绝了保存的密码（可能改过密码）。${LOGIN_HINT}`;
    case FailReason.DEVICE_NOT_TRUSTED:
      return `本机不再是受信任设备，需要重新做二次认证。${LOGIN_HINT}`;
    case FailReason.UNEXPECTED_ID_RESPONSE:
      return `统一认证返回了无法识别的页面（维护、账号锁定或改版），30 分钟内不会自动重试。${UPDATE_HINT}`;
    case FailReason.NETWORK_ERROR:
      return '连不上清华服务器，请检查网络。';
    case FailReason.REQUEST_TIMEOUT:
      return '清华服务器响应超时，请稍后再试。';
    case FailReason.ERROR_REGISTRAR_AUTH:
      return '登录教务日历失败，课表暂时读不到，其他功能不受影响。';
    case undefined:
      return e instanceof Error ? e.message : String(e);
    default:
      // 只给原因，不带 extra：里面可能有服务器返回的页面内容
      return `网络学堂接口出错：${e.reason}。${UPDATE_HINT}`;
  }
}

/**
 * 教务日历把上午 9 点写成 "9:00"，底层库 9.3.4 只认 "09:00"，会丢掉开始时间。这里补上前面的 0。
 * 已提交修复：https://github.com/robertying/thu-learn-lib/pull/91 。底层库更新后这段不起作用，可以删除。
 */
export const padCalendarHours = (fetch) => async (input, init) => {
  const res = await fetch(input, init);
  if (!res.ok || !String(input?.url ?? input).includes('jxmh_out.do')) return res;
  const text = await res.text();
  const fixed = new Response(text.replace(/"(kssj|jssj)"(\s*:\s*)"(\d:\d\d)"/g, '"$1"$2"0$3"'), { status: res.status, headers: res.headers });
  Object.defineProperty(fixed, 'url', { value: res.url });
  return fixed;
};

const shouldBlock = (e) => isRefusedLogin(e) || e?.reason === FailReason.UNEXPECTED_ID_RESPONSE;
export const isLoginError = (e) => shouldBlock(e) || e?.reason === FailReason.NO_CREDENTIAL || e instanceof LoginChanged;
class LoginChanged extends UserError {}

function activeBlock(blocked) {
  return blocked && (blocked.reason !== FailReason.UNEXPECTED_ID_RESPONSE || Date.now() - blocked.at < UNEXPECTED_WAIT_MS);
}

const accountOf = (login) => createHash('sha256').update(String(login.username)).digest('hex').slice(0, 16);
const sameLogin = (login, identity) => !!login && login.savedAt === identity.savedAt && accountOf(login) === identity.account;

export function createClient({ store, Helper = Learn2018Helper }) {
  let current = null;
  const locked = store.locked ?? ((fn) => fn());

  function requireCurrent(identity) {
    const login = store.loadLogin();
    if (!login) throw { reason: FailReason.NO_CREDENTIAL };
    if (!sameLogin(login, identity)) throw new LoginChanged('登录账号或会话已更改，请重新发起操作。');
    return login;
  }

  function noteBlocked(e, identity) {
    if (!shouldBlock(e)) return;
    locked(() => {
      const login = store.loadLogin();
      if (!sameLogin(login, identity)) return;
      // 不延长仍有效的冷却。明确的拒绝优先于临时冷却，过期记录可被新失败替换。
      if (activeBlock(login.blocked) && (!isRefusedLogin(e) || isRefusedLogin(login.blocked))) return;
      store.saveLogin({ ...login, blocked: { reason: e.reason, at: Date.now() } });
    });
  }

  function connect() {
    const login = store.loadLogin();
    if (!login) {
      current = null;
      throw { reason: FailReason.NO_CREDENTIAL };
    }
    if (current && sameLogin(login, current.identity)) return current;
    const identity = { savedAt: login.savedAt, account: accountOf(login) };
    const session = store.loadSession();
    const reusable = session?.savedAt === identity.savedAt && (!session.account || session.account === identity.account) ? session : null;
    const config = cookieJarConfig(reusable ? CookieJar.deserializeSync(reusable.jar) : new CookieJar());
    const helper = new Helper({
      ...config,
      fetch: padCalendarHours(config.fetch),
      provider: () => {
        const latest = requireCurrent(identity);
        if (activeBlock(latest.blocked)) throw { reason: latest.blocked.reason };
        return latest;
      },
    });
    if (reusable) helper.setCSRFToken(reusable.csrf);
    // 只暴露本次请求的账号摘要和操作。旧请求不能取用新账号的密码或写入其记录。
    const scope = {
      ...identity,
      check: () => { requireCurrent(identity); },
      write: (fn) => locked(() => {
        requireCurrent(identity);
        return fn();
      }),
      noteBlocked: (e) => noteBlocked(e, identity),
    };
    current = { identity, scope, helper, jar: config.cookieJar, fetch: config.fetch, csrf: reusable?.csrf ?? '' };
    return current;
  }

  function noteSession(connection) {
    const csrf = connection.helper.getCSRFToken();
    if (!csrf || csrf === connection.csrf) return;
    locked(() => {
      const login = store.loadLogin();
      if (!sameLogin(login, connection.identity) || activeBlock(login.blocked)) return;
      if (login.blocked) {
        const { blocked: _, ...rest } = login;
        store.saveLogin(rest);
      }
      store.saveSession({ ...connection.identity, csrf, jar: connection.jar.serializeSync() });
      connection.csrf = csrf;
    });
  }

  return {
    async use(fn) {
      const connection = connect();
      let result;
      try {
        result = await fn(connection.helper, connection.fetch, connection.scope);
      } catch (e) {
        noteBlocked(e, connection.identity);
        throw e;
      }
      try {
        noteSession(connection);
      } catch {
        // 保存会话失败只影响复用，不能让一次已接受的提交变成失败。
      }
      return result;
    },
  };
}
