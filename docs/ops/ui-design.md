# Aryuki AuthCenter V2 & BillingCenter 前端设计体系核验与 `@astryx-vue` 选型报告

> 仅限内部评审与开发交接，不复制到 Worker 公开静态资源（见 `BillingCenter/docs/ops/runbook.md`）。  
> 核验日期：2026-12-05｜工作目录：`D:\Code\AuthCenter-v2&BillingCenter`｜只读基线：`D:\Code\accounts`、`AuthCenterV2/`、`BillingCenter/docs/`、`BillingCenter/src/`。

---

## 1. 核验范围、约束与结论摘要

### 1.1 执行边界
- **写入范围**：仅本文件（`BillingCenter/docs/ops/ui-design.md`）与独立本地配对实验目录（`BillingCenter/experiments/astryx-vue/`）。
- **未改动文件**：未改动 `D:\Code\accounts`、`AuthCenterV2/`、`BillingCenter/package.json`、`BillingCenter/package-lock.json`、`BillingCenter/src/` 及公开文档；未接触 `design/secret.txt`、任何 `.env*` 环境文件或真实用户数据；未执行全局安装、发布或部署。
- **遵循规范**：`C:\Users\Qwer\.codex\AGENTS.md`（Lucide 图标优先、impeccable 设计标准、Modern Web Guidance 现代原生 Web 模式），现有 AuthCenter React 保持不变。

### 1.2 核心结论（TL;DR）
1. **视觉体系**：BillingCenter 应以 **AuthCenter 现有语义 Token 体系**（`--bg`/`--surface`/`--surface-alt`/`--text-*`/`--border`/`--primary: #1677ff` 浅色、`#2f81ff` 深色、`data-theme` + `auth_center_theme` 键）为统一视觉权威，但**不得照搬** AuthCenter 中遗留的 Tailwind `!important` 覆盖规则、无无障碍语义的自定义 `div` 弹窗及未接入 `prefers-reduced-motion` 的 React 动效。
2. **Meta 官方 Astryx vs 社区 `@astryx-vue`**：
   - Meta 官方 Astryx（`github.com/meta/astryx`，`@astryxdesign/core@0.7.18`，MIT，周下载 825,247）仅支持 **React ≥ 19 + StyleX**，无官方 Vue 适配。
   - 社区 `@astryx-vue/core@0.43.1` 与 `@astryx-vue/themes@0.43.1`（`github.com/astryx-vue/astryx-vue`，MIT，周下载 9,373 / 8,537）组件工程完成度较高（例如原生 `<dialog>` + 焦点回还 + `prefers-reduced-motion` 检测），但属于**单个人维护者（`shen_qing_chuan`）的非官方 0.x 高频迭代项目**（54 天发布 117 版），且在配对实测中暴露出 **4 项决定性工程限制**：
     1. **体积膨胀 10×–34×**：仅引入 6 个基础组件（Button/TextInput/Dialog/Table/SideNav/TabList）+ `neutral.css`，JS 达 **931.5 KB raw / 298.3 KB gzip / 246.1 KB br**（基线 79.2 KB raw / 30.9 KB gzip），CSS 达 **298.4 KB raw / 62.5 KB gzip**（基线 8.6 KB raw / 2.4 KB gzip），另强绑 **70 个字体文件（734.5 KB）**，总产物 **1,965.5 KB vs 88.6 KB（22.2×）**。
     2. **Vite 6 开箱构建失败**：`@astryx-vue/themes@0.43.1` 的 `exports["./*.css"]` 在 Vite 6.4.6 下解析返回 `null`，必须加 `resolve.alias` 才能编译。
     3. **旧浏览器/内嵌 WebView 暗色兼容风险**：`neutral.css` 内含 331 处原生 CSS `light-dark()` 且无 `@media (prefers-color-scheme)` 回退（仅支持 Chrome 123+ / Safari 17.5+ / Firefox 120+）。
     4. **交互密度与响应式偏差**：默认控件高度为 **32px**（低于 AuthCenter 规范的 **40–44px**）；`SideNav` 固定 260px；`Table` 在 320px 视口默认等分列宽压缩至 **60px × 96px** 表头。
3. **最终选型建议**：**全线不以 `@astryx-vue/core` / `@astryx-vue/themes` 作为 BillingCenter 基础 UI 库**。Billing 用户端、Store、AdminDash 均采用 **Vue 3 + TypeScript + AuthCenter 语义 CSS Tokens + 原生 `<dialog>`（遵循 Modern Web Guidance）+ `@lucide/vue`** 的轻量自研原语；Dev Docs 与 User Docs 保持**零 JS 静态 HTML + 严格 CSP**，仅将 `BillingCenter/src/docs.css` 统一到 AuthCenter 语义色板并补齐深色模式。

---

## 2. AuthCenter 现有 UI 实证核验与复用计划

