# SuperDoc 1.47.6 对应源码与修改说明

SourceryOffice 集成的 SuperDoc 发布包精确锁定为 1.47.6。上游 npm 清单将其标记为 AGPL-3.0，声明仓库为 `superdoc/docx-editor`，目录为 `packages/superdoc`。1.47.6 对应官方 `v1` 分支的版本发布提交 `d3a669f14e4c00443f9be6fbd8e16cd40d55b831`，上游 Git tree 为 `03fdb74288a836659e111b5897f8eab3d41bf94a`。官方提交的包清单记录 1.47.6、相同许可证及相同 PDF.js peer 范围。上游根 LICENSE、npm 包内 LICENSE 与随本仓库保留的许可副本字节一致。[官方发布提交](https://github.com/superdoc/docx-editor/commit/d3a669f14e4c00443f9be6fbd8e16cd40d55b831) · [npm 元数据](https://registry.npmjs.org/superdoc/1.47.6) · [包内许可证](../licenses/SuperDoc-1.47.6-AGPL-3.0.txt)

## 获取与构建

1. 从 [固定提交的官方源码归档](https://github.com/superdoc/docx-editor/archive/d3a669f14e4c00443f9be6fbd8e16cd40d55b831.tar.gz) 获取完整上游工作区，包括编辑器、布局模块、构建配置和锁文件。也可克隆 [上游仓库](https://github.com/superdoc/docx-editor) 后检出上述 SHA。
2. 使用上游 `.nvmrc` 指定的 Node 22.21.1 和 `packageManager` 指定的 pnpm 10.25.0。上游公开流程在工作区执行 `pnpm install --frozen-lockfile`、`pnpm run build`。SuperDoc 包构建包含 Vite、CDN 构建和输出校验。包清单的 `pack:es` 提供本地打包步骤。[上游稳定发布工作流](https://github.com/superdoc/docx-editor/blob/d3a669f14e4c00443f9be6fbd8e16cd40d55b831/.github/workflows/release-stable.yml) · [上游包构建定义](https://github.com/superdoc/docx-editor/blob/d3a669f14e4c00443f9be6fbd8e16cd40d55b831/packages/superdoc/package.json)
3. 本项目的可复跑路径使用已锁定的上游 npm 发布包，通过 `npm ci --strict-peer-deps` 校验完整性并在安装阶段应用补丁。锁定 tarball 为 `https://registry.npmjs.org/superdoc/-/superdoc-1.47.6.tgz`，完整性见 `package-lock.json`。随后执行 `npm run build`，其前置步骤复验补丁并生成操作目录。[本项目复跑步骤](../README.md)

## 本项目对 SuperDoc 的修改

这些修改最初于 2026-10-17 在 1.47.2 上开始应用，2026-12-07 在 1.47.6 上重新验证。补丁源位于 [patch-superdoc.cjs](../scripts/patch-superdoc.cjs) 和同一目录的 `superdoc-*.cjs`。它们调整表格测量、绘制和选区几何，修正 CJK 换行与分散对齐，保留导入字体属性、文本颜色、行网格和虚拟分页尺寸，并改善行内图片与跨页表格的布局。脚本针对固定版本逐个检查源码锚点及应用后的标记，核对 ESM 与 CommonJS 的布局和转换器模块。任何目标漂移都会报错。修改以项目补丁源提供，保留了上游声明。

[操作目录生成器](../scripts/generate-action-catalog.cjs) 从锁定包的操作定义和类型声明生成本地目录。安装及 Vite 构建经过相同步骤。源码树提供生成脚本及上游精确源码引用，生成目录由构建产生。

## 分发与界面提示

本仓库发布源码，包括本项目的补丁与生成脚本。源码读者可从上述固定版本取得上游构建输入。应用的设置页提供完整 AGPL 许可证、无担保提示、再分发权利、源码地址和第三方声明入口。这些提示用于保留运行时可访问的法律声明。

本项目的本地浏览器入口绑定回环地址。若将修改后的应用提供给远程用户，须按第 13 条为这些用户显著提供访问信息和相应版本的对应源码。Windows 对象代码的源码附件和复现步骤见 [Windows 安装包](WINDOWS-INSTALLER.md)。项目许可证见 [LICENSE](../LICENSE)，第三方组件继续适用其各自条款。[GNU AGPL v3](https://www.gnu.org/licenses/agpl-3.0.html) · [第三方声明](../THIRD-PARTY.md)
