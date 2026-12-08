"""Generic Research Agent Workbench HTTP server & single-file HTML builder."""

import argparse
from base64 import b64encode
import json
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socket import timeout as SocketTimeout
from urllib.parse import quote, unquote
from urllib.request import ProxyHandler, build_opener
import webbrowser

from chat_engine import ChatError, PROJECT_PROMPT, PROMPT, PROVIDERS, answer, fetch_models, prepare_stream, run_stream, settings_response
from knowledge_adapter import KNOWLEDGE_DIR, load_config, load_papers, load_pdf_pages, load_plan

ROOT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
GALLERY_DIR = PROJECT_ROOT / "UI方案与例图"
APP_SIGNATURE = "ResearchAgentWorkbench"


def _inline_bold(escaped_text):
    parts = escaped_text.split("**")
    for idx in range(1, len(parts), 2):
        parts[idx] = f"<strong>{parts[idx]}</strong>"
    return "".join(parts)


def _markdown_to_simple_html(md_text):
    """Lightweight Markdown-to-HTML converter for generic research plans."""
    lines = md_text.splitlines()
    out = []
    in_list = False
    for raw in lines:
        line = raw.strip()
        if not line:
            if in_list:
                out.append("</ul>")
                in_list = False
            continue
        if line.startswith("# "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<h2>{escape(line[2:].strip())}</h2>")
        elif line.startswith("## "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<h3>{escape(line[3:].strip())}</h3>")
        elif line.startswith("> "):
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f'<div class="paper-excerpt-callout"><p>{escape(line[2:].strip())}</p></div>')
        elif line.startswith(("- ", "* ")) or (len(line) > 2 and line[0].isdigit() and line[1] == "."):
            if not in_list:
                out.append("<ul>")
                in_list = True
            text = line[2:].strip() if line[0] in "-*" else line.split(".", 1)[1].strip()
            out.append(f"<li>{_inline_bold(escape(text))}</li>")
        else:
            if in_list:
                out.append("</ul>")
                in_list = False
            out.append(f"<p>{_inline_bold(escape(line))}</p>")
    if in_list:
        out.append("</ul>")
    return "\n".join(out)


def overview_panel(config):
    plan_html = _markdown_to_simple_html(load_plan())
    return f"""
    <main id="workspace-overview" aria-label="研究概览">
      <section class="panel-card">
        <div class="panel-header">
          <span class="status">项目方案草案 · PLAN</span>
          <h2>{escape(config.get("title", "通用科研智能体工作台"))}</h2>
          <p class="meta">{escape(config.get("subtitle", ""))}</p>
        </div>
        <div class="plan-markdown-body">
          {plan_html}
        </div>
      </section>
    </main>"""


def literature_panel(config):
    papers = load_papers()
    topics = config.get("topics", {})
    topic_options = "".join(
        f'<option value="{escape(key)}">{escape(label)}</option>'
        for key, label in topics.items()
    )
    rows = []
    details = []
    for idx, paper in enumerate(papers):
        pid = escape(paper["id"])
        tags = " ".join(paper.get("topics", []))
        current = ' aria-current="true"' if idx == 0 else ""
        rows.append(
            f'<li data-paper-row data-tags="{escape(tags)}">'
            f'<a href="#paper-{pid}" data-tags="{escape(tags)}"{current}>'
            f'<strong>{pid} · {escape(paper.get("short", pid))}</strong>'
            f'<small>{escape(paper.get("level", ""))} · {escape(paper.get("location", ""))}</small>'
            f'</a></li>'
        )
        pdf_btn = ""
        filename = paper.get("file", "")
        if filename and (KNOWLEDGE_DIR / "pdfs" / filename).is_file():
            pdf_btn = (
                f' · <button type="button" class="btn pdf-button" data-pdf="{pid}" '
                f'data-filename="{escape(filename)}">阅读全文 PDF</button>'
            )
        url_link = (
            f'<a href="{escape(paper["url"])}" target="_blank" rel="noopener noreferrer">原文链接</a>'
            if paper.get("url") else ""
        )
        related = " · ".join(f'<a href="#paper-{escape(r)}">{escape(r)}</a>' for r in paper.get("related", []))
        related_html = f'<p class="meta"><strong>关联文献</strong> {related}</p>' if related else ""
        details.append(f"""
        <article class="source-entry" id="paper-{pid}" data-paper-detail{"" if idx == 0 else " hidden"}>
          <p class="meta">{pid} · {escape(paper.get("level", ""))} · {escape(paper.get("location", ""))}</p>
          <h3>{escape(paper.get("title", ""))}</h3>
          <p class="source-links">{url_link}{pdf_btn}</p>
          <p>{escape(paper.get("finding", ""))}</p>
          <p><strong>设计用途</strong> {escape(paper.get("use", ""))}</p>
          <p class="meta"><strong>适用边界</strong> {escape(paper.get("limit", ""))}</p>
          {related_html}
        </article>""")

    return f"""
    <main id="workspace-literature" aria-label="本地知识库" hidden>
      <div class="research-layout">
        <aside class="research-sidebar">
          <h2>本地文献索引 <span id="paper-count" class="meta">{len(papers)} 条</span></h2>
          <label for="paper-query">关键词检索</label>
          <input id="paper-query" type="search" placeholder="输入编号、标题或关键词">
          <label for="paper-topic">主题筛选</label>
          <select id="paper-topic">
            <option value="">全部主题</option>
            {topic_options}
          </select>
          <ul class="research-list">
            {"".join(rows)}
          </ul>
          <p id="paper-empty" class="meta" hidden>没有匹配的文献条目。</p>
        </aside>
        <div class="research-reading">
          <div class="zotero-toolbar">
            <div class="zotero-nav-group">
              <button type="button" class="btn" id="paper-prev">上一条</button>
              <button type="button" class="btn" id="paper-next">下一条</button>
              <span id="paper-position" class="meta"></span>
            </div>
          </div>
          <div id="paper-excerpt-callout" class="paper-excerpt-callout" hidden>
            <div class="callout-head">
              <strong id="paper-excerpt-loc"></strong>
              <button type="button" class="btn" id="paper-excerpt-close">关闭摘录</button>
            </div>
            <p id="paper-excerpt-text"></p>
            <p id="paper-excerpt-pdf" hidden></p>
          </div>
          {"".join(details)}
        </div>
      </div>
    </main>"""


def _gallery_thumb(filename, alt, standalone=False):
    path = GALLERY_DIR / filename
    if not path.is_file():
        return ""
    if standalone:
        encoded = b64encode(path.read_bytes()).decode("ascii")
        src = f"data:image/png;base64,{encoded}"
    else:
        src = f"/ui-gallery/{quote(filename)}"
    return f'<img class="gallery-thumb" src="{src}" alt="{escape(alt)}" loading="lazy">'


def themes_panel(standalone=False):
    theme_specs = [
        ("dark", "实验室暗色控制台 (Dark Console)", "深炭灰护眼底色 + 琥珀橙与冰川蓝高亮，适合夜间或长时间科研编程与阅读。",
         ["#1c1917", "#262321", "#ea580c", "#60a5fa"], "01_实验室暗色_布局C.png"),
        ("light", "日间学术白 (Nature / Science Paper)", "暖米纸白底色 + 期刊红与学术墨黑，还原 Nature/Science 期刊印刷阅读质感。",
         ["#faf8f4", "#ffffff", "#b42318", "#1d4ed8"], "02_日间学术白_布局C.png"),
        ("teal", "临床薄荷青 (Clinical Emerald)", "柔和薄荷灰底 + 临床深青绿强调色，延续桌面极速版的清爽实验室视觉。",
         ["#f3f5f4", "#ffffff", "#e7f3ee", "#126c59"], "03_临床薄荷青_布局C.png"),
        ("navy", "深海科研蓝 (Midnight Indigo)", "深海夜蓝面板 + 天空青与翠绿指示色，对比度柔和，适合多屏数据工作站。",
         ["#0f172a", "#1e293b", "#38bdf8", "#34d399"], "04_深海科研蓝_布局C.png"),
        ("nord", "晨雾学术灰 (Nordic Slate)", "北欧极简低饱和灰蓝系，适合白昼柔光环境下的长文档审阅。",
         ["#eceff4", "#ffffff", "#5e81ac", "#bf616a"], "05_晨雾学术灰_布局C.png"),
    ]
    theme_cards = []
    for key, name, desc, swatches, img_file in theme_specs:
        dots = "".join(f'<span class="gallery-swatch" style="background:{c}"></span>' for c in swatches)
        thumb = _gallery_thumb(img_file, f"{name} 例图", standalone)
        theme_cards.append(f"""
        <article class="gallery-card" data-theme-card="{key}">
          {thumb}
          <div class="gallery-swatches">{dots}</div>
          <h4>{escape(name)}</h4>
          <p>{escape(desc)}</p>
          <button type="button" class="btn" data-apply-theme="{key}">应用此配色</button>
        </article>""")

    layout_specs = [
        ("layout-c", "布局 C（默认）：左 AI 主框 + 右工作台 + 极简右图标栏",
         "以 AI 科研问答为主导（62%），中间可拖拽分割线，右侧按需联动方案与文献，最右侧 52px 图标条。",
         '<div class="wf-box wf-ai">AI 问答主栏</div><div class="wf-box wf-wb">右侧工作台</div><div class="wf-box wf-rail">栏</div>',
         "01_实验室暗色_布局C.png"),
        ("layout-a", "布局 A（经典学术主视图）：左研究工作台 + 右 AI 副栏",
         "保留早期学术工作台传统排版：左侧展示完整报头与文献/方案主工作区，右侧作为 AI 辅助科研抽屉。",
         '<div class="wf-box wf-rail">栏</div><div class="wf-box wf-wb" style="flex:1.4">学术主工作台</div><div class="wf-box wf-ai" style="flex:0.9">AI 助手</div>',
         "06_经典学术左主栏_布局A.png"),
        ("layout-b", "布局 B（三栏均衡）：左常驻导航 + 中对话 + 右资料对照",
         "左侧常驻展开导航文字标签，中间 AI 对话与右侧文献对照均衡分屏，适合宽屏高密度研读。",
         '<div class="wf-box wf-nav-wide">导航菜单</div><div class="wf-box wf-ai">AI 对话</div><div class="wf-box wf-wb">文献对照</div>',
         "07_三栏均衡对照_布局B.png"),
    ]
    layout_cards = []
    for key, name, desc, wireframe, img_file in layout_specs:
        thumb = _gallery_thumb(img_file, f"{name} 例图", standalone)
        layout_cards.append(f"""
        <article class="gallery-card" data-layout-card="{key}">
          {thumb}
          <div class="gallery-wireframe" aria-hidden="true">{wireframe}</div>
          <h4>{escape(name)}</h4>
          <p>{escape(desc)}</p>
          <button type="button" class="btn" data-apply-layout="{key}">切换此布局</button>
        </article>""")

    return f"""
    <main id="workspace-themes" aria-label="UI 配色与布局" hidden>
      <section class="panel-card">
        <div class="panel-header">
          <span class="status">前端视觉实验室 · 5 套配色 × 3 套布局</span>
          <h2>UI 配色版本与前端布局切换</h2>
          <p class="meta">以下全部颜色主题与前端布局均已内置，点击按钮即可实时切换体验并自动保存偏好；所有例图文件同步存放在项目 <code>UI方案与例图/</code> 目录中。</p>
        </div>
        <h3>一、颜色主题版本（5 套）</h3>
        <div class="gallery-grid">{"".join(theme_cards)}</div>
        <h3 style="margin-top: 24px;">二、前端界面布局方案（Option A / B / C）</h3>
        <div class="gallery-grid">{"".join(layout_cards)}</div>
      </section>
    </main>"""


def custom_panel():
    return """
    <main id="workspace-custom" aria-label="扩展模块模板" hidden>
      <section class="panel-card">
        <div class="panel-header">
          <span class="status">可扩展插槽 · Custom Slot</span>
          <h2>自定义研究工具 / 实验记录模块</h2>
          <p class="meta">此面板为预留模板。同学可在此挂载自己的实验矩阵、数据图表、CSV 校验器或领域计算器。</p>
        </div>
        <div class="protocol-callout">
          <strong>如何扩展：</strong> 在 <code>核心程序/app.py</code> 中添加新的 <code>&lt;main id="workspace-xxx"&gt;</code> 面板，并在 <code>nav_items</code> 中注册对应路由即可，无需改动左侧 AI 对话引擎。
        </div>
        <div class="matrix" style="margin-top: 16px;">
          <table class="three-line">
            <thead>
              <tr>
                <th>模块类型</th>
                <th>适用场景</th>
                <th>推荐放置位置</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>实验记录表 / CSV 校验</td>
                <td>记录样本参数、检测结果并做阈值校验</td>
                <td><code>核心程序/app.py</code> + <code>核心程序/frontend/workbench.js</code></td>
              </tr>
              <tr>
                <td>交互式图表 / 模型仿真</td>
                <td>绘制曲线、敏感性分析或 3D 结构展示</td>
                <td>独立 <code>&lt;main id="workspace-..."&gt;</code> 面板</td>
              </tr>
              <tr>
                <td>领域文献知识库</td>
                <td>替换 <code>课题配置与资料/papers.json</code> 与 <code>课题配置与资料/plan.md</code></td>
                <td><code>课题配置与资料/</code> 目录</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>"""


def standalone_chat_config():
    cards = [
        {
            "ref": p["id"].upper(),
            "short": p.get("short", p["id"]),
            "location": p.get("location", ""),
            "finding": p.get("finding", ""),
            "use": p.get("use", ""),
            "limit": p.get("limit", ""),
        }
        for p in load_papers()
    ]
    payload = {
        "providers": {
            key: {
                "label": s["label"],
                "base_url": s["base_url"],
                "role": s["role"],
                "max_tokens_key": s.get("max_tokens_key", "max_tokens"),
                "options": s["options"],
            }
            for key, s in PROVIDERS.items()
        },
        "prompt": PROMPT,
        "projectPrompt": "## 项目知识库" + PROJECT_PROMPT,
        "evidence": {
            "cards": cards,
            "project_plan": {
                "ref": "PLAN",
                "status": "当前项目研究方案草案（非实测结果）",
                "text": load_plan(),
            },
        },
    }
    encoded = json.dumps(payload, ensure_ascii=False).replace("<", r"\u003c")
    return f'<script type="application/json" id="agent-standalone-config">{encoded}</script>'


def render_page(*, standalone_chat=False):
    config = load_config()
    wb_css = (FRONTEND_DIR / "workbench.css").read_text(encoding="utf-8")
    chat_css = (FRONTEND_DIR / "chat.css").read_text(encoding="utf-8")
    wb_js = (FRONTEND_DIR / "workbench.js").read_text(encoding="utf-8")
    chat_js = (FRONTEND_DIR / "chat.js").read_text(encoding="utf-8")
    chat_html = (FRONTEND_DIR / "chat.html").read_text(encoding="utf-8")

    providers_html = "".join(
        f'<option value="{escape(key)}" data-model="{escape(svc["model"])}" '
        f'data-baseurl="{escape(svc["base_url"])}" '
        f'data-models="{escape(json.dumps(svc.get("models", []), ensure_ascii=False))}">'
        f'{escape(svc["label"])}</option>'
        for key, svc in PROVIDERS.items()
    )
    examples_html = "".join(
        f'<button type="button" class="agent-example">'
        f'<span class="agent-example-tag">{escape(ex["tag"])}</span>'
        f'<span>{escape(ex["prompt"])}</span>'
        f'</button>'
        for ex in config.get("examples", [])[:4]
    )
    chat_html = (
        chat_html
        .replace("__AGENT_PROVIDERS__", providers_html)
        .replace("__AGENT_BADGE__", escape(config.get("badge", "通用科研智能体框架")))
        .replace("__AGENT_HERO_TITLE__", escape(config.get("hero_title", "科研智能体协作工作台")))
        .replace("__AGENT_EXAMPLES__", examples_html)
        .replace("__AGENT_PLACEHOLDER__", escape(config.get("composer_placeholder", "输入问题（Ctrl + Enter 发送）")))
    )

    if standalone_chat:
        chat_js = (FRONTEND_DIR / "standalone_chat.js").read_text(encoding="utf-8") + "\n" + chat_js
        chat_html += standalone_chat_config()
        csp = (
            '<meta http-equiv="Content-Security-Policy" '
            'content="script-src \'unsafe-inline\'; connect-src https: http://127.0.0.1:* http://localhost:*;">'
        )
    else:
        csp = ""

    def nav_icon(path_d):
        return (
            f'<svg class="nav-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" '
            f'aria-hidden="true">{path_d}</svg>'
        )

    rail_toggle = (
        '<button type="button" class="nav-rail-toggle" id="rail-expand-btn" aria-expanded="false" '
        'aria-label="展开或收起导航标签" title="展开/收起导航标签">'
        + nav_icon('<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>')
        + '<span class="nav-label">导航菜单</span></button>'
    )
    nav_items = [
        ("核心工作区", None, None),
        ("overview", "研究概览", '<circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 3"/>'),
        ("literature", "本地知识库", '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>'),
        ("扩展与外观", None, None),
        ("themes", "UI 配色与布局", '<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-5.5-4.5-10-10-10z"/>'),
        ("custom", "自定义模块", '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/>'),
    ]
    nav_links = "\n".join(
        f'<span class="nav-group-label">{escape(key)}</span>' if label is None
        else f'<a href="#{key}" data-workspace="{key}" title="{escape(label)}"'
             f'{" aria-current=\"page\"" if key == "overview" else ""}>'
             f'{nav_icon(svg)}<span class="nav-label">{escape(label)}</span></a>'
        for key, label, svg in nav_items
    )
    nav_footer = (
        '<div class="nav-footer">'
        f'<button type="button" class="nav-footer-btn" id="nav-api-settings" title="API 与模型设置" aria-label="API 与模型设置">'
        f'{nav_icon("<circle cx=\'12\' cy=\'12\' r=\'3\'/><path d=\'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\'/>")}'
        '<span class="nav-label">API 与模型设置</span></button>'
        f'<button type="button" class="nav-footer-btn" id="nav-theme-toggle" aria-pressed="true" title="切换日间/暗色主题" aria-label="切换日间/暗色主题">'
        f'{nav_icon("<circle cx=\'12\' cy=\'12\' r=\'4\'/><path d=\'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41\'/>")}'
        '<span class="nav-label">切换日间学术白</span></button>'
        '</div>'
    )

    panels = overview_panel(config) + literature_panel(config) + themes_panel(standalone_chat) + custom_panel()
    pdf_reader = """
    <dialog class="pdf-reader" id="pdf-reader" aria-labelledby="pdf-title">
      <div class="pdf-reader-toolbar">
        <h2 id="pdf-title"></h2>
        <a id="pdf-open" target="_blank" rel="noopener">新标签页打开</a>
        <a id="pdf-download" download>下载 PDF</a>
        <form method="dialog"><button class="btn" autofocus>关闭</button></form>
      </div>
      <p id="pdf-unavailable" hidden>当前浏览器未启用 PDF 预览。可下载后用本机阅读器打开。</p>
      <iframe id="pdf-preview" title="论文 PDF 全文"></iframe>
    </dialog>"""

    return f"""<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
{csp}
<title>{escape(config.get("title", "通用科研智能体工作台"))}</title>
<style>
{wb_css}
{chat_css}
</style>
</head>
<body class="ai-workspace agent-open">
<div class="page" data-home="{escape(config.get("default_tab", "overview"))}">
  <header class="masthead">
    <div class="masthead-main">
      <div class="masthead-title">
        <h1>{escape(config.get("title", "通用科研智能体工作台"))}</h1>
        <p>{escape(config.get("subtitle", ""))}</p>
      </div>
    </div>
  </header>
  <div class="workbench-rail">
    <button class="btn workbench-menu" id="workbench-menu" type="button" aria-controls="workbench-nav" aria-expanded="false">栏目导航</button>
    <nav class="workbench-nav" id="workbench-nav" aria-label="附属工作台">
      {rail_toggle}
      {nav_links}
      {nav_footer}
    </nav>
  </div>
  <div class="workbench-body">
    {panels}
    {pdf_reader}
  </div>
</div>
{chat_html}
<script>{wb_js}</script>
<script>{chat_js}</script>
</body>
</html>"""


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def send_content(self, content, content_type="text/html; charset=utf-8", status=200):
        body = content if isinstance(content, bytes) else content.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data, status=200):
        self.send_content(json.dumps(data, ensure_ascii=False), "application/json; charset=utf-8", status)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ChatError("请求头无效。") from exc
        if length <= 0 or length > 65536:
            raise ChatError("请求体大小无效。")
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ChatError("请求格式必须是有效的 JSON。") from exc

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            self.send_content(render_page())
            return
        if path == "/api/health":
            self.send_json({"ok": True, "app": APP_SIGNATURE})
            return
        if path.startswith("/pdfs/"):
            filename = Path(unquote(path.removeprefix("/pdfs/"))).name
            target = KNOWLEDGE_DIR / "pdfs" / filename
            if filename.endswith(".pdf") and target.is_file():
                self.send_content(target.read_bytes(), "application/pdf")
                return
        if path.startswith("/ui-gallery/"):
            filename = Path(unquote(path.removeprefix("/ui-gallery/"))).name
            target = GALLERY_DIR / filename
            if filename.lower().endswith(".png") and target.is_file():
                self.send_content(target.read_bytes(), "image/png")
                return
        self.send_content("Not Found", "text/plain; charset=utf-8", status=404)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        try:
            data = self.read_json()
            if path == "/api/agent/settings":
                self.send_json(settings_response(data))
            elif path == "/api/agent/models":
                self.send_json(fetch_models(data))
            elif path == "/api/agent/chat":
                self.send_json(answer(data))
            elif path == "/api/agent/stream":
                prepared = prepare_stream(data)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache, no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
                self.end_headers()

                def emit(event):
                    frame = f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")
                    self.wfile.write(frame)
                    self.wfile.flush()

                run_stream(prepared, emit)
            else:
                self.send_json({"error": "未知接口。"}, status=404)
        except ChatError as exc:
            self.send_json({"error": str(exc)}, status=exc.status)
        except (OSError, SocketTimeout) as exc:
            self.send_json({"error": f"服务处理异常：{exc}"}, status=500)

    def log_message(self, format, *args):
        pass