### 2.1 `D:\Code\accounts` 与 `AuthCenterV2/` 快照差异（实证）
对两个目录的 47 个 `src/` 文件及根目录配置文件做 SHA-256 与忽略 CRLF/LF 后的内容比对，发现绝大多数文件完全一致（仅换行符差异），但有 **2 处实质内容漂移**：

| 文件 | `D:\Code\accounts`（较新权威源） | `AuthCenterV2/`（旧快照） | 影响与处理 |
|---|---|---|---|
| `index.html` | 82 行：支持 `?theme=light\|dark` URL 覆盖（嵌入端如微信小程序），并含 `/login`、`/register` 的 `#auth-boot` 8s 超时恢复提示与 `<noscript>`（L10–L40, L53–L58, L77–L78） | 50 行：无 `?theme=` 参数解析，无 `#auth-boot` 与 `<noscript>`（L8–L16, L46） | BillingCenter 承接嵌入式/跨站跳转时，**应复用 `D:\Code\accounts` 版本的 `?theme=` 优先协议**；后续 AuthCenterV2 同步源码时需注意回补。 |
| `src/theme.tsx` | 54 行：`getInitialTheme()` 先读 `?theme=light\|dark` 再读 `localStorage('auth_center_theme')` 最后读 `prefers-color-scheme`（L11–L18） | 50 行：未读取 `?theme=` 查询参数（L8–L15） | 同上，Billing Vue 的主题初始化函数应与 `D:\Code\accounts/src/theme.tsx:8-19` 完全同构。 |

### 2.2 资产、Tokens、字体、布局、主题、响应与动效核验表

