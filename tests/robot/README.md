# SourceryOffice 桌面端回归

在 Windows 桌面会话中从仓库根目录执行。依赖 Node 24、npm 和 Python 3.12。

```powershell
npm ci
npm run build
npm test
py -3.12 -m venv .local/robot-venv
$robotPython = '.local/robot-venv/Scripts/python.exe'
& $robotPython -m pip install -r tests/robot/requirements.txt
& $robotPython -m robot --outputdir evidence/robot tests/robot/desktop.robot
```

本套件通过 Playwright 启动锁文件声明的 Electron，使用正常桌面主进程和 `app://` 构建资源。每个场景都创建临时用户数据和 DOCX 副本，结束时关闭进程并清理临时目录。需要人工交互启动时，从仓库根目录执行 `npm run desktop`。

文件从命令行和应用文件菜单进入；测试仅替换原生系统对话框的选择结果，编辑器、IPC、文件校验和磁盘读写均走应用实现。DOCX 断言涵盖保存后重开、另存的 OOXML、表格单元格、图片摘要、公式、页眉页脚和节属性。PDF 断言通过预览窗口和实际落盘内容核对未保存文字。测试用 DOCX 来自 `scripts/fixtures.py` 的合成样本。

主题和浮窗用例检查可操作控件、页面背景、界面主题同步及真实子窗口停靠。AI 请求只送到每个场景临时创建的 `127.0.0.1` 服务。覆盖浮窗输入、桌面会话转发、HTTP 提供方、回复回显和原停靠侧恢复。真实模型、账户登录、操作系统文件选择器交互、原生打印和安装器均需另行验证。

`report.html` 汇总结果，`log.html` 记录关键字和断言详情，`output.xml` 可供机器读取。每个场景的子目录保存标准输出、错误、截图或生成的 DOCX/PDF。截图用于对照实际渲染，测试通过需要对应操作和断言完整通过。为单一场景复查，可在 Robot 命令中添加 `--test "用例标题"`。
