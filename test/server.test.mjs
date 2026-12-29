import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { FailReason, Learn2018Helper, sendDownload } from '@robertying/thu-learn-lib';
import { createClient } from '../src/client.mjs';
import { createServer, downloadTo, htmlToText, safeName } from '../src/server.mjs';
import { TemporaryStore } from '../src/temporary.mjs';
import { updatesFile } from '../src/updates.mjs';

const baseTime = Date.now();
const inHours = (h) => new Date(baseTime + h * 3_600_000).toISOString();
const hw = (id, title, hours, extra = {}) => ({ id, title, deadline: inHours(hours), submitted: false, graded: false, submissionType: 2, ...extra });

const calls = { constructed: 0, logins: 0 };
let failWith = null;
let site; // 模拟网络学堂上已交的内容
beforeEach(() => { site = { sent: [], done: {}, error: null, h1: {} }; });

class FakeHelper {
  #csrf = '';
  constructor(config) {
    calls.constructed++;
    this.config = config;
  }
  getCSRFToken() { return this.#csrf; }
  setCSRFToken(t) { this.#csrf = t; }
  #pending = null;
  // 与真库一致：并发请求共用一次登录（真库的行为由 session.test.mjs 验证）
  #session() {
    if (this.#csrf) return Promise.resolve();
    return (this.#pending ??= this.#login().finally(() => (this.#pending = null)));
  }
  async #login() {
    await this.config.provider();
    calls.logins++;
    if (failWith) throw { reason: failWith, extra: '<html>服务器页面</html>' };
    this.#csrf = `csrf-${calls.logins}`;
  }
  async getUserInfo() { await this.#session(); return { name: '测试同学', department: '测试系' }; }
  async getCurrentSemester() { await this.#session(); return { id: '2026-2027-1' }; }
  async getCourseList() {
    return [
      { id: 'c1', name: '抽象代数', courseNumber: '100', teacherName: '甲' },
      { id: 'c2', name: '统计推断', courseNumber: '200', teacherName: '乙' },
      { id: 'c3', name: '坏掉的课', courseNumber: '300', teacherName: '丙' },
    ];
  }
  async getHomeworkList(id) {
    if (id === 'c2' && site.authError) throw { reason: site.authError };
    if (id === 'c3') throw { reason: FailReason.INVALID_RESPONSE };
    return id === 'c1'
      ? [hw('h1', '晚交的', 72, { ...site.h1, ...(site.done.h1 && { submitted: true, submitTime: site.done.h1.time }) }),
         hw('h7', '线下', 9, { submissionType: 0 }), hw('h2', '快到期', 5), hw('h3', '过期', -5), hw('h4', '可补交', -5, { lateSubmissionDeadline: inHours(20) })]
      : [hw('h5', '已交', 9, { submitted: true }), hw('h6', '已批', -9, { submitted: true, graded: true, grade: 95 })];
  }
  async submitHomework(id, options) {
    if (site.error) throw site.error;
    site.sent.push({ id, ...options });
    const old = site.done[id];
    if (site.ignore) return;
    const attachment = options.attachment;
    site.done[id] = {
      time: inHours(site.sent.length / 3600), content: options.content, file: attachment?.filename ?? old?.file,
      fileId: attachment ? `new-${site.sent.length}` : old?.fileId,
      size: attachment ? `${attachment.content.size}B` : old?.size,
      ...site.readBack,
    };
    if (site.rejectReadBack) site.authError = FailReason.BAD_CREDENTIAL;
  }
  async getHomeworkDetail({ id }) {
    await site.hold?.();
    const mine = site.done[id];
    return { submittedContent: mine?.content, submittedAttachment: mine?.file && { name: mine.file, size: mine.size, id: mine.fileId }, description: '<p>第一题&nbsp;证明 a&lt;b</p>', attachment: { name: '../题目.txt', size: '1K', downloadUrl: 'u' } };
  }
  async getNotificationList(id) {
    return id === 'c1' ? [{ id: 'n1', title: '停课', content: '<p>下周<b>停课</b></p>', hasRead: false, publishTime: inHours(-1), publisher: '甲' }] : [];
  }
  async getFileList() { site.readFiles = true; return []; }
  async getCalendar(start, end, { graduate }) { return { events: graduate ? [{ courseName: '讨论班', start: '2026-12-30T09:50:00+08:00', end: '2026-12-30T11:25:00+08:00' }] : [], failedRanges: [] }; }
  download(url, transport) { return sendDownload(transport, { url: 'data:text/plain,hello', headers: {} }); }
}

const memoryStore = () => {
  const data = { login: { username: 'u', password: 'SECRET-PW', fingerPrint: 'f', savedAt: 1 }, session: null };
  return {
    data,
    loadLogin: () => data.login,
    saveLogin: (v) => (data.login = v),
    loadSession: () => data.session,
    saveSession: (v) => (data.session = v),
  };
};

async function connect(store = memoryStore(), latest = async () => null) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'test', version: '0' });
  await Promise.all([createServer(createClient({ store, Helper: FakeHelper }), { latest, updates: updatesFile(join(dir, 'state')) }).connect(a), mcp.connect(b)]);
  const call = async (name, args = {}) => {
    const r = await mcp.callTool({ name, arguments: args });
    const text = r.content[0].text;
    return { isError: !!r.isError, text, data: r.isError ? null : JSON.parse(text) };
  };
  return { mcp, call, store };
}

let dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'thu-learn-test-'));
  process.env.THU_LEARN_DIR = dir;
});
after(() => rm(dir, { recursive: true, force: true }));