| 维度 | 源码实证路径与行号 | 实证现状 | BillingCenter 复用计划 |
|---|---|---|---|
| **静态资产** | `D:\Code\accounts\public\auth-center-hero.webp` (212,776 B)<br>`public/preview/aperture-field-dark.webp` (93,304 B)<br>`public/preview/aperture-field-light.webp` (96,224 B)<br>`public/preview/redline-field.webp` (95,110 B)<br>`index.html:60-61`（inline SVG shield favicon `#10B981`） | 仅 4 张 WebP（1 张登录落地页配图 + 3 张 Test Identity Preview 专用背景）和 1 个内联盾牌 SVG favicon。 | **不跨项目复制** AuthCenter 背景图；Billing 使用独立品牌图标（Lucide/自绘矢量），复用同款简洁内联 SVG favicon 策略。 |
| **语义 Tokens** | `D:\Code\accounts\src\index.css:3-49`<br>`design_tokens.json:27-135`<br>`tailwind_theme_preset.json:1-29`<br>`skill/authcenter-theme-system/SKILL.md:16-63` | 浅色：`--bg:#f5f5f5`, `--surface:#ffffff`, `--surface-alt:#f8f8f8`, `--text-primary:#111111`, `--text-secondary:#666666`, `--text-tertiary:#8a8a8a`, `--border:#e6e6e6`, `--divider:#efefef`, `--primary:#1677ff`（hover `#0f67e6` / active `#0b57c4`）, `--success:#18a058`, `--warning:#f5a623`, `--danger:#e5484d`, 圆角 `10/12/16/20px`。<br>深色（`[data-theme='dark']`）：`--bg:#0b0b0c`, `--surface:#141416`, `--surface-alt:#1a1b1e`, `--text-primary:#f5f5f5`, `--text-secondary:#b5b5b8`, `--border:#2a2b2f`, `--primary:#2f81ff`。 | **直接作为 BillingCenter 统一 Token 基线**。微调项：浅色 `--text-tertiary` 从 `#8a8a8a` 收紧到 `#717171`、浅色 `--warning`/`--danger` 收紧以稳定满足 WCAG AA（≥4.5:1），并补充根级 `color-scheme: light dark` 与 `:root[data-theme='light'|'dark']`（遵循 Modern Web Guidance）。 |
| **遗留覆盖层** | `D:\Code\accounts\src\index.css:375-485` | 大量 `.dashboard-theme .bg-purple-600`, `.text-white`, `.bg-\[\#0B0F19\]` 等 `!important` 历史迁移补丁。 | **禁止复用**。Billing Vue 为全新前端，组件直接消费语义 Token。 |
| **字体体系** | `D:\Code\accounts\src\index.css:27`（`--font-sans: Inter, ui-sans-serif, system-ui...`）<br>`src/landing.css:48,119,127`（Georgia serif）<br>`src/index.css:512,591,839`（Impact/Arial Narrow/ui-monospace，仅用于 preview-redline）<br>`BillingCenter/src/docs.css:3,21`（`system-ui` + `ui-monospace`） | AuthCenter 声明了 `Inter` 但**未引入任何 `@font-face` 或 Google Fonts 链接**，实际渲染走系统无衬线栈；技术栈/金额/倒计时在 `index.css:606,972` 使用 `font-variant-numeric: tabular-nums`。 | **复用系统字体栈 + 严格 `tabular-nums`**（面向 `.com`/`.cn` 双域零外链字体延迟、兼容 CSP）；代码与配额/账单数字统一 `ui-monospace` + `tabular-nums`。 |
| **布局与导航** | `D:\Code\accounts\src\App.tsx:850-930`（`fixed inset-0 flex-col md:flex-row`，280px `.ui-shell-sidebar` + `.ui-nav-pill[data-active]` + 独立滚动 `<main>`）<br>`src/userPortal.tsx:126-151`（`max-w-5xl` 顶栏工作区）<br>`src/DocsPages.tsx:1-85` & `src/docs.css:1-79`（双栏 sticky 侧栏）<br>`BillingCenter/src/docs.css:7-27` & `src/index.mjs:16`（零 JS + `default-src 'none'; style-src 'self'`） | Admin 采用 280px 左侧栏 + 移动端顶部横向滚动导航；普通用户采用单列卡片流；Billing 现有 Docs 已有无 JS 静态 HTML 与强 CSP，但配色偏离为绿色（`--paper:#f6f8f4; --link:#07564c`，仅浅色）。 | **复用结构骨架**：AdminDash 复用左侧栏（桌面 248–260px）+ 移动端横向导航；Billing 用户端复用单列/三栏配额条 + `max-w-5xl` 工作区；Billing Docs 保持零 JS 与严格 CSP，仅将 `BillingCenter/src/docs.css` 切回 AuthCenter 中性+蓝色 Token 并补深色模式。 |
| **主题切换** | `D:\Code\accounts\index.html:8-16,42-45`<br>`src/theme.tsx:4-54`（`THEME_STORAGE_KEY = 'auth_center_theme'`，`ThemeToggle` 胶囊双态按钮） | 首屏内联脚本在渲染前设置 `document.documentElement.dataset.theme` 避免闪烁，持久化键名 `auth_center_theme`。 | **完整复用协议**：共享 `?theme=` → `localStorage('auth_center_theme')` → `prefers-color-scheme` 优先级，并补充 `<meta name="color-scheme" content="light dark">` 与 `matchMedia.addEventListener('change')`。 |
| **响应式断点** | `src/index.css:132,858,1131`（`640px`）<br>`src/landing.css:372,380,393`（`900px`/`700px`/`380px`）<br>`src/docs.css:66`（`750px`）<br>`BillingCenter/src/docs.css:24`（`45rem`/720px）<br>`src/EmailAuthPages.tsx:1009` & `PermissionMatrix.tsx:439`（表格 `min-w-[920px~980px]`） | 核心断点集中在 380px / 640px / 750–768px / 900px；数据表格通过外层 `overflow-x-auto` 容器保底不撑破视口。 | **统一标准断点**：桌面 ≥1024px、平板/窄屏 760px、移动 ≤640px、极窄 320–380px；所有交互触控目标保持 ≥44px（与 `ai_agent_ui_brief.json:13` 一致）；表格容器强制可水平滚动 + 键盘可聚焦（`tabindex="0"`）或移动端卡片视图。 |
| **动效与无障碍** | `D:\Code\accounts\package.json:30`（`motion: ^12.23.24`）<br>`src/App.tsx:265-311`（`DashboardModalLayer`）<br>`src/UserHome.tsx:57-89`（`Modal`）<br>`src/index.css:219,244,881-891,1143-1149` | **核验发现 3 处无障碍与动效缺口**：<br>1. 全局 15 个组件使用 `motion/react`，但全仓 **0 处** `MotionConfig reducedMotion="user"` 或 `useReducedMotion`，且 `.dashboard-theme` CSS 过渡无 `prefers-reduced-motion` 分支。<br>2. `App.tsx:265-311` 与 `UserHome.tsx:57-89` 均以 `createPortal` + `motion.div` 实现弹窗，全仓 **0 处** `role="dialog"`、`aria-modal`、`Escape` 监听或焦点回还；且 `App.tsx:292` 硬编码 `bg-[#0B0F19] text-white`。<br>3. `App.tsx:255-261` 以 `body.position = fixed` 锁滚，易引发布局抖动。 | **不照搬实现，全面升级为 Modern Web Guidance 标准**：<br>1. Billing Vue 弹窗全部使用原生 `<dialog>` + `showModal()` + `dialog:modal { overscroll-behavior: contain }` + `dialog::backdrop { overflow: hidden; overscroll-behavior: contain }` + `closedby="any"`（附 Safari 指针回退），自动获得焦点隔离、`Esc` 关闭、焦点回还与顶层渲染。<br>2. 空间位移/缩放动效一律置于 `@media (prefers-reduced-motion: no-preference)` 内，默认静态可达终态；不引入 `motion` 重型运行库。 |
| **图标库** | `D:\Code\accounts\package.json:29`（`lucide-react: ^0.546.0`）<br>`design_tokens.json:237-252`（16–20px, stroke 1.75） | 全站统一使用 Lucide；`UserHome.tsx:147` 仅一处命令式弹窗手写 SVG。 | **保持 Lucide 统一视觉**：注意 npm 实测显示 `lucide-vue-next@0.546.0` 已标记 deprecated（提示迁移 `@lucide/vue`），BillingCenter 正式工程直接安装 `@lucide/vue`（Tabler 仅作无对应图标时的回退）。 |

