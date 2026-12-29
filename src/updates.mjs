// 记住上次看到的内容，找出新变化。
// 本机只存编号、时间和摘要，不存标题、正文和成绩；显示时再和刚读到的内容对上。
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const KEEP_MS = 60 * 86_400_000;
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

const KINDS = {
  notice: {
    added: '新公告',
    time: (n) => n.publishTime,
    record: (n) => ({ v: digest(n.title, n.content, n.attachmentName) }),
    changes: (a, b) => (a.v === b.v ? [] : [{ change: '公告有修改' }]),
  },
  file: {
    added: '新课件',
    time: (f) => f.uploadTime,
    record: (f) => ({ v: digest(f.title, f.rawSize, f.uploadTime) }),
    changes: (a, b) => (a.v === b.v ? [] : [{ change: '课件有更新' }]),
  },
  homework: {
    added: '新作业',
    record: (h) => ({
      deadline: h.deadline,
      late: h.lateSubmissionDeadline ?? null,
      graded: h.graded,
      v: digest(h.grade, h.gradeLevel, h.gradeContent),
      group: h.completionType === 2 && h.submitted,
    }),
    changes: (a, b) =>
      [
        a.deadline !== b.deadline && { change: '截止时间变更', from: a.deadline, to: b.deadline },
        a.late !== b.late && { change: '补交截止变更', from: a.late ?? '不收补交', to: b.late ?? '不收补交' },
        !a.graded && b.graded && { change: '已批改' },
        a.graded && b.graded && a.v !== b.v && { change: '成绩或评语有修改' },
        !a.group && b.group && { change: '小组作业已提交' },
      ].filter(Boolean),
  },
};

/**
 * 对比上次的记录。lists 是 [{ courseId, kind, items }]，读取失败的不要放进来，这样旧记录会保留。
 * 某门课第一次出现时只建基线：近期的公告和课件按发布时间记下，不算“新发现”。
 */
export function diff(state, lists, now) {
  const seen = { ...state?.seen };
  const fresh = [];
  const baseline = [];
  for (const { courseId, kind, items } of lists) {
    const { added, time, record, changes } = KINDS[kind];
    const key = `${courseId}:${kind}`;
    const old = seen[key];
    // 保留这次没列出的旧条目：学校偶尔会返回空列表，不能因此在下次把旧内容当成新的
    seen[key] = { ...old };
    for (const item of items) {
      const before = old?.[item.id];
      const after = (seen[key][item.id] = record(item));
      const base = { kind, courseId, id: item.id };
      if (before) fresh.push(...changes(before, after).map((c) => ({ at: now, ...base, ...c })));
      else if (old) fresh.push({ at: now, ...base, change: added });
      else if (time) baseline.push({ at: Date.parse(time(item)), ...base, change: added });
    }
  }
  const events = [...(state?.events ?? []), ...baseline, ...fresh].filter((e) => now - e.at < KEEP_MS);
  return { state: { checkedAt: now, seen, events }, fresh: new Set(fresh) };
}

/** 新变化排在前面。翻页复用同一次查询的结果，不再次读取课程或移动对比基线。 */
export function updatePage({ id, rows, meta }, offset, limit) {
  const items = rows.slice(offset, offset + limit);
  const next = offset + items.length;
  return {
    ...meta, total: rows.length, items,
    newOnPage: items.filter((row) => row.isNew).length,
    newRemaining: Math.max(0, meta.newCount - next),
    nextCursor: next < rows.length ? `${id}.${next}` : undefined,
  };
}

/** 换学期后去掉旧课程的记录 */
export function keepCourses(state, courseIds) {
  if (!state || !courseIds.length) return state;
  const ids = new Set(courseIds);
  return {
    ...state,
    seen: Object.fromEntries(Object.entries(state.seen).filter(([key]) => ids.has(key.slice(0, key.lastIndexOf(':'))))),
    events: state.events.filter((e) => ids.has(e.courseId)),
  };
}

function defaultDir() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'thu-learn-mcp');
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'thu-learn-mcp');
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'thu-learn-mcp');
}

/** 每个账号一个文件，仅本人可读 */
export function updatesFile(dir = defaultDir()) {
  const path = (account) => join(dir, `updates-${account}.json`);
  return {
    load(account) {
      try {
        const state = JSON.parse(readFileSync(path(account), 'utf8'));
        return state?.seen && Array.isArray(state.events) ? state : null;
      } catch {
        return null;
      }
    },
    save(account, state) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.${randomUUID()}.tmp`);
      try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
        renameSync(tmp, path(account));
      } finally {
        rmSync(tmp, { force: true });
      }
    },
    clear: () => rmSync(dir, { recursive: true, force: true }),
  };
}