test('底层库仍提供用到的全部方法', () => {
  const used = ['getCSRFToken', 'setCSRFToken', 'getUserInfo', 'getCurrentSemester', 'getSemesterIdList', 'getCourseList', 'getHomeworkList',
    'getHomeworkDetail', 'getNotificationList', 'getNotificationAttachment', 'getFileList', 'getCalendar', 'download', 'submitHomework'];
  for (const name of used) assert.equal(typeof Learn2018Helper.prototype[name], 'function', name);
});

test('下载、取消预览和正式提交的工具标记', async () => {
  const { mcp } = await connect();
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['cancel_submission', 'download', 'get_homework', 'get_notice', 'get_schedule', 'learn_status',
    'list_courses', 'list_files', 'list_homework', 'list_notices', 'list_semesters', 'list_updates', 'preview_submission', 'search', 'submit_homework']);
  for (const t of tools) assert.equal(t.annotations.readOnlyHint, !['cancel_submission', 'download', 'submit_homework'].includes(t.name));
  assert.equal(tools.find((t) => t.name === 'cancel_submission').annotations.openWorldHint, false);
  assert.equal(tools.find((t) => t.name === 'submit_homework').annotations.destructiveHint, true);
});

test('作业按状态筛选、按截止时间排序，个别课程失败不影响其余', async () => {
  const { call } = await connect();
  const { data } = await call('list_homework');
  assert.deepEqual(data.items.map((h) => h.id), ['h4', 'h2', 'h7', 'h1']);
  assert.deepEqual(data.failedCourses, ['坏掉的课']);
  assert.deepEqual((await call('list_homework', { state: 'overdue' })).data.items.map((h) => h.id), ['h3']);
  assert.equal((await call('list_homework', { state: 'graded', course: '统计' })).data.items[0].grade, 95);
});

test('课程名写错时列出可选课程', async () => {
  const { call } = await connect();
  const r = await call('list_notices', { course: '不存在' });
  assert.ok(r.isError && r.text.includes('抽象代数'));
});

test('正文转成文本，公告带未读标记', async () => {
  const { call } = await connect();
  assert.equal((await call('get_homework', { id: 'h1' })).data.description, '第一题 证明 a<b');
  const { data } = await call('list_notices', { course: '抽象代数', unread_only: true });
  assert.equal(data.items[0].preview, '下周停课');
});

test('下载留在目标目录内，重复下载不产生副本，也不留临时文件', async () => {
  const { call } = await connect();
  const first = (await call('download', { kind: 'homework', id: 'h1' })).data.files[0];
  assert.ok(first.path.startsWith(join(dir, '抽象代数', '作业')), first.path);
  assert.equal(await readFile(first.path, 'utf8'), 'hello');
  const second = (await call('download', { kind: 'homework', id: 'h1' })).data.files[0];
  assert.deepEqual([second.path, second.saved], [first.path, false]);
  assert.equal((await readdir(join(dir, '抽象代数', '作业', '晚交的'))).length, 1);
});