---

## 3. Meta 官方 Astryx 与社区 `@astryx-vue` 实证研究

所有包元数据均于 2026-12-05 通过 `npm view`、`api.npmjs.org` 及安装后的本地 `node_modules` 文件核验（GitHub REST API 匿名接口受限于 403 限流，已结合 npm 仓库字段、包内 `LICENSE`/`README.md` 与公开搜索交叉核对）。

### 3.1 归属、版本、许可证与维护对比

| 维度 | Meta 官方 Astryx | 社区 `@astryx-vue/core` & `@astryx-vue/themes` |
|---|---|---|
| **归属与定位** | Meta 官方开源（`github.com/meta/astryx`）；npm 维护者包含 `astryxdesignteam <astryxdesign@meta.com>`、`fb <opensource+npm@fb.com>`、`liyaguo <liya@meta.com>` 等 5 人 | **非官方个人社区移植**（`github.com/astryx-vue/astryx-vue`，主页 `https://astryx-vue.pages.dev`）；README 与 description 明确声明 `"unofficial astryx-vue port of Astryx. Not affiliated with Meta."` |
| **维护者（Bus Factor）** | Meta 官方团队多人维护 | **单人维护**：仅 `shen_qing_chuan <shen_qing_chuan@163.com>`（通过 GitHub Actions OIDC trusted publisher 发版） |
| **精确版本（2026-12-05）** | `@astryxdesign/core@0.7.18`<br>`@astryxdesign/theme-neutral@0.7.18` | `@astryx-vue/core@0.43.1`<br>`@astryx-vue/themes@0.43.1`<br>`@astryx-vue/cli@0.9.8` |
| **发布周期与稳定性** | 创建于 `2026-06-24`，最新 `2026-12-04`；仍处 `0.7.x` | 创建于 `2026-10-11`，最新 `2026-12-04`；**54 天内发布 117 个版本**（11 月 26–28 日 3 天内连发 `0.10.0`→`0.42.3`），API 仍处高速演进的 0.x 阶段 |
| **npm 周下载量**（2026-11-27–12-03） | `@astryxdesign/core`: **825,247** | `@astryx-vue/core`: **9,373**；`@astryx-vue/themes`: **8,537** |
| **许可证核验** | **MIT**（npm `license: "MIT"`） | **MIT**（已实读本地 `node_modules/@astryx-vue/core/LICENSE` 与 `themes/LICENSE`，均标注 `Copyright (c) 2026 astryx-vue contributors`，附 `THIRD_PARTY_NOTICES.md`） |
| **框架与 Peer 依赖** | `react >=19.0.0`, `react-dom >=19.0.0`, `@stylexjs/stylex ^0.19.0`（纯 React，不支持 Vue） | `peerDependencies: { "vue": "^3.5.0" }`（无需 StyleX 或 UnoCSS） |
| **包体与传递依赖** | `@astryxdesign/core` unpacked **34.2 MB**（5,387 files）；依赖 `intl-messageformat` | `@astryx-vue/core` unpacked **10.1 MB**（924 files），含 5 个直接依赖：`overlayscrollbars`、`@internationalized/date`、`mdast-util-from-markdown`、`mdast-util-gfm`、`micromark-extension-gfm`。<br>`@astryx-vue/themes` unpacked 475 KB，但直接依赖 **14 个 `@fontsource/*` 字体包**（安装后共引入 114 个 npm 包）。 |

