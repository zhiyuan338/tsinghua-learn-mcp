// 搜索、新变化和日程。数据全是假的，记录写到临时目录。
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { FailReason } from '@robertying/thu-learn-lib';
import { padCalendarHours } from '../src/client.mjs';
import { agenda, createServer } from '../src/server.mjs';
import { updatesFile } from '../src/updates.mjs';

const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const notice = (id, title, days, extra) => ({ id, title, content: '<p>正文</p>', publishTime: ago(days), publisher: '甲', ...extra });
const file = (id, title, days, extra) => ({ id, title, description: '', rawSize: 1, uploadTime: ago(days), ...extra });
const work = (id, title, days, extra) => ({ id, title, deadline: ago(-days), submitted: false, graded: false, submissionType: 2, completionType: 1, ...extra });

let dir;
let site;
let account;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'thu-learn-updates-'));
  account = 'a';
  site = {
    broken: new Set(),
    courses: [{ id: 'c1', name: '大学物理' }, { id: 'c2', name: '理论力学' }],
    notice: { c1: [notice('n1', '期末考试安排', 1, { content: '<p>地点：六教ＡB区，闭卷</p>' }), notice('n2', '很久以前', 30)], c2: [] },
    homework: { c1: [work('h1', '第一章作业', 3)], c2: [work('h2', '小组报告', 5, { completionType: 2 })] },
    file: { c1: [], c2: [file('f1', '期末复习.pdf', 2, { category: { title: '电子教案' } })] },
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function connect(updates = updatesFile(dir)) {
  const list = (kind) => async (id) => {
    if (site.broken.has(`${id}:${kind}`)) throw { reason: FailReason.NETWORK_ERROR };
    return structuredClone(site[kind][id] ?? []);
  };
  const h = {
    getCurrentSemester: async () => site.semester ?? { id: 's' },
    getCourseList: async () => site.courses,
    getNotificationList: list('notice'),
    getHomeworkList: list('homework'),
    getFileList: list('file'),
    getCalendar: async (...range) => {
      site.range = range;
      if (site.calendarError) throw site.calendarError;
      if (range[2].graduate && site.graduateError) throw site.graduateError;
      return { events: site.events ?? [], failedRanges: range[2].graduate ? (site.graduateFailures ?? []) : (site.failures ?? []) };
    },
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'test', version: '0' });
  const client = { use: (fn) => fn(h, undefined, { account, savedAt: 1, write: (save) => save() }) };
  await Promise.all([createServer(client, { latest: async () => null, updates }).connect(a), mcp.connect(b)]);
  return async (name, args = {}) => {
    const r = await mcp.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };
}
const fresh = (r) => r.items.filter((x) => x.isNew).map((x) => `${x.change}:${x.id}`).sort();

test('首次检查只建基线，之后每个变化只算一次新发现，但几天内仍能查到', async () => {
  const call = await connect();
  const first = await call('list_updates');
  assert.equal(first.newCount, 0);
  assert.match(first.checkNote, /第一次检查/);
  assert.deepEqual(first.items.map((x) => x.id), ['n1', 'f1']);
  assert.equal((await call('list_updates')).newCount, 0);

  const oldDeadline = site.homework.c1[0].deadline;
  site.notice.c2.push(notice('n3', '停课', 0));
  site.notice.c1[0].content = '<p>改到二教</p>';
  site.homework.c1[0].deadline = ago(-9);
  site.homework.c1.push(work('h3', '第二章作业', 8));
  Object.assign(site.homework.c2[0], { submitted: true });
  const second = await (await connect())('list_updates'); // 新进程也认得上次的记录
  assert.deepEqual(fresh(second), ['小组作业已提交:h2', '公告有修改:n1', '截止时间变更:h1', '新作业:h3', '新公告:n3'].sort());
  assert.equal(second.items.find((x) => x.id === 'h1').from, oldDeadline);
  assert.ok(second.previousCheck);

  const third = await call('list_updates');
  assert.equal(third.newCount, 0);
  assert.ok(third.items.some((x) => x.id === 'h3' && !x.isNew));

  Object.assign(site.homework.c1[0], { graded: true, submitted: true, grade: 95 });
  const graded = (await call('list_updates')).items.find((x) => x.isNew);
  assert.deepEqual([graded.change, graded.grade], ['已批改', 95]);
});

