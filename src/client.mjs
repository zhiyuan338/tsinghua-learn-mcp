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

function checkBlocked({ blocked }) {
  if (!blocked) return;
  if (blocked.reason === FailReason.UNEXPECTED_ID_RESPONSE && Date.now() - blocked.at > UNEXPECTED_WAIT_MS) return;
  throw { reason: blocked.reason };
}

export function createClient({ store, Helper = Learn2018Helper }) {
  let current = null; // { savedAt, helper, jar, fetch, csrf }

  function connect() {
    const login = store.loadLogin();
    if (!login) throw { reason: FailReason.NO_CREDENTIAL };
    // 用户重新登录后 savedAt 会变，常驻的服务据此换用新凭据
    if (current?.savedAt === login.savedAt) return current;

    const session = store.loadSession();
    const reusable = session?.savedAt === login.savedAt ? session : null;
    const config = cookieJarConfig(reusable ? CookieJar.deserializeSync(reusable.jar) : new CookieJar());
    const helper = new Helper({
      ...config,
      fetch: padCalendarHours(config.fetch),
      provider: () => {
        const latest = store.loadLogin();
        if (!latest) throw { reason: FailReason.NO_CREDENTIAL };
        checkBlocked(latest);
        return latest;
      },
    });
    if (reusable) helper.setCSRFToken(reusable.csrf);
    current = { savedAt: login.savedAt, helper, jar: config.cookieJar, fetch: config.fetch, csrf: reusable?.csrf ?? '' };
    return current;
  }

  function noteBlocked(e, savedAt) {
    if (!isRefusedLogin(e) && e?.reason !== FailReason.UNEXPECTED_ID_RESPONSE) return;
    const login = store.loadLogin();
    // 记进钥匙串，这样新开的 Claude Code 会话也不会再拿同一个密码去试
    if (login?.savedAt === savedAt && !login.blocked) {
      store.saveLogin({ ...login, blocked: { reason: e.reason, at: Date.now() } });
    }
  }

  function noteSession(connection) {
    const csrf = connection.helper.getCSRFToken();
    if (!csrf || csrf === connection.csrf) return;
    connection.csrf = csrf;
    try {
      store.saveSession({ savedAt: connection.savedAt, csrf, jar: connection.jar.serializeSync() });
    } catch {
      // 存不下会话只会让新进程多登录一次，不该让已经成功的查询失败
    }
    const login = store.loadLogin();
    if (login?.blocked && login.savedAt === connection.savedAt) {
      const { blocked: _, ...rest } = login;
      store.saveLogin(rest);
    }
  }

  return {
    /** 区分本机不同账号的代号（学号的摘要） */
    account: () => createHash('sha256').update(String(store.loadLogin()?.username)).digest('hex').slice(0, 16),
    /** 用已登录的 helper 执行 fn(helper, fetch) */
    async use(fn) {
      const connection = connect();
      try {
        const result = await fn(connection.helper, connection.fetch);
        noteSession(connection);
        return result;
      } catch (e) {
        noteBlocked(e, connection.savedAt);
        throw e;
      }
    },
  };
}
