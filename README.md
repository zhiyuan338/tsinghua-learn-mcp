# tsinghua-learn-mcp

让 Claude Code、Codex 等 AI 读取清华大学[网络学堂](https://learn.tsinghua.edu.cn)：课程、作业、公告、课件和日程，查找新变化，也能在你确认后交作业。

An unofficial MCP server for Tsinghua University Web Learning.

> 非官方项目，与清华大学、learnX 均无隶属关系。请只用于自己的账号，并遵守学校规定，不要传播课程资料。

## 安装

需要 [Node.js](https://nodejs.org) 22 以上，以及 Chrome 或 Edge。支持 macOS、Windows 和带桌面的 Linux。

```bash
npm install -g --ignore-scripts https://github.com/zhiyuan338/tsinghua-learn-mcp/releases/latest/download/tsinghua-learn-mcp.tgz
```

```bash
tsinghua-learn-mcp setup
```

`setup` 会打开清华统一身份认证页面让你登录，然后注册到本机的 Claude Code 和 Codex。新开一个会话，问“我有哪些作业没交”即可。每台电脑都要各自安装和登录一次。

其他客户端使用 `setup` 最后打印的配置。

## 命令

| 命令 | 作用 |
|---|---|
| `tsinghua-learn-mcp setup` | 登录并注册到 AI 客户端 |
| `tsinghua-learn-mcp login` | 重新登录，例如改了密码之后 |
| `tsinghua-learn-mcp logout` | 删除本机保存的登录信息和对比记录 |
| `tsinghua-learn-mcp update` | 更新到最新版 |

## 工具

| 工具 | 作用 |
|---|---|
| `learn_status` | 检查登录状态和有没有新版本 |
| `list_semesters`、`list_courses` | 学期、课程 |
| `list_homework`、`get_homework` | 作业列表、说明、提交和成绩 |
| `preview_submission`、`cancel_submission`、`submit_homework` | 预览作业、取消预览、确认提交 |
| `list_notices`、`get_notice` | 公告列表和全文 |
| `list_files` | 课件列表 |
| `download` | 下载课件和附件，默认存到 `~/Downloads/网络学堂` |
| `get_schedule` | 按天列出上课、考试和当前学期没交的作业，默认查今天起 7 天。只查看，不写入系统日历 |
| `list_updates` | 和上次检查相比的新变化：新公告、新课件、新作业、截止时间变更、批改结果 |
| `search` | 按关键词搜索公告、作业和课件 |

下载课件或公告附件会把它们标为已读。

`list_updates` 只在被问到时检查，第一次使用只建立记录。结果分多页时，把 `nextCursor` 作为下一次的 `cursor`，即可继续读同一次检查的结果，`newRemaining` 是还没列出的新增条数。翻页不发起新检查。同一服务进程最多保留 8 份分页结果，每份最多保留 10 分钟。截止时间变更用 `from` 和 `to` 表示当时的变化，当前截止时间单独显示。旧记录缺少的目标时间显示为“未记录”。

`get_schedule` 会标出日历读取失败的区间、时间不明的作业和跨学期查询的范围限制。只写在公告里的考试时间不会出现在日程中，可以用 `search` 查找。

### 交作业

先预览要交的文件、文字和会被替换的内容。AI 在对话里询问后，你选择提交才会交。选择取消时，AI 应调用 `cancel_submission` 删除本地预览。确认码一次有效，最多保留 30 分钟，同一进程最多保留 32 份预览。重新登录、进入补交期或作业条件、已交内容、待交文件出现变化时需要重新预览。

提交后的 `accepted` 表示学堂接受了请求。核验时会检查提交时间、正文和附件信息。附件大小是网页显示值，可能经过舍入。若附件 ID 或大小不足以确认更新，结果会标记 `verified: false`，请到网页核实，避免直接重交。

这一步靠 AI 遵守规则。想让客户端每次都强制询问，不要把 `submit_homework` 设为“始终允许”；Claude Code 还可以在 `~/.claude/settings.json` 的 `permissions.ask` 里加入 `mcp__thu-learn__submit_homework`。

- 每次只能带一个附件，多个文件请先打包。
- 重交会覆盖上次的内容，不能撤回；小组作业会替全组提交。
- 线下提交和已截止的作业不能交。重要作业交完请到网页上看一眼。

## 登录信息怎么处理

- 你在清华官方页面输入账号密码，本程序会读取并存进系统凭据库（macOS 钥匙串、Windows 凭据管理器、Linux Secret Service），用于自动续期。不写入文件，也不发给 AI。
- 密码加密后只发往 `id.tsinghua.edu.cn`。程序另外只访问网络学堂、教务日历，校外查课表时经过 WebVPN；检查更新时访问 GitHub。
- 自动续期需要信任本机。若学校页面询问是否信任设备，选择“否”会停止此次配置，不保存此次登录信息。选择“是”会登记设备，占用一个名额，可在 [id.tsinghua.edu.cn](https://id.tsinghua.edu.cn) 删除。
- 密码被拒绝，或设备不再受信任时，不会自动重试，以免账号被锁。
- `list_updates` 会在本机存一份对比记录，只有编号、时间和摘要，不含标题、正文和成绩。`logout` 会一并删除。
- AI 读到的课程内容会发送给对应的模型厂商。

## 学校改版了怎么办

与网络学堂通信的部分全部来自 [learnX](https://github.com/robertying/learnX) 的 [@robertying/thu-learn-lib](https://github.com/robertying/thu-learn-lib)。本仓库每天检查一次它的新版本：

- **普通更新**：核对新版确由官方仓库构建，在三个系统上测试，通过后自动发布。你运行 `tsinghua-learn-mcp update` 即可。
- **大版本更新，或测试不通过**：自动开 issue，适配后再发布。

所以修复速度取决于 learnX 何时跟进。自动测试使用模拟数据，没有真实账号，只能发现接口用法的变化，不能提前发现学校改版。

## 环境变量

| 变量 | 作用 |
|---|---|
| `THU_LEARN_DIR` | 下载目录 |
| `THU_LEARN_BROWSER` | 登录用的 Chromium 类浏览器程序路径 |

## 开发

```bash
npm ci
npm test
```

测试使用模拟页面和账号，不读取真实登录信息。本地未安装 Chrome 时可以跳过浏览器测试，设置 `THU_LEARN_REQUIRE_CHROME=1` 则必须运行。浏览器启动失败会报告错误。发布新版时修改 `package.json` 的版本号并推送，再手动运行“发布”工作流。

## 许可证

[MIT](LICENSE)。其中 `src/sso-inject.mjs` 改写自 learnX，适用 learnX 的许可证，它对清华信息化技术中心人员和清华下属机构资助的项目有额外限制，见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
