# LiteDesk

> 轻量、现代、面向科研与多终端 AI Agent 工作流的本地桌面工作台（Tauri v2 + Rust + React + CodeMirror 6 + Dockview + ConPTY）

**LiteDesk** 专为 **16 GB 内存 Windows 笔记本** 设计：保留最核心的 **文件树 + 多格式文档预览与轻量编辑 + 原生 PowerShell 多终端**，把编译、运行、Git 与 AI Agent 全部留给终端，避免 Electron/IDE 动辄数 GB 的内存开销。

* **单文件体积极小**：发布版 `LiteDesk.exe` 仅约 **9 MB**（复用 Windows 11 系统自带 Edge WebView2，无需安装额外运行时）。
* **极低内存占用**：打开百 GB 级别工作区实测总独占内存仅 **~260 MB**（Rust 主进程约 14 MB），所有重型预览器（PDF / Office / ZIP / LaTeX 词库）均**按需懒加载**，关闭标签页即释放。

---

## 核心特性

### 1. 自由窗口排版 & 类 VS Code 现代质感
* **无边框一体化标题栏**：支持自适应窄屏布局、双击最大化、拖拽移动，内置浅色（Light Modern）与深色（Dark Modern）双主题。
* **自由拖拽分栏（Dockview）**：文件与终端均为平等标签页，可随意拖拽排序或向任意方向分屏；标签右键支持 `向右分屏`、`向下分屏`、`移动到新窗口`、`在文件资源管理器中打开`、`复制路径` 等操作。
* **极速懒加载文件树**：按需读取已展开目录，不做全盘监听；支持 `Ctrl+P` 快速模糊搜索文件、`Ctrl+Shift+F` 全局跨文件内容搜索。

### 2. 多格式文件编辑、补全与预览
* **全功能轻量编辑器（CodeMirror 6）**：多光标、查找与正则替换（`Ctrl+F` / `Ctrl+H`）、代码折叠、括号匹配、外部修改自动重载（配合终端 AI Agent 改代码实时同步）。
* **VS Code 风格补全与快捷键**：
  * 同文件与已打开文件的英文单词/符号智能补全，`Tab` / `Enter` 确认；
  * **Markdown (`.md`)**：`源码 / 分栏 / 预览` 三模式切换、双向同步滚动、KaTeX 数学公式、`\` KaTeX 命令补全（带 Unicode 符号提示）、`/` 快捷斜杠命令、`Ctrl+Alt+A` 公式模板弹窗、`Ctrl+Alt+M` / `Ctrl+Alt+F` 与 `F13`–`F17` 成对包裹；
  * **LaTeX (`.tex` / `.bib` / `.cls` / `.sty`)**：命令/环境补全 + 一键右分栏「对照 PDF」刷新；
  * **HTML (`.html` / `.htm`)**：沙箱隔离的 `源码 / 分栏 / 实时预览` + 双向同步滚动；
  * **代码与数据**：`.py`、`.c`/`.cpp`/`.h`、`.hs`、`.json`/`.jsonl`、`.yaml`、`.toml`、`.ps1`/`.sh`、`.sql`、`.js`/`.ts`、`.css`、`.xml`，以及 `.csv`/`.tsv` 表格与源码一键切换。
* **轻量 Jupyter Notebook (`.ipynb`)**：
  * 支持自动发现与切换本机 Python 解释器 / Conda / `.venv`；
  * Markdown+KaTeX 笔记格与 Python 代码格（`Shift+Enter` 运行），支持文本、报错栈、`matplotlib` 图表、`pandas` HTML 表格输出；
  * **平时占 0 MB**，点击运行才按需拉起对应 Python 内核，关闭标签自动释放。
* **按需懒加载预览 & 大文件保护**：
  * **PDF**：风格统一的懒加载 `pdfjs-dist` 阅读器（按视口渲染、大纲目录、选字复制、`Ctrl+滚轮` 缩放）；
  * **媒体**：图片（`Ctrl+滚轮` 缩放 + 双击重置）、原生 `.mp4`/`.webm`/`.mp3`/`.wav` 播放；
  * **Office & 压缩包**：懒加载 `.docx`（mammoth）、`.xlsx`/`.xls`（多 Sheet 分页）、`.pptx`（逐页大纲 + 一键用 PowerPoint 打开）、`.zip` 目录预览；
  * **防误点保护**：>5 MB 大文本截断提醒；`.pt`/`.pth`/`.safetensors`/`.onnx`/`.npy` 等二进制权重仅展示文件属性卡片。

### 3. 原生级 PowerShell 多终端（ConPTY）
* 直连纯净 `powershell.exe -NoLogo`，完整继承用户 `$PROFILE`（支持直接运行 Claude Code、Codex、Antigravity CLI 等工具）。
* `Ctrl + ~`（兼容中英文输入法）默认在底部打开终端，支持双击标签或右键重命名、终端内 `Ctrl+F` 浮动搜索、右键一键切换 4 套终端配色（`跟随主题` / `深色黑底` / `GitHub 浅` / `One Dark`）。

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl + P` | 快速搜索并打开文件 |
| `Ctrl + Shift + F` | 全局跨文件内容搜索 |
| `Ctrl + B` | 显示 / 隐藏左侧边栏 |
| `Ctrl + ~` | 打开 / 聚焦底部终端（`Ctrl + Shift + ~` 新建终端） |
| `Ctrl + \` | 将当前标签页向右分屏 |
| `Ctrl + S` / `Ctrl + W` | 保存当前文件 / 关闭当前标签页 |
| `Ctrl + F` / `Ctrl + H` | 当前文件查找 / 替换（终端内 `Ctrl + F` 查找输出） |
| `Ctrl + 滚轮` / `Ctrl + 0` | 缩放编辑器/终端/图片/PDF，重置默认字号 |
| `Shift + Enter` | 在 `.ipynb` 中运行当前代码格 / 渲染 Markdown 格 |
| `Ctrl + Alt + A` / `M` / `F` | Markdown 公式模板弹窗 / 插入 `$ $` / 插入 `\frac{}{}` |

---

## 直接使用（绿色便携版）

1. 解压发布包 `LiteDesk-v0.1.0-win-x64.zip` 到任意目录；
2. 双击 **`LiteDesk.exe`** 即可运行（Windows 10/11 x64，需系统已带 Edge WebView2 运行时）；
3. 也支持命令行传入路径直接打开指定目录：`LiteDesk.exe D:\your-workspace`。

---

## 从源码构建

### 环境要求
* Windows 10/11 (x64)
* Node.js 20+
* Rust (stable `x86_64-pc-windows-msvc`) + Visual Studio C++ Build Tools

### 构建命令
```powershell
npm install
# 开发模式
npm run tauri dev
# 生产打包（生成独立单文件 exe）
npx tauri build --no-bundle
```
编译产物位于 `src-tauri/target/release/litedesk.exe`。

---

## 技术栈
* **桌面与后端**：Tauri v2、Rust、`portable-pty`（Windows ConPTY）、`walkdir`
* **前端与 UI**：React 19、TypeScript、Vite 6、`dockview`、`lucide-react`
* **编辑与预览**：CodeMirror 6、`@xterm/xterm`、`pdfjs-dist`、`marked` + `katex`、`mammoth`、`xlsx`、`jszip`