test('读取失败、临时返回空列表，恢复后都不误报', async () => {
  const call = await connect();
  site.broken.add('c2:file');
  assert.deepEqual((await call('list_updates')).failedCourses, ['理论力学（课件）']);
  site.broken.clear();
  assert.equal((await call('list_updates')).newCount, 0);

  const saved = site.notice.c1;
  site.notice.c1 = [];
  await call('list_updates');
  site.broken.add('c1:homework');
  await call('list_updates');
  site.notice.c1 = saved;
  site.broken.clear();
  assert.equal((await call('list_updates')).newCount, 0);
});

test('换学期、换账号都重新建基线', async () => {
  const call = await connect();
  await call('list_updates');
  account = 'b';
  assert.match((await call('list_updates')).checkNote, /第一次检查/);
  account = 'a';
  site.courses = [{ id: 'c9', name: '新课' }];
  site.homework.c9 = [work('h9', '新学期作业', 5)];
  assert.equal((await call('list_updates')).newCount, 0);
  assert.deepEqual(Object.keys(updatesFile(dir).load('a').seen).sort(), ['c9:file', 'c9:homework', 'c9:notice']);
});

test('本机记录不含标题、正文和成绩，时间戳尾数恰好等于成绩也不误报；损坏或存不下时照常返回', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1798518896087 });
  Object.assign(site.homework.c1[0], { graded: true, grade: 87, gradeContent: '评语内容' });
  const call = await connect();
  await call('list_updates');
  const [name] = readdirSync(dir);
  const raw = readFileSync(join(dir, name), 'utf8');
  const saved = JSON.parse(raw, (key, value) => {
    assert.ok(!['grade', 'gradeLevel', 'gradeContent'].includes(key));
    assert.notEqual(value, 87);
    return value;
  });
  assert.equal(saved.checkedAt % 100, 87);
  assert.deepEqual(Object.keys(saved.seen['c1:homework'].h1).sort(), ['deadline', 'graded', 'group', 'late', 'v']);
  assert.match(saved.seen['c1:homework'].h1.v, /^[a-f0-9]{16}$/);
  for (const secret of ['期末', '正文', '第一章', '评语内容', '大学物理']) assert.ok(!raw.includes(secret), secret);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  writeFileSync(join(dir, name), '{坏了');
  assert.match((await call('list_updates')).checkNote, /第一次检查/);
  const failing = await connect({ load: () => null, save: () => { throw Object.assign(new Error('满了'), { code: 'ENOSPC' }); } });
  assert.match((await failing('list_updates')).checkNote, /没能存到本机（ENOSPC）/);
});

test('搜索：多个关键词都要出现，可以带课程名，标题命中的在前', async () => {
  const call = await connect();
  assert.deepEqual((await call('search', { query: '期末' })).items.map((x) => x.id), ['n1', 'f1']);
  assert.deepEqual((await call('search', { query: '物理 期末' })).items.map((x) => x.id), ['n1']);
  assert.equal((await call('search', { query: '大学物理' })).total, 0);
  const [hit] = (await call('search', { query: 'ab区' })).items; // 全角、大小写不影响
  assert.equal(hit.id, 'n1');
  assert.ok(hit.snippet.includes('AB区'));
  assert.deepEqual((await call('search', { query: '作业', kinds: ['homework'] })).items.map((x) => x.id), ['h1']);
  assert.equal((await call('search', { query: '教案' })).items[0].kind, 'file');
  site.broken.add('c2:file');
  assert.deepEqual((await call('search', { query: '期末' })).failedCourses, ['理论力学（课件）']);
});

