# 技能整理器 · DSH Skill Organizer

> 让 DSH 的 `/` 斜杠菜单真正好用：**看得懂、找得到、管得住**。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.3.x-5b6ff0)

一个为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 打造的轻量技能管理面板。只管理**你的**技能：中文化显示、分类、常用置顶、软隐藏、停用/屏蔽、调用统计、AI 自动整理。**系统自带技能永远只读，不翻译、不排序、不隐藏、不修改。**

---

## 为什么需要它？

当技能越来越多，DSH 的 `/` 菜单会变成一长串英文名字：你不知道哪个是「会议纪要」，哪些是最近常用的，也不好把一些不想看到的技能收起来。这个插件解决这些问题，而且**不改动任何 `SKILL.md` 原文**：

- **输入 `/` 就能看到中文名、中文简介**，英文技能名仍然保留，实际调用还是 `/english-name`；
- **常用置顶、分类成组**：`常用` 在最前，之后按你的分类分组；
- **两种收纳方式**（见下表），停用可以真正屏蔽，隐藏不会误伤模型；
- **AI 自动整理**：一次点击生成中文名、简介、分类、置顶建议，使用当前对话的模型，不需要单独配置模型；
- **调用统计**：看哪些技能真的在用，按周期聚合写入本地文件；
- **系统技能只读保护**：分类中显示为「系统技能（只读）」，不参与翻译、排序、隐藏、停用。

## 截图

| 技能管理 | 技能详情（右侧滑出） |
| --- | --- |
| ![技能管理](assets/screenshots/01-skills.png) | ![技能详情](assets/screenshots/02-detail.png) |
| **使用统计** | **统计页点击技能也能看详情** |
| ![使用统计](assets/screenshots/03-stats.png) | ![统计详情](assets/screenshots/04-stats-detail.png) |

## 功能

### 1. `/` 菜单中文化（保留英文原文）

- 显示中文名称与中文简介；没有翻译的技能保持原始英文；
- 菜单分组顺序：`常用` → 你的分类 → `未分类` → `系统技能（只读）`；
- 同一分类连续分组，组内按置顶 → 调用次数 → 最近使用 → 名称排序；
- 搜索同时匹配中文名、英文名、中文简介、原始英文描述和分类；
- 无论显示什么，实际调用始终使用英文 `/name`。

### 2. 隐藏 vs 停用（屏蔽）

| 操作 | 从 `/` 菜单收起 | 模型自动调用 | 点名加载 `/英文名` | 原始文件 |
| --- | --- | --- | --- | --- |
| **隐藏** | 是 | **仍可调用** | 仍可调用 | 保留，可恢复 |
| **停用（屏蔽）** | 是 | 禁止 | 禁止 | 保留，可恢复 |

- **隐藏**适合「我不想看到、也不手动用，但希望模型在需要时仍能调用」的技能（比如内置/平台相关技能）；
- **停用（屏蔽）**才真正把技能从 `/` 菜单、模型技能目录与点名加载中移除；
- 支持批量：勾选多个技能后「隐藏所选」「停用所选」「恢复启用所选」「置顶所选」；
- 详情抽屉里也能单独操作，停用前有确认提示。

### 3. 分类、搜索与排序

- 默认分类：办公、开发、文件、数据、浏览器、设计、系统、其他；
- 4 种排序：置顶→常用→最近→A-Z、最近使用、调用频率、A-Z；
- 筛选：全部用户技能、常用、最近使用、已隐藏、已停用、按分类；
- 搜索按钮或回车触发搜索，支持一键清除。

### 4. 使用统计

- 统计技能加载次数（`/name` 调用或模型使用 `skill` 工具）；
- 页面展示 24 小时 / 7 天 / 30 天窗口、平均每小时调用、调用排行、用户/系统分组（系统只读）；
- 每 1/2/3/6/12/24 小时聚合写盘一次，也可以点「立即刷新统计」；
- 统计是**全局的**（`~/.dsh/skill-organizer/usage.json`），跨项目/工作区共享；
- 已排除插件内部自动读取（例如 GenUI 每次组装提示时的内部加载），只记录真实使用。

### 5. AI 智能整理

- 使用**当前对话的模型**（`agent.model.current()`，回退到应用默认模型），不需要配置 API key/BASE URL；
- 为所有用户技能生成：中文名、中文简介、分类、置顶建议；
- 安全字段（翻译、分类、置顶）自动应用，**隐藏建议需要你确认**；AI 永远不会自动取消你已隐藏/停用的技能；
- 模型漏项会自动补跑；结果会回读校验；
- 原有的中文名/简介/分类可以手动编辑，保存即时生效。

