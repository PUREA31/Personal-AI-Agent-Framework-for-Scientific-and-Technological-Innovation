"""Generic project knowledge adapter for local plans and literature cards."""

from functools import lru_cache
import json
from pathlib import Path
import re

PROGRAM_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = PROGRAM_DIR.parent
KNOWLEDGE_DIR = PROJECT_ROOT / "课题配置与资料"
CONFIG_FILE = KNOWLEDGE_DIR / "project_config.json"
PROMPT_FILE = KNOWLEDGE_DIR / "prompt.md"
PAPERS_FILE = KNOWLEDGE_DIR / "papers.json"
PLAN_FILE = KNOWLEDGE_DIR / "plan.md"
PAGES_INDEX_FILE = KNOWLEDGE_DIR / "pdf_pages.json"

SOURCE_REFERENCE = re.compile(r"(?<![A-Z0-9])REF\d{2,3}(?![A-Z0-9])", re.IGNORECASE)
PLAN_REFERENCE = re.compile(
    r"(?:这个|这项|这次|该|当前|本次|本研究|本项目|我们(?:的)?|本)\s*(?:实验|研究|方案|课题|项目)|"
    r"研究方案|实验方案|对照组|主要终点|评价指标|研究假设|\bPLAN\b",
    re.IGNORECASE,
)


@lru_cache(maxsize=1)
def load_config():
    return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))


def load_papers():
    if not PAPERS_FILE.is_file():
        return []
    return json.loads(PAPERS_FILE.read_text(encoding="utf-8"))


def load_plan():
    if not PLAN_FILE.is_file():
        return ""
    return PLAN_FILE.read_text(encoding="utf-8").strip()


def load_pdf_pages():
    if not PAGES_INDEX_FILE.is_file():
        return {}
    try:
        return json.loads(PAGES_INDEX_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _tokenize(text):
    return [tok for tok in re.findall(r"[a-z0-9]+|[\u4e00-\u9fff]{2,}", text.lower()) if len(tok) >= 2]


def _score_paper(paper, tokens, explicit_refs):
    pid = paper.get("id", "").upper()
    if pid in explicit_refs:
        return 100
    haystack = " ".join(str(paper.get(k, "")) for k in ("id", "short", "title", "finding", "use", "limit", "topics")).lower()
    score = sum(3 for tok in tokens if tok in haystack)
    return score


def knowledge_context(question, history=None, plan_view=False):
    """Retrieve matching literature cards, PDF page excerpts, and project plan."""
    history = history or []
    combined = " ".join([question] + [t.get("question", "") for t in history[-2:]])
    explicit_refs = {ref.upper() for ref in SOURCE_REFERENCE.findall(combined)}
    wants_plan = plan_view or bool(PLAN_REFERENCE.search(combined))

    papers = load_papers()
    tokens = _tokenize(combined)

    scored = []
    for paper in papers:
        s = _score_paper(paper, tokens, explicit_refs)
        if s > 0 or not tokens:
            scored.append((s, paper))
    scored.sort(key=lambda item: item[0], reverse=True)

    # If user explicitly asked a project/literature question or no specific match, attach top cards up to 5
    selected_papers = [p for _, p in scored[:5]] if scored else papers[:3]
    if not wants_plan and not explicit_refs and not any(s > 0 for s, _ in scored):
        # Pure general question: don't force project context unless plan_view is active
        return {}, {}

    evidence = {}
    sources = {}

    if wants_plan:
        plan_text = load_plan()
        if plan_text:
            evidence["project_plan"] = {
                "ref": "PLAN",
                "status": "当前项目研究方案草案（非实测结果）",
                "text": plan_text,
            }
            sources["PLAN"] = {
                "id": "PLAN",
                "title": "当前项目研究方案",
                "location": "研究概览面板",
                "anchor": "overview",
            }

    if selected_papers:
        cards = []
        for paper in selected_papers:
            pid = paper["id"].upper()
            cards.append({
                "ref": pid,
                "short": paper.get("short", pid),
                "title": paper.get("title", ""),
                "level": paper.get("level", ""),
                "location": paper.get("location", ""),
                "finding": paper.get("finding", ""),
                "use": paper.get("use", ""),
                "limit": paper.get("limit", ""),
            })
            sources[pid] = {
                "id": pid,
                "title": paper.get("short") or paper.get("title", pid),
                "location": paper.get("location", "本地文献库"),
            }
        evidence["cards"] = cards

        pages_index = load_pdf_pages()
        passages = []
        for paper in selected_papers:
            pid = paper["id"].upper()
            page_map = pages_index.get(pid, {})
            if isinstance(page_map, dict):
                for pnum, excerpt in list(page_map.items())[:2]:
                    ref = f"{pid}:p{pnum}"
                    passages.append({"ref": ref, "excerpt": str(excerpt)[:600]})
                    sources[ref] = {
                        "id": pid,
                        "page": int(pnum) if str(pnum).isdigit() else None,
                        "title": paper.get("short") or pid,
                        "location": f"{paper.get('location', '')} p.{pnum}".strip(),
                    }
        if passages:
            evidence["passages"] = passages

    return evidence, sources