test('日程：按北京时间分天，合并课程与未交作业', () => {
  const now = Date.parse('2026-12-29T02:00:00Z');
  const homework = [
    work('h1', '零点前', 0, { deadline: '2026-12-29T15:59:00Z' }),
    work('h2', '零点后', 0, { deadline: '2026-12-29T16:30:00Z' }),
    work('h3', '已交', 0, { deadline: '2026-12-29T15:59:00Z', submitted: true }),
    work('h4', '可补交', 0, { deadline: '2026-12-20T15:59:00Z', lateSubmissionDeadline: '2026-12-31T15:59:00Z' }),
  ].map((item) => ({ course: { name: '课' }, item }));
  const events = [
    { courseName: '晚课', location: 'B', status: '上课', start: '2026-12-29T19:20:00+08:00', end: '2026-12-29T21:45:00+08:00' },
    { courseName: '早课', location: 'A', status: '上课', start: '2026-12-29T08:00:00+08:00', end: '2026-12-29T09:35:00+08:00' },
    { courseName: '时间不明', location: 'C', status: '考试' },
    { courseName: '统计', location: '五教 5103', status: '考试', start: '2026-12-30T09:00:00+08:00', end: '2026-12-30T11:00:00+08:00' },
    { courseName: '统计', location: '五教 5104', status: '考试', start: '2026-12-30T09:00:00+08:00', end: '2026-12-30T11:00:00+08:00' },
    { courseName: '物理', location: 'D', status: '考试', end: '2026-12-31T11:00:00+08:00' },
  ];
  const { days, undated } = agenda({ events, homework, start: '2026-12-29', end: '2027-01-04', now });
  assert.deepEqual(days.map((d) => `${d.date} ${d.weekday}`), ['2026-12-29 周二', '2026-12-30 周三', '2026-12-31 周四']);
  assert.deepEqual(days[0].classes.map((c) => c.time), ['08:00-09:35', '19:20-21:45']);
  assert.deepEqual(days.map((d) => d.deadlines?.map((x) => `${x.time} ${x.title}`)), [['23:59 零点前'], ['00:30 零点后'], ['23:59 可补交']]);
  assert.equal(days[2].deadlines[0].late, '补交截止');
  assert.deepEqual(days[1].classes, [{ time: '09:00-11:00', name: '统计', location: '五教 5103、五教 5104', type: '考试' }]);
  assert.equal(days[2].classes[0].time, '开始时间不明-11:00');
  assert.equal(undated[0].name, '时间不明');
});

test('教务日历的 "9:00" 补成 "09:00"，其他响应原样返回', async () => {
  const body = 'cb([{"nq":"2027-01-11","kssj":"9:00","jssj":"11:00","nr":"9:00 开会"}])';
  const get = async (url) => (await padCalendarHours(async () => new Response(body))(url)).text();
  assert.equal(await get('https://zhjw.cic.tsinghua.edu.cn/jxmh_out.do?m=x'), body.replace('"kssj":"9:00"', '"kssj":"09:00"'));
  assert.equal(await get('https://learn.tsinghua.edu.cn/'), body);
});

test('日程：默认查 7 天；一边读不到时返回另一边，登录错误照常报出', async () => {
  const call = await connect();
  const week = await call('get_schedule');
  assert.equal(Date.parse(week.end) - Date.parse(week.start), 6 * 86_400_000);
  assert.ok(week.today.startsWith(week.start));
  assert.deepEqual(site.range.slice(0, 2), [week.start, week.end].map((d) => d.replaceAll('-', '')));
  assert.equal(week.days.flatMap((d) => d.deadlines).length, 2);
  site.calendarError = { reason: FailReason.ERROR_REGISTRAR_AUTH };
  const partial = await call('get_schedule');
  assert.match(partial.classesError, /教务日历/);
  assert.equal(partial.days.length, 2);
  site.calendarError = { reason: FailReason.BAD_CREDENTIAL };
  assert.match((await call('get_schedule')).error, /拒绝了保存的密码/);
  assert.match((await call('get_schedule', { start: '2026-12-30', end: '2026-12-01' })).error, /早于/);
});

test('连续延期、开放和关闭补交都保留每次变更的目标时间，旧记录不猜测', async () => {
  const call = await connect();
  const hw = site.homework.c1[0];
  const [a, b, c, late] = [hw.deadline, ago(-6), ago(-7), ago(-8)];
  await call('list_updates');
  Object.assign(hw, { deadline: b, lateSubmissionDeadline: late });
  await call('list_updates');
  Object.assign(hw, { deadline: c, lateSubmissionDeadline: undefined });
  const changes = (await call('list_updates')).items.filter((row) => row.id === 'h1');
  assert.deepEqual(changes.map(({ from, to }) => [from, to]), [[b, c], [late, '不收补交'], [a, b], ['不收补交', late]]);
  assert.ok(changes.every((row) => row.currentDeadline === c && !row.deadline));
  const file = updatesFile(dir);
  const state = file.load(account);
  delete state.events.find((e) => e.from === a).to;
  file.save(account, state);
  const history = (await call('list_updates')).items.find((e) => e.from === a);
  assert.equal(history.to, '未记录');
});

