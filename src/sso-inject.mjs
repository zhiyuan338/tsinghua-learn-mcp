// 注入统一认证登录页的脚本。改写自 learnX 的 src/helpers/preval/sso.js，Copyright (c) 2026 Rui Ying。
// 本文件适用 learnX 的许可证（MIT 加一条使用者限制），全文见 THIRD_PARTY_LICENSES.md。
// 只在 id.tsinghua.edu.cn 上运行，作用有两个：
// 1. 提交登录表单时，把设备指纹换成本机的，并把账号、密码交给登录程序存入钥匙串；
// 2. 用户明确同意信任浏览器时，以同一指纹登记设备，保留用户自己的选择。
export function injectSSO({ fingerPrint, deviceName }) {
  if (location.protocol !== 'https:' || location.hostname !== 'id.tsinghua.edu.cn') return;

  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__url = String(url);
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (this.__url?.includes('/b/doubleAuth/personal/saveFinger') && typeof body === 'string') {
      const params = new URLSearchParams(body);
      if (params.get('radioVal') === '是') {
        params.set('fingerprint', fingerPrint);
        params.set('deviceName', deviceName);
        body = params.toString();
      }
    }
    return send.call(this, body);
  };

  const capture = (form) => {
    if (form?.id !== 'theform') return;
    const field = (name) => form.querySelector(`[name="${name}"]`);
    if (field('fingerPrint')) field('fingerPrint').value = fingerPrint;
    window.__thuLearnLogin({
      username: form.querySelector('#i_user')?.value ?? '',
      password: form.querySelector('#i_pass')?.value ?? '',
      fingerPrint,
      fingerGenPrint: field('fingerGenPrint')?.value ?? '',
      fingerGenPrint3: field('fingerGenPrint3')?.value ?? '',
    });
  };
  // jQuery 的 .submit() 最终调用原生 form.submit()，它不触发 submit 事件，所以两处都要接
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    capture(this);
    return nativeSubmit.call(this);
  };
  addEventListener('submit', (event) => capture(event.target), true);
}
