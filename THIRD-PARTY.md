# 第三方来源

下面记录本项目直接依赖及随源码保留的声明。项目许可见 [LICENSE](LICENSE)。第三方组件适用其各自的许可证和版权声明。npm 锁文件逐项记录传递依赖的版本、来源、摘要和许可证元数据。

| 组件 | 上游 | 在项目中的位置 |
| --- | --- | --- |
| SuperDoc 1.47.6（上游标记 AGPL-3.0） | [发布包登记](https://registry.npmjs.org/superdoc/1.47.6) · [官方对应源码及修改说明](docs/SUPERDOC-SOURCE.md) | DOCX 编辑和渲染。安装和构建时执行 `scripts/patch-superdoc.cjs` 并调用 `scripts/superdoc-*.cjs`，修改发布包中的 ESM/CJS 模块。`scripts/generate-action-catalog.cjs` 从该依赖的代码和类型声明生成操作目录。随包的[上游许可](licenses/SuperDoc-1.47.6-AGPL-3.0.txt)原样保留。 |
| Tiptap 3.31.3（MIT） | [Tiptap 源码](https://github.com/ueberdosis/tiptap) | 草稿编辑，依赖 `@tiptap/core`、`@tiptap/pm` 和 `@tiptap/starter-kit`。 |
| Electron（MIT） | [Electron 源码](https://github.com/electron/electron) | 正常桌面入口与运行时。二进制附有 `LICENSES.chromium.html`，发行包还需随实际内容核验该声明。 |
| OpenAI Codex npm CLI（Apache-2.0） | [Codex 源码](https://github.com/openai/codex) | 可选本机 CLI 模型路线，锁文件内含平台包。已安装的 Windows x64 平台包还有单列的 `codex-resources/voice/licenses/`，二进制发行需随实际内容核验。 |
| fast-xml-parser（MIT）与 yauzl（MIT） | [XML 解析器](https://github.com/NaturalIntelligence/fast-xml-parser)、[ZIP 读取器](https://github.com/thejoshwolfe/yauzl) | 文档及附件的 ZIP/XML 读取与校验。 |
| pdfjs-dist 5.5.207（Apache-2.0） | [发布包登记](https://registry.npmjs.org/pdfjs-dist/5.5.207) · [Mozilla PDF.js](https://github.com/mozilla/pdf.js) | `desktop/chat-attachments.cjs` 提取本地 PDF 文本。该版本符合 SuperDoc 1.47.6 的 `>=5.4.296 <5.6.0` peer 约束。上游许可保存在 `licenses/PDF.js-5.5.207-Apache-2.0.txt`。 |
| Vite 和 esbuild（MIT） | [Vite](https://github.com/vitejs/vite)、[esbuild](https://github.com/evanw/esbuild) | Vite 构建和开发服务。 |
| ws（MIT） | [ws](https://github.com/websockets/ws) | SuperDoc 的 jsdom 依赖及 Hocuspocus peer 引入的传递依赖。 |
| Playwright Core（Apache-2.0）、JSZip（MIT 或 GPL-3.0-or-later） | [Playwright](https://github.com/microsoft/playwright)、[JSZip](https://github.com/Stuk/jszip) | 由 npm 锁定，测试使用。 |
| Robot Framework（Apache-2.0）、pypdf（BSD-3-Clause） | [Robot Framework](https://github.com/robotframework/robotframework)、[pypdf](https://github.com/py-pdf/pypdf) | 本地 Robot 场景组织与 PDF 验证，版本见 `tests/robot/requirements.txt`。 |

`public/samples/` 的 DOCX 和 PNG 为可重建的合成样本，生成入口为 `scripts/fixtures.py` 和 `scripts/create-blank.cjs`。样本生成分别使用 python-docx、Pillow 和 JSZip 等工具。通用 SVG 控件图标位于 `public/ui/`。对应的 Electron、Tiptap、fast-xml-parser、yauzl 和 PDF.js 许可副本见 [licenses/](licenses/)。PDF.js 发布包还在 `cmaps/`、`iccs/`、`standard_fonts/`、`wasm/` 下保留资源级许可。

SuperDoc 的上游第三方清单另列可选/回退字体及 rtf.js 的原始版权与许可，字体资产目录记录逐字体许可、版权与对应源码。应用源树没有引入这些字体二进制或 rtf.js 的副本。其声明随固定版本上游源保留，未来如分发带这些组件的构建产物，应按其中的说明随产物交付适用声明。[SuperDoc 第三方声明](https://github.com/superdoc/docx-editor/blob/d3a669f14e4c00443f9be6fbd8e16cd40d55b831/THIRD_PARTY_LICENSES.md) · [SuperDoc 字体声明及对应源码](https://github.com/superdoc/docx-editor/blob/d3a669f14e4c00443f9be6fbd8e16cd40d55b831/shared/font-system/assets/LICENSES.md)
