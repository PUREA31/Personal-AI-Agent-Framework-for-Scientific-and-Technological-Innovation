# 核心程序（底层架构代码）

如果你想学习“科研智能体前后端是如何搭起来的”，或者想给工作台增加新功能模块，可以按下面这份地图阅读代码；平时只替换课题资料时，**不用改动这里的文件**。

| 文件 / 目录 | 职责说明 |
|---|---|
| `app.py` | 整个系统的入口：启动本地网页服务器（`/api/agent/chat`、`/api/agent/models` 等接口），并负责把右侧各面板和前端代码组装成页面或单文件 HTML |
| `chat_engine.py` | 大模型对接引擎：内置 OpenAI、Kimi、DeepSeek、通义千问、智谱 GLM、Gemini、Claude、硅基流动、OpenRouter 与自定义 Base URL，支持 `/models` 实时拉取与引文解析 |
| `knowledge_adapter.py` | 知识库检索模块：从 `../课题配置与资料/` 读取 `plan.md` 和 `papers.json`，按问题关键词匹配相关方案和文献卡 |
| `agent_credentials.py` | 本地密钥保险箱：在 Windows 下调用系统 DPAPI 接口，把 API Key 加密保存在当前用户目录，不写死在代码里 |
| `test_framework.py` | 自动化测试：一键检查网页渲染、接口校验、多模型兼容性与单文件导出是否正常 |
| `frontend/` | 前端界面代码（`chat.html` 骨架、`chat.css`/`workbench.css` 5 套配色与 3 套布局样式、`chat.js`/`workbench.js` 交互逻辑、`standalone_chat.js` 单文件离线直连） |