test('交作业：预览不提交，确认码只能用一次，重交时保留没改的文字', async () => {
  Object.assign(site, { sent: [], done: {}, error: null });
  const { call } = await connect();
  const file = join(dir, '作业1.pdf');
  await writeFile(file, 'v1');
  const preview = (await call('preview_submission', { id: 'h1', file, text: 'a<b' })).data;
  assert.equal(site.sent.length, 0);
  assert.ok(preview.confirm.includes('抽象代数｜晚交的｜作业1.pdf'));
  assert.ok((await call('submit_homework', { confirm: '随便写的' })).isError);
  const done = await call('submit_homework', { confirm: preview.confirm });
  assert.deepEqual([done.data.verified, done.data.file], [true, '作业1.pdf']);
  assert.equal(site.sent[0].content, '<p>a&lt;b</p>');
  assert.equal(await site.sent[0].attachment.content.text(), 'v1');
  assert.ok((await call('submit_homework', { confirm: preview.confirm })).isError);
  assert.equal(site.sent.length, 1);

  const again = (await call('preview_submission', { id: 'h1', file })).data;
  assert.ok(again.warnings.some((w) => w.includes('覆盖')) && again.current.file === '作业1.pdf');
  await call('submit_homework', { confirm: again.confirm });
  assert.equal(site.sent[1].content, '<p>a&lt;b</p>');

  assert.match((await call('preview_submission', { id: 'h1', text: '只改文字' })).data.willSend.file, /保留 作业1\.pdf/);
  site.ignore = true; // 学校说成功，其实没存下
  const lost = (await call('submit_homework', { confirm: (await call('preview_submission', { id: 'h1', file })).data.confirm })).data;
  site.ignore = false;
  assert.ok(!lost.verified && lost.note.includes('网页上确认'));
});

test('交作业：提交前取消操作就不再提交', async () => {
  Object.assign(site, { sent: [], done: {}, error: null });
  const { mcp, call } = await connect();
  const { confirm } = (await call('preview_submission', { id: 'h1', text: '答案' })).data;
  let release;
  const held = new Promise((reached) => {
    site.hold = () => new Promise((r) => { release = r; reached(); });
  });
  const stop = new AbortController();
  const pending = mcp.callTool({ name: 'submit_homework', arguments: { confirm } }, undefined, { signal: stop.signal });
  await held;
  site.hold = null;
  stop.abort();
  await assert.rejects(pending);
  release();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(site.sent.length, 0);
});

test('交作业：文件变了、线下、过期、没有内容时都不提交', async () => {
  Object.assign(site, { sent: [], done: {}, error: null });
  const { call } = await connect();
  const file = join(dir, '作业2.pdf');
  await writeFile(file, 'v1');
  const { confirm } = (await call('preview_submission', { id: 'h1', file })).data;
  await writeFile(file, 'v2');
  assert.match((await call('submit_homework', { confirm })).text, /有变化/);
  for (const [args, why] of [[{ id: 'h7', file }, /线下/], [{ id: 'h3', file }, /截止/], [{ id: 'h1' }, /没有要交/], [{ id: 'h1', text: ' ' }, /没有要交/],
    [{ id: 'h1', file: '作业2.pdf' }, /完整路径/], [{ id: 'h1', file: join(dir, '没有.pdf') }, /找不到/]]) {
    assert.match((await call('preview_submission', args)).text, why);
  }
  assert.equal(site.sent.length, 0);
});

test('交作业：预览要求先在对话里问用户；出错时说明是否交上', async () => {
  Object.assign(site, { sent: [], done: {}, error: null });
  const { mcp, call } = await connect();
  assert.match(mcp.getInstructions(), /在对话里问一次是否提交/);
  const preview = async () => (await call('preview_submission', { id: 'h1', text: '答案' })).data;
  assert.match((await preview()).next, /还没有提交.*在对话里问/);
  site.error = { reason: FailReason.OPERATION_FAILED, extra: { msg: '已截止' } };
  assert.match((await call('submit_homework', { confirm: (await preview()).confirm })).text, /没有接受.*已截止/);
  site.error = { reason: FailReason.REQUEST_TIMEOUT };
  assert.match((await call('submit_homework', { confirm: (await preview()).confirm })).text, /不确定/);
  site.error = null;
  assert.equal((await call('submit_homework', { confirm: (await preview()).confirm })).data.verified, true);
});

test('课表省略身份时先查本科再查研究生', async () => {
  const { call } = await connect();
  const { data } = await call('get_schedule', { start: '2026-12-28', end: '2027-01-03' });
  const day = data.days.find((d) => d.date === '2026-12-30');
  assert.deepEqual([day.weekday, day.classes[0].time, day.classes[0].name], ['周三', '09:50-11:25', '讨论班']);
});