test('查新超过单页上限也能沿用同一次结果翻页，不重新请求或推进基线', async () => {
  const call = await connect();
  await call('list_updates');
  site.notice.c2 = Array.from({ length: 203 }, (_, i) => notice('added-' + i, '新通知', 0));
  const first = await call('list_updates', { limit: 1 });
  assert.deepEqual([first.newCount, first.newOnPage, first.newRemaining], [203, 1, 202]);
  const saved = updatesFile(dir).load(account);
  site.notice.c2.push(notice('later', '翻页时出现', 0));
  site.broken.add('c2:notice');
  const second = await call('list_updates', { cursor: first.nextCursor, limit: 200 });
  const third = await call('list_updates', { cursor: second.nextCursor });
  assert.deepEqual([second.newCount, second.newOnPage, second.newRemaining], [203, 200, 2]);
  assert.deepEqual([third.newCount, third.newOnPage, third.newRemaining], [203, 2, 0]);
  assert.equal(third.nextCursor, undefined);
  assert.equal(new Set([first, second, third].flatMap(fresh)).size, 203);
  assert.deepEqual(updatesFile(dir).load(account), saved);
  site.broken.clear();
  assert.deepEqual(fresh(await call('list_updates')), ['新公告:later']);
});

test('查新游标过期或账号切换后不能继续读取', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const call = await connect();
  const page = () => call('list_updates', { limit: 1 });
  const cursor = (await page()).nextCursor;
  assert.ok(cursor);
  t.mock.timers.tick(10 * 60_000);
  assert.match((await call('list_updates', { cursor })).error, /过期/);
  const another = (await page()).nextCursor;
  account = 'b';
  assert.match((await call('list_updates', { cursor: another })).error, /无效/);
});

test('本科日历部分失败且没有事件时，研究生日历为空也不能掩盖查询缺口；跨学期明确作业范围', async () => {
  const call = await connect();
  site.semester = { id: '2026-2027-1', startDate: '2026-09-01', endDate: '2027-01-31' };
  const failed = { startDate: '20261229', endDate: '20270125' };
  site.failures = [failed];
  const args = { start: '2026-12-29', end: '2027-02-01' };
  const result = await call('get_schedule', args);
  assert.deepEqual(result.failedRanges, [{ ...failed, source: '本科' }]);
  assert.equal(result.calendarSource, '研究生');
  assert.equal(result.deadlinesSemester, site.semester.id);
  assert.match(result.deadlinesNote, /其他学期.*未查询/);
  const undergrad = await call('get_schedule', { ...args, graduate: false, end: '2027-01-31' });
  assert.deepEqual(undergrad.failedRanges, [failed]);
  assert.equal(undergrad.deadlinesNote, undefined);
  site.graduateError = { reason: FailReason.REQUEST_TIMEOUT };
  const fallbackFailed = await call('get_schedule', args);
  assert.deepEqual(fallbackFailed.failedRanges, [failed]);
  assert.match(fallbackFailed.classesError, /研究生.*超时/);
});

test('个别作业时间异常时保留课表、有效的补交时间和其他作业', async () => {
  const call = await connect();
  site.events = [{ courseName: '考试', start: '2026-12-29T09:00:00+08:00', location: '一教' }];
  site.homework.c1[0].deadline = '尚未确定';
  site.homework.c1[0].lateSubmissionDeadline = '2026-12-29T18:00:00+08:00';
  site.homework.c2[0].deadline = '2026-12-29T16:00:00+08:00';
  site.homework.c2[0].lateSubmissionDeadline = '异常';
  site.homework.c1.push(work('h3', '时间缺失', 1, { deadline: '' }));
  const result = await call('get_schedule', { start: '2026-12-29', end: '2026-12-29' });
  assert.equal(result.days[0].classes[0].name, '考试');
  assert.deepEqual(result.days[0].deadlines.map((w) => w.id), ['h2', 'h1']);
  assert.deepEqual(result.undatedDeadlines.map((w) => w.id), ['h1', 'h3', 'h2']);
  assert.equal(result.undatedDeadlines[1].state, 'unknown');
  assert.equal(result.undatedDeadlines[2].late, '补交截止');
});