### 3.2 主题系统实证核验（`@astryx-vue/themes@0.43.1`）
- **机制**：基于 CSS Cascade Layers（`@layer astryx.reset, astryx.tokens, astryx.base, astryx.components, astryx.overrides`）与语义变量 `--astryx-*`，通过 `[data-astryx-theme='neutral']` 和 `[data-astryx-color-mode='light'|'dark']` 切换；内置 `neutral`/`butter`/`chocolate`/`gothic`/`matcha`/`stone`/`y2k` 7 套可见主题（另含 `data.css`）。
- **已验证缺陷 1 — Vite 6 导出解析失败**：`node_modules/@astryx-vue/themes/package.json:27-37` 声明 `"./*.css": { "types": "./css.d.ts", "default": "./*.css" }`，在 Vite `6.4.6` 下执行 `import '@astryx-vue/themes/neutral.css'` 报错 `Rollup failed to resolve import`（`pluginContainer.resolveId` 返回 `null`），必须手动添加正则 `resolve.alias` 绕过。
- **已验证缺陷 2 — 全量字体与组件样式强绑**：`neutral.css` 第 2 行直接 `@import './fonts.css'`（加载 Figtree 6 个字重/斜体 + JetBrains Mono 5 个字重/斜体），并无条件导入全部 54 个组件主题表（含未使用的 `chat.css`、`code.css` 等），最终产出 **42 条 `@font-face` 与 70 个 `.woff/.woff2` 文件（734.5 KB）**（含西里尔、希腊、越南语子集）。
- **已验证缺陷 3 — `light-dark()` 无回退**：实测产物 CSS 中含 **331 处 `light-dark(...)`**，未提供 `@media (prefers-color-scheme: dark)` 回退；在 Safari <17.5、Chrome <123 或旧版微信/QQ 内嵌 WebView 中颜色变量将失效。
- **已验证缺陷 4 — 品牌色桥接陷阱**：在 `@layer astryx.overrides` 中仅覆盖 `--astryx-color-accent: light-dark(#1677ff, #2f81ff)` 时，浅色按钮生效为 `#1677ff`，但暗色下 `Button` 实测仍渲染为 `rgb(22, 119, 255)`（未切换 `#2f81ff`），说明覆盖需逐组件核对专属变量而非只改顶层 `--astryx-color-accent`。

### 3.3 五类核心组件源码与 API 实证核验（`@astryx-vue/core@0.43.1`）

| 组件类别 | 导出路径 | 源码/类型实证能力 | 实证优点 | 实证缺陷 / 适配成本 |
|---|---|---|---|---|
| **Button** | `@astryx-vue/core/Button` | `label`（必填）、`variant`（`primary`/`secondary`/`destructive`/`ghost`）、`size`（`sm`/`md`/`lg`）、`icon`、`isLoading`、`clickAction` 异步防重 | 异步 `clickAction` 内置 loading 状态与 live-region；支持图标组件传入 | 默认 `md` 高度仅 **32px**（实测 `btnHeight: 32`），`lg` 仅 36px，不满足 AuthCenter 40–44px 规范；暗色主按钮需额外覆盖按钮变量 |
| **文本输入** | `@astryx-vue/core/TextInput` | `v-model`、`label`、`placeholder`、`startIcon`、`hasClear`、`status`、`isLoading`、`size` | 自带清除按钮、校验状态与 `Field` 标签绑定 | 默认高度偏紧凑（实测内部 `<input>` 高 20px、外框 32px），与 AuthCenter 44px 输入框节奏不齐 |
| **Dialog** | `@astryx-vue/core/Dialog` | `Dialog` + `DialogHeader`；`isOpen`、`@openChange`、`purpose`（`required`/`form`/`info`）、`variant`（`standard`/`fullscreen`）、`width`/`maxHeight` | **质量最佳的组件**：底层使用原生 `<dialog>` + `showModal()`，自动绑定 `aria-labelledby`，内置 `trackLayerFocus`/`returnFocus` 与 `REDUCED_MOTION_QUERY`；浏览器实测打开→焦点入内→Tab 循环→Escape 关闭→焦点准确回到触发按钮 | 单独使用仍依赖主题 CSS 与公共 chunk；同样功能用原生 `<dialog>` + 30 行 CSS/TS 在基线中已 100% 达成 |
| **数据表格** | `@astryx-vue/core/Table` | `Table` + 20+ 组合式插件（`useTableSortable`、`useTableFiltering`、`useTablePagination`、`useTableColumnResize`、`useTableStickyColumns`、`useTableRowsVirtualization`、`useTableSelection` 等） | 企业级表格插件模型完整，支持 `aria-rowindex`/`aria-rowcount` 与自定义 `renderCell` | **1. 体积失控**：即使仅用最基础 `<Table :data :columns>` 子路径导入，共享 chunk 仍把 `astryx-calendar` 等大量无关模块带入，使总 JS 暴涨至 **931.5 KB**。<br>**2. 窄屏挤压**：在 320px 视口默认按等分比例排版，实测 5 列表头被压成 **60px × 96px**，必须显式写 `pixel()` 列宽或移动端独立卡片布局 |
| **导航** | `@astryx-vue/core/SideNav`<br>`@astryx-vue/core/TabList`<br>`TopNav`、`MobileNav` | `SideNav`/`SideNavItem` 支持折叠/拖拽调宽；`TabList`/`Tab` 支持 WAI-ARIA `tablist`、键盘方向键与 `overflow="auto"` 横向滚动 | 键盘交互与溢出处理完备 | `SideNav` 默认自定宽度 **260px**（外层网格 248px 时出现 12px 重叠）；默认项高 **32px**，需重写桌面/移动切换布局 |