def _running_workbench_url(port):
    if port <= 0:
        return None
    url = f"http://127.0.0.1:{port}"
    try:
        opener = build_opener(ProxyHandler({}))
        with opener.open(f"{url}/api/health", timeout=1.2) as resp:
            info = json.loads(resp.read().decode("utf-8"))
        if info.get("ok") and info.get("app") == APP_SIGNATURE:
            return url
    except Exception:
        return None
    return None


def main():
    parser = argparse.ArgumentParser(description="Generic Research Agent Workbench")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open-browser", action="store_true")
    parser.add_argument("--standalone-html", type=Path, help="Export a standalone single-file HTML")
    args = parser.parse_args()

    if args.standalone_html:
        args.standalone_html.write_text(render_page(standalone_chat=True), encoding="utf-8")
        print(f"Standalone HTML written to {args.standalone_html}", flush=True)
        return

    existing_url = _running_workbench_url(args.port)
    if existing_url:
        print(f"Research Agent Workbench already running at {existing_url}", flush=True)
        if args.open_browser:
            webbrowser.open(existing_url)
        return

    load_config()
    load_papers()
    load_pdf_pages()
    load_plan()
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)

    url = f"http://127.0.0.1:{server.server_port}"
    print(f"Research Agent Workbench running at {url}", flush=True)
    if args.open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == "__main__":
    main()