test('会话跨进程复用，用户重新登录后换用新凭据', async () => {
  const { call, store } = await connect();
  const start = calls.logins;
  await call('learn_status');
  assert.equal(calls.logins, start + 1);
  assert.ok(store.data.session.csrf);
  const other = await connect(store);
  await other.call('learn_status');
  assert.equal(calls.logins, start + 1);
  store.data.login = { ...store.data.login, savedAt: 2 };
  await call('learn_status');
  assert.equal(calls.logins, start + 2);
});

test('密码被拒后不再重试，新进程也不重试，报错不泄露内容', async () => {
  const { call, store } = await connect();
  failWith = FailReason.BAD_CREDENTIAL;
  const start = calls.logins;
  const r = await call('learn_status');
  assert.ok(r.isError && r.text.includes('tsinghua-learn-mcp login'));
  assert.ok(!r.text.includes('SECRET-PW') && !r.text.includes('服务器页面'));
  await call('learn_status');
  await (await connect(store)).call('learn_status');
  assert.equal(calls.logins, start + 1);
  failWith = null;
});

test('有新版本时在状态里提示', async () => {
  const { data } = await (await connect(memoryStore(), async () => '999.0.0')).call('learn_status');
  assert.match(data.update, /999\.0\.0.*tsinghua-learn-mcp update/);
  assert.match(data.libraryVersion, /^\d+\.\d+\.\d+$/);
  assert.equal((await (await connect()).call('learn_status')).data.update, undefined);
});

test('会话存不下时查询照常成功', async () => {
  const store = { ...memoryStore(), saveSession: () => { throw new Error('凭据太长'); } };
  assert.equal((await (await connect(store)).call('learn_status')).isError, false);
});

test('未登录时提示用户自己登录', async () => {
  const store = memoryStore();
  store.data.login = null;
  const r = await (await connect(store)).call('list_courses');
  assert.ok(r.isError && r.text.includes('还没有登录'));
});

test('文件名清理与 HTML 链接', () => {
  assert.equal(safeName('../../a/b:c'), '_.._a_b_c');
  assert.equal(safeName('...'), '未命名');
  assert.equal(safeName('con.txt'), '_con.txt');
  const long = safeName(`${'长'.repeat(300)}.pdf`);
  assert.ok(Buffer.byteLength(long) <= 200 && long.endsWith('长.pdf'));
  assert.equal(htmlToText('<!--  -->'), '');
  assert.equal(htmlToText('<a href="https://x.cn/a">资料</a><br>1 < 2'), '资料 (https://x.cn/a)\n1 < 2');
});

test('下载两个同名但内容不同的文件，同时落盘不覆盖', async () => {
  const dest = join(dir, '并发下载');
  const barrier = Promise.withResolvers();
  let count = 0;
  const helper = {
    async download(url, send) {
      const response = await send({ url, headers: {} });
      if (++count === 2) barrier.resolve();
      await barrier.promise;
      return response;
    },
  };
  const values = ['one', 'two'];
  const files = await Promise.all(values.map((v) => downloadTo(helper, async (body) => new Response(body), v, dest, '课件.txt')));
  assert.notEqual(files[0].path, files[1].path);
  assert.deepEqual(await Promise.all(files.map((f) => readFile(f.path, 'utf8'))), values);
  assert.deepEqual((await readdir(dest)).sort(), ['课件 (2).txt', '课件.txt']);
});

test('预览后改变个人或小组属性、截止时间、批改状态、旧附件 ID 都要求重看', async () => {
  const { call } = await connect();
  for (const change of [
    () => { site.h1.completionType = 2; },
    () => { site.h1.deadline = inHours(24); },
    () => { site.h1.lateSubmissionDeadline = inHours(96); },
    () => { site.h1.graded = true; },
    () => { site.done.h1.fileId = 'replacement'; },
  ]) {
    site.h1 = { completionType: 1 };
    site.done.h1 = { time: inHours(-1), file: '原文.pdf', fileId: 'old', size: '1K' };
    const { confirm } = (await call('preview_submission', { id: 'h1', text: '新内容' })).data;
    change();
    assert.match((await call('submit_homework', { confirm })).text, /有变化.*重新预览/);
  }
  assert.equal(site.sent.length, 0);
});

test('正常提交跨过截止点进入补交期，即使截止字段没改也要重新预览', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: baseTime });
  const { call } = await connect();
  site.h1 = { deadline: inHours(1 / 60), lateSubmissionDeadline: inHours(5) };
  const args = { id: 'h1', text: '答案' };
  const { confirm, warnings } = (await call('preview_submission', args)).data;
  assert.deepEqual(warnings, []);
  t.mock.timers.tick(120_000);
  assert.match((await call('submit_homework', { confirm })).text, /重新预览/);
  assert.match((await call('preview_submission', args)).data.warnings.join(), /补交/);
  assert.equal(site.sent.length, 0);
});