---

## 4. 本地配对 Vue/Vite 构建实验与浏览器实测

### 4.1 实验结构与复现命令
- 实验路径：`D:\Code\AuthCenter-v2&BillingCenter\BillingCenter\experiments\astryx-vue\`（独立 `package.json` + `.gitignore`，未写入 `BillingCenter` 根 `package.json` 或 workspaces）。
- 相同条件：同一 Vue `3.5.x` + Vite `6.4.6` + TypeScript `5.8.3` + `lucide-vue-next`（图标仅作同口径对照，正式工程改用 `@lucide/vue`）+ 同一套 Billing 业务数据（`src/shared-data.ts`：5h/7d 剩余百分比与重置时间、独立 Extra AI Credits、4 条应用权益记录、文本筛选、Tab 过滤、15 天退役确认弹窗、浅/深色切换）。
  - **Astryx 组**：`astryx.html` + `src/AstryxDemo.vue`（子路径引入 `@astryx-vue/core/{Button,TextInput,Dialog,Table,SideNav,TabList}` + `@astryx-vue/themes/neutral.css`）→ `dist-astryx/`。
  - **配对基线组**：`baseline.html` + `src/BaselineDemo.vue` + `src/tokens.css`（纯 Vue 3 + AuthCenter 语义 Token + 原生 `<dialog>`，遵循 Modern Web Guidance）→ `dist-baseline/`。
- 复现命令（PowerShell）：
  ```powershell
  Set-Location 'D:\Code\AuthCenter-v2&BillingCenter\BillingCenter\experiments\astryx-vue'
  npm.cmd install --no-audit --no-fund --workspaces=false
  node scripts/measure.mjs
  # 本地双页预览服务（端口 4179）：/astryx/ 与 /baseline/
  node scripts/serve.mjs
  ```
  > 注：因父目录名含 `&`（`AuthCenter-v2&BillingCenter`），Windows `cmd.exe` 执行 `npx` shim 会截断路径，故 `scripts/measure.mjs` 直接通过 `process.execPath` 调用 `./node_modules/vite/bin/vite.js`。

### 4.2 产物原始 / gzip / brotli 体积对比（实测精确字节）

| 资产分类 | 配对基线 (`dist-baseline`)<br>Raw / Gzip(9) / Brotli(11) | `@astryx-vue` (`dist-astryx`)<br>Raw / Gzip(9) / Brotli(11) | 膨胀倍数 (Astryx / 基线) |
|---|---:|---:|---:|
| **JS** | 79,154 B / 30,897 B / 27,866 B (1 file) | **931,539 B / 298,270 B / 246,129 B** (1 file) | **11.77× / 9.65× / 8.83×** |
| **CSS** | 8,583 B / 2,409 B / 2,077 B (1 file) | **298,444 B / 62,538 B / 55,742 B** (1 file) | **34.77× / 25.96× / 26.84×** |
| **HTML** | 902 B / 519 B / 353 B (1 file) | 975 B / 531 B / 369 B (1 file) | 1.08× / 1.02× / 1.05× |
| **代码小计 (JS+CSS+HTML)** | **88,639 B / 33,825 B / 30,296 B** | **1,230,958 B / 361,339 B / 302,240 B** | **13.89× / 10.68× / 9.98×** |
| **字体资源** | **0 B** (0 files) | **734,492 B** raw / 733,806 B gz / 729,929 B br (70 files) | +734.5 KB |
| **总产物 (`dist/`)** | **88,639 B / 33,825 B / 30,296 B** (3 files) | **1,965,450 B / 1,095,145 B / 1,032,169 B** (73 files) | **22.17× / 32.38× / 34.07×** |

### 4.3 真实浏览器核验矩阵（T3 Chromium Preview）

| 核验项 | `@astryx-vue` (`/astryx/`) 实测结果 | 配对基线 (`/baseline/`) 实测结果 |
|---|---|---|
| **Console / 网络请求** | 0 报错；首次加载 7 个请求（HTML + CSS + JS + 4 个 Figtree Latin woff2） | 0 报错；首次加载 3 个请求（HTML + CSS + JS，0 字体请求） |
| **键盘打开 & 初始焦点** | 通过：`dialog.open === true`，`aria-labelledby` 正确，焦点进入对话框内标题容器 | 通过：`dialog.open === true`，`aria-labelledby` 正确，初始焦点落在安全操作 `Cancel` 按钮（符合 Modern Web Guidance 破坏性确认规范） |
| **对话框内 Tab 焦点** | 通过：`Tab` 移至对话框内 `Close` 按钮（`insideDialog: true`） | 通过：`Tab` 移至 `Schedule Retirement` 按钮（`insideDialog: true`） |
| **Escape 关闭 & 焦点回还** | 通过：`Escape` 关闭对话框，焦点自动回到触发按钮 `Preview Retirement` | 通过：`Escape` 关闭对话框，焦点自动回到触发按钮 `Preview Retirement` |
| **桌面 (1280×800)** | 页面无横向溢出（`overflowX: 0`）；但 `SideNav` 260px 超出 248px 网格列 12px，且主按钮高仅 **32px** | 无横向溢出（`overflowX: 0`）；侧栏、按钮、输入框高度全部 **44px**，布局对齐 |
| **移动 390×844** | 页面无横向溢出（`docOverflowX <= 0`）；导航切换为顶部 `TabList` | 无横向溢出（`docOverflowX <= 0`）；表格容器启用横向滚动，列宽保持 105–134px 可读 |
| **极窄 320×568** | 页面无横向溢出，但 `Table` 5 列被挤至 **60px × 96px** 竖排表头，不可横向滚动 | 无横向溢出；按钮高 44px；表格保持 `tableScrollable: true` 与可读列宽（105–134px） |
| **浅色 / 深色模式** | `color-scheme` 与背景正确切换（`#f5f5f5` ↔ `#0b0b0c`），但暗色主按钮停留 `#1677ff` 未切到 `#2f81ff`；强依赖 `light-dark()` | 浅/深色完全对齐 AuthCenter（`#f5f5f5`/`#111111` ↔ `#0b0b0c`/`#f5f5f5`，暗色主按钮 `#2f81ff`），自动同步 `localStorage('auth_center_theme')` 且兼容旧浏览器 |
| **`prefers-reduced-motion`** | 源码含 100 处检测、已构建 CSS 含 30 处（运行时 DOM `styleSheets` 检出 22 条顶层规则），`Dialog-YHm_AxCR.js:25,134-140` 动态检测 `matchMedia` | `src/tokens.css` 遵循 Modern Web Guidance，所有位移/缩放与 `<dialog>` 入场过渡均包裹在 `@media (prefers-reduced-motion: no-preference)` 内，默认无空间动效（静态可达终态） |

