# SourceryOffice 0.2.0 Windows x64 安装包

安装程序把 Electron 桌面应用安装到当前用户的 `%LOCALAPPDATA%\Programs\SourceryOffice` 并添加开始菜单项。安装内容包含合成示例文件，用户资料保存于 `%APPDATA%\SourceryOffice`。可在 Windows 的「已安装的应用」中卸载。卸载保留用户资料和用户自行保存的文档。安装器无需管理员权限，使用 Windows 现有的文件关联设置。此构建流程生成未签名安装包。

DOCX 编辑和应用内功能由安装内容提供。Codex CLI 是外部可选工具，可按照 [OpenAI Codex](https://github.com/openai/codex) 的说明单独安装与登录，随后在 SourceryOffice 设置中填写兼容的 `codex.exe` 路径，也可使用应用原有的自动发现机制。安装内容不含 Codex 可执行文件、登录状态或用户配置。源代码开发安装继续锁定 `@openai/codex` 供本机开发使用。

## 构建

在干净的 Windows x64 Git 检出根目录使用 Node.js 24、npm 11、Git 和 Windows 自带的 `tar.exe`。下例使用外部目录保存输入，并校验这些文件的 SHA-256。构建自身会执行 `npm ci --strict-peer-deps`，按 npm 锁文件安装应用依赖，校验并应用 SuperDoc 补丁，再编译 Vite 和 NSIS。依赖下载需要网络。

```powershell
curl.exe -fL -o ../nsis-3.13.zip 'https://master.dl.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip'
curl.exe -fL -o ../superdoc-source.tar.gz 'https://codeload.github.com/superdoc/docx-editor/tar.gz/d3a669f14e4c00443f9be6fbd8e16cd40d55b831'
curl.exe -fL -o ../ffmpeg-source.tar.gz 'https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/2b68d2babae73714846961fb0ee47e3b3d2e39a9.tar.gz'
npm run installer:win -- ../nsis-3.13.zip ../superdoc-source.tar.gz ../ffmpeg-source.tar.gz
```

生成目录为 `.local/windows-installer-<commit前12位>/`。它包含安装器、对应源码附件、SHA-256 清单、逐文件载荷清单及用于核查的本地载荷树。每次发布从新的干净检出复跑，并用 SHA-256 把验收证据绑定到实际发布的文件。

## 对应源码与许可证

通过 GitHub Release 分发安装器时，在同一个 Release 免费提供 `*-source.tar.gz` 及 `SHA256SUMS.txt`。SourceryOffice 归档来自该安装器对应的 Git 提交，包含构建和安装脚本、锁文件、程序源码与 SuperDoc 本地补丁。SuperDoc 源码归档对应 1.47.6 的上游提交，完整的构建说明见 [SUPERDOC-SOURCE.md](SUPERDOC-SOURCE.md)。应用设置页显示项目 AGPL 许可与构建提交的源码地址，安装目录中的 `resources/app/release.json` 记录源码归档摘要。

Electron 44.9.1 的原版二进制包含 Electron 许可和 `LICENSES.chromium.html`。Electron 的 `DEPS` 固定 Chromium 152.0.7977.167，Chromium 的 `DEPS` 固定 FFmpeg 提交 `2b68d2babae73714846961fb0ee47e3b3d2e39a9`。FFmpeg 源码作为单独的 Release 附件，Electron 标签的源码提供 `build/args/ffmpeg.gn` 和 `patches/ffmpeg/`，Chromium FFmpeg 归档提供 `chromium/config/` 的平台构建配置。应用使用原版动态链接 `ffmpeg.dll`。[Electron 44.9.1 源码](https://github.com/electron/electron/tree/v44.9.1) · [Chromium 152.0.7977.167 源码](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.167) · [NSIS 3.13 源码](https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/)

项目采用 AGPL-3.0-only。其他组件的版权和许可见 [第三方声明](../THIRD-PARTY.md) 或安装目录 `resources/app/third-party/`。安装目录中的 PDF.js 字体及相关许可保存在 `node_modules/pdfjs-dist/standard_fonts/`。合成 DOCX 和应用资源来自本仓库的 `public/`。