test('重交同名文件，旧 ID、错误大小、信息不足或正文空白变化都不报核验成功', async () => {
  const { call } = await connect();
  const file = join(dir, '报告.pdf');
  await writeFile(file, Buffer.alloc(2048));
  for (const [readBack, expected] of [
    [{ fileId: 'old', size: '1K' }, false], [{ fileId: 'old' }, false],
    [{ size: '1 KB' }, false], [{ size: '未知' }, false], [{ fileId: '' }, false],
    [{ content: '<p>ab</p>' }, false], [{ size: '2.00 KB' }, true],
  ]) {
    site.readBack = readBack;
    site.done.h1 = { time: inHours(-1), file: '报告.pdf', fileId: 'old', size: '1K' };
    const { confirm } = (await call('preview_submission', { id: 'h1', file, text: 'a b' })).data;
    const result = (await call('submit_homework', { confirm })).data;
    assert.equal(result.accepted, true);
    assert.equal(result.verified, expected);
    if (!expected) assert.match(result.note, /尚未核实/);
  }
});

test('确认码取消后、重新登录后或登录在检查中切换，都不能沿用', async () => {
  const { call, store } = await connect();
  const preview = async () => (await call('preview_submission', { id: 'h1', text: '答案' })).data.confirm;
  const first = await preview();
  assert.equal((await call('cancel_submission', { confirm: first })).data.discarded, true);
  assert.match((await call('submit_homework', { confirm: first })).text, /已取消/);
  const second = await preview();
  store.data.login = { ...store.data.login, savedAt: 2 };
  assert.match((await call('submit_homework', { confirm: second })).text, /重新预览/);
  const third = await preview();
  site.hold = () => { store.data.login = { ...store.data.login, savedAt: 3 }; };
  assert.match((await call('submit_homework', { confirm: third })).text, /已更改/);
  assert.equal(site.sent.length, 0);
});

test('临时记录到期自动删除，限制容量，已删除的计时器不影响同名新记录', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: baseTime });
  const cache = new TemporaryStore(100, 2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  t.mock.timers.tick(50);
  cache.set('c', 4);
  t.mock.timers.tick(51);
  assert.equal(cache.size, 1);
  assert.equal(cache.get('c'), 4);
  t.mock.timers.tick(50);
  assert.equal(cache.size, 0);
});

test('部分课程返回认证错误，单类与多类查询都持久化阻断并停止后续请求', async () => {
  site.authError = FailReason.UNEXPECTED_ID_RESPONSE;
  for (const [name, args] of [['list_homework', {}], ['search', { query: '报告' }], ['list_updates', {}], ['get_schedule', {}]]) {
    const { call, store } = await connect();
    const r = await call(name, args);
    assert.ok(r.isError && r.text.includes('30 分钟'), name);
    assert.equal(store.data.login.blocked.reason, site.authError);
    assert.ok(!site.readFiles);
  }
});

test('提交后核验时认证失败，仍保留已接受结果，并记录登录被拒', async () => {
  const { call, store } = await connect();
  site.rejectReadBack = true;
  const { confirm } = (await call('preview_submission', { id: 'h1', text: '答案' })).data;
  const { data } = await call('submit_homework', { confirm });
  assert.deepEqual([data.accepted, data.verified], [true, false]);
  assert.equal(store.data.login.blocked.reason, FailReason.BAD_CREDENTIAL);
  assert.equal(site.sent.length, 1);
});

test('复核过程中确认码过期、取消或重复使用时不会发出第二次请求', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: baseTime });
  const { call } = await connect();
  for (const action of ['取消', '过期']) {
    const { confirm } = (await call('preview_submission', { id: 'h1', text: '模拟作答' })).data;
    const ready = Promise.withResolvers();
    const go = Promise.withResolvers();
    site.hold = () => { ready.resolve(); return go.promise; };
    const pending = call('submit_homework', { confirm });
    await ready.promise;
    site.hold = null;
    assert.match((await call('submit_homework', { confirm })).text, /已用过/);
    if (action === '取消') await call('cancel_submission', { confirm });
    else t.mock.timers.tick(30 * 60_000);
    go.resolve();
    assert.match((await pending).text, /已取消或预览已过期/);
  }
  assert.equal(site.sent.length, 0);
});