---

## 5. 各产品面采用 / 不采用范围与架构落地建议

| 产品面 | 技术栈 | `@astryx-vue` 结论 | 推荐实现方案与核心约束 |
|---|---|---|---|
| **AuthCenter** (`accounts.aryuki.com/.cn`) | **保留现有 React 19 + Vite + Hono** | **不采用**（含官方 `@astryxdesign/core` 也不引入） | 保持现有 React 与 Tailwind 4；同步 `D:\Code\accounts` 的 `?theme=` 与 `#auth-boot` 补丁；后续 V2 迭代中仅为弹窗补原生 `<dialog>` 或 ARIA/Esc/焦点管理，并加 `MotionConfig reducedMotion="user"`。 |
| **Billing 用户端** (`billing.aryuki.com/.cn`：Overview / Usage / Subscriptions / Transactions / My Apps / Reset Cards / Settings) | **Vue 3 + TypeScript + Vite** | **不采用** | 采用 **AuthCenter 语义 CSS Tokens + 自研轻量 Vue 3 原语**（`UiButton`, `UiInput`, `UiDialog` 原生 `<dialog>`, `UiTabs`, `UiTable` 响应式滚动/移动卡片）+ `@lucide/vue`。强约束：5h/Weekly 仅展示剩余百分比与重置时间，Extra AI Credits 独立卡片展示可用余额，不混入套餐进度条；全交互 ≥44px 触控目标；首屏目标 ≤50 KB gzip。 |
| **AdminDash** (Billing Admin：Users / Products & Prices / Orders / Gifts / Registration Gifts / Reset Cards / Models & Rate Limits / Meters / Risk & Audit / Reconciliation / System Health) | **Vue 3 + TypeScript + Vite** | **默认不采用**（不整库引入） | 复用上述同一套 Vue 3 语义原语与原生 `<dialog>`（高风险操作如 App 类型变更影响预览、15 天商品退役确认强制焦点落安全取消键）；复杂数据表格按需选用轻量 headless 方案（如 `@tanstack/vue-table`，零样式锁定、可配显式列宽/排序/筛选），避免 300 KB gzip 运行时与单维护者 0.x 升级风险。 |
| **Store** (公开目录 / 买断 App / 会员 / Credits / 存储扩容 / 托管 Checkout 跳转) | **Vue 3 + TypeScript + Vite** | **严格不采用** | 面向 `.com`/`.cn` 双域公网访客与移动端 320–390px 弱网首屏，严禁携带 1.9 MB 产物与 70 个字体文件；采用轻量自研 Vue 3 + AuthCenter Token 基线 + 清晰价格/权益层级与 Stripe 托管 Checkout 跳转。 |
| **Dev Docs** (`/dev/docs*`) | **零 JS 静态 HTML（`scripts/build-docs.mjs` + Worker ASSETS）** | **严格不采用** | 保持 `BillingCenter/src/index.mjs:16` 的零 JS 严格 CSP（`default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'`）；仅将 `BillingCenter/src/docs.css` 绿色变量替换为 AuthCenter 中性+蓝 Token，并补 `@media (prefers-color-scheme: dark)` 与 `color-scheme: light dark`（无需 JS 切换脚本即可跟随系统深浅色）。 |
| **User Docs** (`/user/docs*`) | **零 JS 静态 HTML（`scripts/build-docs.mjs` + Worker ASSETS）** | **严格不采用** | 同 Dev Docs：零客户端框架、零外部字体、严格 CSP、统一 AuthCenter 语义 Token 与深浅色媒体查询，确保阅读行宽 65–75ch 与移动端单列清晰排版。 |

