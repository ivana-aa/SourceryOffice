# SourceryOffice

SourceryOffice 在 Electron 中编辑 DOCX。SuperDoc 负责文档排版和编辑，Tiptap 负责独立草稿。应用支持文件打开、保存和另存，多文档标签、查找替换、撤销重做、PDF 预览和导出，以及明暗主题和可停靠的助手窗口。

本项目源代码采用 [GNU AGPL v3](LICENSE)，SPDX 为 `AGPL-3.0-only`。第三方版权和许可证见 [THIRD-PARTY.md](THIRD-PARTY.md)。SuperDoc 版本、上游对应源码、构建步骤和本地修改说明见 [SuperDoc 对应源码](docs/SUPERDOC-SOURCE.md)。应用的设置中可查看完整许可证及源码地址。

## Windows 本地复跑

Windows x64 安装包的构建、安装、卸载及对应源码交付见 [Windows 安装包](docs/WINDOWS-INSTALLER.md)。

使用带桌面会话的 Windows x64、Node 24、npm 11、Python 3.12 和系统 .NET Framework C# 编译器。下列命令从本检出根目录运行。

```powershell
npm ci --strict-peer-deps
node node_modules/electron/install.js
npm run build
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

Electron 安装脚本下载当前锁定的二进制。Vite 构建输出位于 `dist/`。安装与构建均核对并应用仓库内的 SuperDoc 补丁，再从锁定的内核包生成操作目录。启动器检查在本机编译 EXE 并核对 Windows 参数往返，生成的 EXE 作为本地产物忽略。常规桌面启动可用 `npm run desktop` 或 `Start-SourceryOffice.cmd`。浏览器模式用 `npm start`。

Robot 使用临时用户资料、仓库合成 DOCX 和本机 HTTP 模型替身。原生文件选择器仅替换返回结果。文件读写、Electron 浮窗和渲染使用应用实现。安装器打包、系统默认应用关联、外部模型和物理打印另需验证。[Robot 说明](tests/robot/README.md)

本仓库提供源码。生成的 `dist/`、`SourceryOffice.exe`、安装包、依赖目录和测试输出均为本地产物。依赖精确版本和来源完整性以 `package-lock.json` 为准。
