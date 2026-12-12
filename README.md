# SourceryOffice

**在原来的 DOCX 里和 AI 一起改文档，每处修改由你决定。**

SourceryOffice 是一款开源的 Windows 文档编辑器。打开已有的 `.docx`，就能在同一个窗口里编辑正文、请 AI 提出修改、查看修改前后的内容。采纳后可以继续编辑或撤销，最后保存为 DOCX，或预览并导出 PDF。

[下载 Windows x64 安装包](https://github.com/ivana-aa/SourceryOffice/releases/download/v0.2.1/SourceryOffice-0.2.1-Setup-win-x64.exe) · [查看 v0.2.1 发布说明、校验值及对应源码](https://github.com/ivana-aa/SourceryOffice/releases/tag/v0.2.1)

## 可以用它做什么

| 场景 | 怎么用 |
| --- | --- |
| 修改已经排版的报告 | 打开原报告，请助手精简指定段落。核对修改前后的内容，再决定是否采纳。 |
| 边写边对照材料 | 用多文档标签切换底稿和参考文档，在独立草稿区整理思路，再回到正文编辑。 |
| 在文档间复用排版 | 在格式库中提取、保存和应用常用段落或字符格式。 |
| 提交前检查成稿 | 查找替换统一术语，另存一份 DOCX，预览并导出 PDF。 |

## 第一次试用

下载安装包后，打开一份可以用来试改的 `.docx`。常规文档编辑可以直接使用。体验 AI 修改建议时，先安装并登录 Codex CLI，再按以下步骤操作。

1. 打开**助手**，点击**连接 Codex**，使用本机 Codex CLI 的登录状态。
2. 选中一段正文，在助手中输入「把这段实验结果写得更简洁，保留所有数值、单位和结论。」
3. 比较修改前后的内容，选择**采纳修改**或**忽略**，再按需保存或另存。

使用 AI 助手时，当前文档内容与相关聊天会发送给所选模型。

## 从源码启动

在 Windows x64 桌面环境中准备 Git、Node.js 24 和 npm 11，然后运行以下命令。

```powershell
git clone https://github.com/ivana-aa/SourceryOffice.git
Set-Location SourceryOffice
npm ci --strict-peer-deps
node node_modules/electron/install.js
npm run build
npm run desktop
```

桌面应用基于 Electron，使用 SuperDoc 编辑 DOCX，使用 Tiptap 提供独立草稿区。Electron 安装脚本下载锁定版本的二进制。依赖安装与构建会核对并应用仓库内的 SuperDoc 补丁，再从锁定的内核包生成操作目录。构建输出位于 `dist/`。也可以运行 `Start-SourceryOffice.cmd` 启动桌面应用，或运行 `npm start` 启动浏览器模式。

[Windows x64 安装器构建及对应源码](docs/WINDOWS-INSTALLER.md)

## 开发与验证

在仓库根目录运行以下命令。Robot 回归需要 Python 3.12 及 Windows 桌面会话。启动器验证需要系统 .NET Framework C# 编译器。

```powershell
npm test

py -3.12 -m venv .local/robot-venv
$robotPython = '.local/robot-venv/Scripts/python.exe'
& $robotPython -m pip install -r tests/robot/requirements.txt
& $robotPython -m robot --outputdir evidence/robot tests/robot/desktop.robot

& .\scripts\build-launcher.ps1
& .\scripts\verify-launcher.ps1 -ReportPath (Join-Path (Get-Location) 'evidence/launcher.json')

npm audit --json
npm audit --omit=dev --json
```

桌面回归使用临时用户资料和合成 DOCX，覆盖 DOCX 保存后重开、PDF 预览与导出、主题切换和助手浮窗。AI 请求使用本机 HTTP 模型替身。测试用原生文件选择器仅替换选择结果，文件读写和渲染走应用实现。安装器、系统默认应用关联、外部模型和物理打印需单独验证。详见 [Robot 桌面回归说明](tests/robot/README.md)。

启动器检查在本机编译 EXE 并核对 Windows 参数往返。`dist/`、启动器 EXE、依赖目录和测试输出均为本地产物。依赖版本和来源完整性以 `package-lock.json` 为准。

## 许可证

项目源代码采用 [GNU AGPL v3](LICENSE)，SPDX 为 `AGPL-3.0-only`。详见 [第三方许可证](THIRD-PARTY.md)和 [SuperDoc 对应源码](docs/SUPERDOC-SOURCE.md)。应用设置中可查看完整许可证及源码地址。
