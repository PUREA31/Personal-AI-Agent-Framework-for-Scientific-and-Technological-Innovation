# 通用科研智能体框架

> **GitHub 开源与后续更新地址**：https://github.com/PUREA31/Personal-AI-Agent-Framework-for-Scientific-and-Technological-Innovation  
> （建议收藏，后续更新与新版本都会同步发布在这里）

这是一个零第三方依赖（仅用 Python 3.9+ 标准库）的科研智能体双栏工作台模板，完整保留了「左侧 AI 科研问答 + 右侧资料工作台」的前端设计，内置 **5 套配色版本**、**3 套前端布局（Option A / B / C）** 以及 **Kimi / DeepSeek / OpenAI / 通义千问 / 智谱 / Gemini / Claude / 自定义接口**支持。

## 怎么开始使用？

1. **先看说明书**：打开 [00_先读我_使用说明.md](00_先读我_使用说明.md) 或 Word 版 `00_先读我_使用说明.docx`。
2. **启动工作台**：
   - 有 Python 3.9+：双击 `01_双击启动工作台.pyw`（无黑框）或 `01_双击启动工作台(命令行版).cmd`，浏览器访问 `http://127.0.0.1:8766`。
   - 没装 Python：直接用浏览器打开 `02_免安装单文件版.html`。
3. **换成自己的课题**：只需要修改 [课题配置与资料](课题配置与资料/README_怎么改自己的课题.md) 文件夹里的 4 个文件（`project_config.json`、`prompt.md`、`plan.md`、`papers.json`）。
4. **查看所有界面风格**：打开 [UI方案与例图](UI方案与例图/UI设计方案对比.md) 文件夹看实拍截图，或在网页右侧点「UI 配色与布局」一键切换。
5. **学习代码与运行测试**：底层前后端源码在 [核心程序](核心程序/README_程序模块说明.md) 文件夹中，在 `核心程序/` 下运行 `python -B -m unittest -v test_framework.py` 可执行全部 14 项自动化测试。