### 6. 右侧滑出详情

- 在技能管理表格点击任意行或「查看」，从右侧滑出详情抽屉；
- 在「使用统计」里点击任意技能行，也可以打开同一个详情抽屉；
- 抽屉内可编辑中文名、简介、分类，查看原始英文描述，执行置顶/隐藏/停用/AI 翻译；
- 系统技能显示「系统技能 · 只读」，只有原始描述，不提供管理操作；
- 点击遮罩或再次点击同一行即可收起。

## 安装

**通过 DSH 插件市场**：在 DSH 的「插件 → 插件市场」搜索 **技能整理器 / DSH Skill Organizer** 一键安装。

**从 GitHub 源码安装**：

```bash
dsh plugin add github:pengqian1/dsh-skill-organizer
```

或者用 DSH 插件管理器安装本地目录（开发时用）：

```bash
# 本地开发可 link 到 profile
~/.dsh/profiles/desktop/package.json 中添加 "dsh-skill-organizer": "link:/path/to/skill-organizer"
```

安装后重启 DSH 或在插件管理器重新启用，然后刷新 Web 页面。左侧「技能整理器」入口（可能在「更多」里）。

## 安全边界（设计原则）

- 只管理用户技能目录：`~/.dsh/skills`、`~/.agents/skills`、当前工作区的 `.dsh/skills` 与 `.agents/skills`；
- 系统/bundled/`app.asar` 内/安装目录/来源不明的技能一律排除：**不翻译、不分类、不排序、不隐藏、不停用、不修改**；
- 通过真实路径校验防止符号链接逃逸；与 DSH 注册表交叉校验同名技能来源，冲突时按系统技能处理；
- **不复制、不覆盖、不删除任何 `SKILL.md`**；
- 中文名、简介、分类、置顶、隐藏、停用只写入 `~/.dsh/skill-organizer/state.json`；
- 统计只写入 `~/.dsh/skill-organizer/usage.json`。

## 数据与隐私

- 所有状态都在本机：`~/.dsh/skill-organizer/state.json`、`usage.json`；
- AI 整理只发送用户技能的英文元数据（名称、描述、适用场景），不发送聊天记录、不发送系统技能；
- 会话看不到源文件路径时，技能文件本身不受影响。

## 开发与测试

纯 ESM、零构建、零额外运行时依赖，只需 Node 24+：

```bash
node --check index.js && node --check client.js
node test/run.mjs        # 单元测试（扫描/白名单/菜单分组/统计/迁移）
node test/integration.mjs # 集成测试（路由/批量停用/安全校验）
```

已在本机 DSH 0.3.0-rc.4 Desktop 验证：

- 单元测试 12/12、集成测试 10/10 通过；
- 运行中宿主真机自测 15/15 通过；
- 实际窗口验证滚动、抽屉、表格、统计页滚动与新增技能实时扫描。

## 已知限制

- 停用使用会话作用域 shadow SkillProvider，对当前已挂载会话生效；新建会话会自动补挂；
- 统计以技能加载次数为准，失败调用目前也计入总次数；
- 系统技能默认只读不分类，遵循“不处理系统技能”的安全原则；
- 目前界面语言为中文（README 同时提供英文说明）。

## 许可

[MIT](LICENSE) © 2026 pengqian1

---

## English summary

**DSH Skill Organizer** is a lightweight panel for DeepSeek Harness that makes the `/` slash menu usable. It only manages **your own skills** — built-in/system skills stay read-only and untouched.

- Chinese display names/descriptions in the `/` menu while keeping English skill IDs and original `SKILL.md` files;
- Grouped `/` menu: `常用` first, then your categories; pin/frequent/recent sorting;
- Two non-destructive controls: **Hide** (removes from menu/list only; the model can still use the skill) and **Disable/Block** (removes from menu, model catalog, and direct loading); both reversible;
- Batch actions, search, sorting, right-side slide-in detail drawer, usage statistics (global per DSH profile, 24h/7d/30d);
- AI organizer uses the current conversation model to generate Chinese names, summaries, categories and pin suggestions; mutating suggestions like hide/disable require confirmation;
- No build step, no extra runtime dependencies, no skill files modified.

Install from the DSH plugin market or `dsh plugin add github:pengqian1/dsh-skill-organizer`. MIT licensed.