---

## 6. 已做 / 未验结论与关键限制

### 6.1 已实证完成
- 完成 `D:\Code\accounts` 与 `AuthCenterV2` 全量 UI 资产、Tokens、字体、布局、主题、断点、动效与无障碍缺口的逐行源码核验，并定位两处实质版本漂移（`index.html`、`src/theme.tsx`）。
- 完成 Meta 官方 `@astryxdesign/core@0.7.18` 与社区 `@astryx-vue/core@0.43.1` / `@astryx-vue/themes@0.43.1` 的 npm 注册表、MIT `LICENSE` 原文、依赖树、导出表、主题 CSS 与 5 类核心组件源码/类型核验。
- 在隔离目录 `BillingCenter/experiments/astryx-vue/` 完成单个最小配对 Vue 3 / Vite 6 构建与字节级 Raw/Gzip/Brotli 基准测试。
- 在真实 Chromium 浏览器（T3 Preview）完成双版本 1280×800 / 390×844 / 320×568、浅/深色切换、Dialog 键盘焦点/Tab/Escape/焦点回还核验。

### 6.2 未验事项与关键限制
1. **OS 级 `prefers-reduced-motion: reduce` 实时渲染帧验证未在预览器内切换**：T3 `preview_*` 工具未提供 `emulateMedia({ reducedMotion: 'reduce' })` 接口，因此本轮对 `prefers-reduced-motion` 的验证停留在**源码 + 构建后 CSS + 运行时 `document.styleSheets` 规则核验**，未在浏览器内切到系统级 reduced-motion 状态做视觉帧对比。
2. **真机 Safari / 旧版微信 & QQ 内嵌 WebView 未实测**：`light-dark()` 与 `<dialog closedby="any">` 的兼容性结论依据 Modern Web Guidance / Baseline 数据及源码检查（已确认 `@astryx-vue/themes` 无 `light-dark()` 回退，配对基线已为 `closedby="any"` 加指针回退），但未在真实 iOS Safari <17.5 或微信 WebView 中实机运行。
3. **GitHub 仓库提交/Issue 统计受限**：本机匿名访问 `api.github.com` 返回 HTTP 403 限流，社区仓库活跃度与版本频率以 **npm 注册表精确发布时间线（117 版 / 54 天）与下载量** 为第一手实证依据，辅以公开索引核对。
4. **`@astryx-vue/themes` 仅导入单组件 CSS 裁剪变体未另建实验**：按“只做单个最小实验”约束，实验使用官方 README 推荐的标准入口 `@astryx-vue/themes/neutral.css` + 子路径组件导入；即使手动剔除 `fonts.css` 与未使用组件表，核心 JS 仍因内部共享 chunk 达 **931.5 KB raw / 298.3 KB gzip**，不改变“不采用”的根本结论。
5. **图标包版本提示**：实验为与 AuthCenter 对齐安装了 `lucide-vue-next@0.546.0`，npm 提示该包已弃用并迁移至 `@lucide/vue`；后续 BillingCenter 正式工程请直接采用 `@lucide/vue`。

## 7. 主 Agent 集成复核（专项原始观察之后）

- 两个 Billing 文档入口已改用 Auth 灰阶和品牌蓝，并保留缘于 CSP 的静态零 JS 方式。Chrome 本地检查 320、390 和 1280 CSS px、深浅主题与正文跳过链接。
- Auth 的本地副本已同步原工作树的主题 URL 覆盖与启动故障提示，原工作树保留原状。Chrome 与 Playwright 本地实测主题优先级和中断入口脚本的恢复状态。
- Chrome DevTools 的系统级 reduced-motion 仿真补验了隔离试验的两套原生弹窗。320 CSS px 样本中均可用 Tab/Escape 且焦点回还，自有基线打开后零活动动画，Astryx 候选观察到一个活动动画。真机旧浏览器继续排在正式前端验收。
