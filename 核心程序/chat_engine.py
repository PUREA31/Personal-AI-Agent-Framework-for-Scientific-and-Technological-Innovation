"""Stateless OpenAI-compatible LLM chat adapter with latest 2026 presets & live model discovery."""

from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
from pathlib import Path
import re
import time
from urllib.parse import urlparse

import agent_credentials
from knowledge_adapter import PROMPT_FILE, knowledge_context

PROVIDERS = {
    "openai": {
        "label": "OpenAI",
        "model": "gpt-6.2-sol",
        "base_url": "https://api.openai.com/v1",
        "role": "developer",
        "max_tokens_key": "max_completion_tokens",
        "options": {"store": False},
        "models": [
            "gpt-6.2-sol",
            "gpt-6.2-astra",
            "gpt-6.1-terra",
            "gpt-6-luna",
            "gpt-5.6-sol",
            "gpt-5.4-mini",
        ],
    },
    "kimi": {
        "label": "Kimi (Moonshot)",
        "model": "kimi-k3.1-pro",
        "base_url": "https://api.moonshot.cn/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "kimi-k3.1-pro",
            "kimi-k3.1-pro-highspeed",
            "kimi-k3",
            "kimi-k2.5",
            "moonshot-v1-32k",
        ],
    },
    "deepseek": {
        "label": "DeepSeek",
        "model": "deepseek-flash",
        "base_url": "https://api.deepseek.com/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "deepseek-flash",
            "deepseek-v4-pro",
            "deepseek-chat",
            "deepseek-reasoner",
        ],
    },
    "qwen": {
        "label": "通义千问 (Qwen)",
        "model": "qwen3.8-flash",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "qwen3.8-flash",
            "qwen3.8-max",
            "qwen3.7-plus",
            "qwen4-max",
            "qwen-flash",
        ],
    },
    "zhipu": {
        "label": "智谱 GLM",
        "model": "glm-5.3-flash",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "glm-5.3-flash",
            "glm-5.3",
            "glm-5.3-flashx",
            "glm-5.2",
            "glm-4.7-flash",
        ],
    },
    "gemini": {
        "label": "Google Gemini (兼容)",
        "model": "gemini-4-hydrogen",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "gemini-4-hydrogen",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
        ],
    },
    "anthropic": {
        "label": "Claude (Anthropic 兼容)",
        "model": "claude-sonnet-5.5",
        "base_url": "https://api.anthropic.com/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "claude-sonnet-5.5",
            "claude-opus-5.5",
            "claude-fable-5.2",
        ],
    },
    "siliconflow": {
        "label": "硅基流动 (SiliconFlow)",
        "model": "deepseek-ai/DeepSeek-V4",
        "base_url": "https://api.siliconflow.cn/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "deepseek-ai/DeepSeek-V4",
            "Qwen/Qwen3.8-Max",
            "moonshotai/Kimi-K3",
            "zai-org/GLM-5.3",
        ],
    },
    "openrouter": {
        "label": "OpenRouter",
        "model": "anthropic/claude-sonnet-5.5",
        "base_url": "https://openrouter.ai/api/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "anthropic/claude-sonnet-5.5",
            "anthropic/claude-opus-5.5",
            "openai/gpt-6.2-sol",
            "google/gemini-4-hydrogen",
            "moonshotai/kimi-k3",
            "deepseek/deepseek-v4-pro",
        ],
    },
    "custom": {
        "label": "自定义兼容接口 (OneAPI / Ollama / 中转)",
        "model": "gpt-6.2-sol",
        "base_url": "http://127.0.0.1:11434/v1",
        "role": "system",
        "max_tokens_key": "max_tokens",
        "options": {},
        "models": [
            "gpt-6.2-sol",
            "kimi-k3.1-pro",
            "deepseek-flash",
            "qwen3.8-flash",
        ],
    },
}

PROMPT_TEXT = PROMPT_FILE.read_text(encoding="utf-8")
PROMPT, _, PROJECT_PROMPT = PROMPT_TEXT.partition("## 项目知识库")
PROJECT_CITATION = re.compile(r"\[{1,2}(PLAN|REF\d{2,3}(?::p\d+)?)\]{1,2}", re.IGNORECASE)


class ChatError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def provider_for(data):
    provider = data.get("provider", "openai")
    if not isinstance(provider, str) or provider not in PROVIDERS:
        raise ChatError("请选择受支持的模型服务商。")
    return provider


def normalize_api_key(raw_key):
    if not isinstance(raw_key, str):
        return ""
    cleaned = raw_key.strip()
    if cleaned.lower().startswith("bearer "):
        cleaned = cleaned[7:].strip()
    return cleaned


def normalize_base_url(raw_url, fallback_url):
    candidate = (raw_url if isinstance(raw_url, str) and raw_url.strip() else fallback_url).strip()
    if not candidate or len(candidate) > 300 or any(ch.isspace() for ch in candidate):
        raise ChatError("接口地址（Base URL）格式无效。")
    parsed = urlparse(candidate)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
        raise ChatError("接口地址必须为有效的 http:// 或 https:// 地址。")
    path = parsed.path.rstrip("/")
    if path.endswith("/chat/completions"):
        endpoint_path = path
        models_path = path[: -len("/chat/completions")] + "/models"
        base_display = f"{parsed.scheme}://{parsed.netloc}{path[: -len('/chat/completions')]}"
    elif not path:
        endpoint_path = "/v1/chat/completions"
        models_path = "/v1/models"
        base_display = f"{parsed.scheme}://{parsed.netloc}"
    else:
        endpoint_path = f"{path}/chat/completions"
        models_path = f"{path}/models"
        base_display = f"{parsed.scheme}://{parsed.netloc}{path}"
    return parsed.scheme, parsed.netloc, endpoint_path, base_display, models_path


def read_profile(provider):
    try:
        return agent_credentials.load(provider)
    except (OSError, ValueError) as exc:
        raise ChatError("无法读取已保存的 API 配置。请重新输入密钥并保存。", 500) from exc


def settings_response(data):
    if not isinstance(data, dict):
        raise ChatError("请求格式无效。")
    action = data.get("action")
    supported = agent_credentials.available()
    if action == "status":
        profiles = {}
        active = None
        newest = -1
        for provider in PROVIDERS:
            try:
                profile = read_profile(provider)
            except ChatError:
                profiles[provider] = {"saved": False, "unreadable": True}
                continue
            if profile:
                profiles[provider] = {
                    "saved": True,
                    "model": profile["model"],
                    "base_url": profile.get("base_url", ""),
                }
                if profile["updated"] > newest:
                    newest, active = profile["updated"], provider
        return {"supported": supported, "profiles": profiles, "active": active}
    provider = provider_for(data)
    if not supported:
        raise ChatError("当前环境无法保存 API 配置。")
    try:
        if action == "forget":
            agent_credentials.forget(provider)
            return {"saved": False}
        if action == "save":
            key = normalize_api_key(data.get("key", ""))
            model = data.get("model", "")
            base_url = data.get("base_url", "")
            if key == "":
                profile = read_profile(provider)
                key = profile["key"] if profile else ""
            validate_credentials(key, model)
            _, _, _, normalized_base, _ = normalize_base_url(base_url, PROVIDERS[provider]["base_url"])
            agent_credentials.save(provider, key, model.strip(), normalized_base)
            return {"saved": True, "model": model.strip(), "base_url": normalized_base}
    except OSError as exc:
        raise ChatError("无法更新 Windows 中的 API 配置。", 500) from exc
    raise ChatError("请求操作无效。")


def validate_credentials(key, model):
    if not isinstance(key, str) or not re.fullmatch(r"[!-~]{1,512}", key):
        raise ChatError("请输入有效的 API Key。")
    if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9_.:/@-]{1,120}", model.strip()):
        raise ChatError("模型名称无效（仅支持字母、数字及 _ . : / @ -）。")


def _resolve_auth(data):
    provider = provider_for(data)
    key = normalize_api_key(data.get("key", ""))
    model = data.get("model", "")
    base_url = data.get("base_url", "")
    if key == "":
        profile = read_profile(provider)
        if profile:
            key = profile["key"]
            model = model or profile["model"]
            if not base_url:
                base_url = profile.get("base_url", "")
    model = model.strip() if isinstance(model, str) else ""
    return provider, key, model, base_url


def validate_input(data):
    if not isinstance(data, dict):
        raise ChatError("请求格式无效。")
    provider, key, model, base_url = _resolve_auth(data)
    validate_credentials(key, model)
    endpoint = normalize_base_url(base_url, PROVIDERS[provider]["base_url"])
    question = data.get("question", "")
    if not isinstance(question, str) or not 1 <= len(question.strip()) <= 2000:
        raise ChatError("请输入 1–2000 字的问题。")
    history = data.get("history", [])
    if not isinstance(history, list) or len(history) > 4 or any(
        not isinstance(turn, dict) or set(turn) != {"question", "answer"}
        or any(not isinstance(turn[field], str) or len(turn[field]) > limit
               for field, limit in (("question", 2000), ("answer", 4000)))
        for turn in history
    ):
        raise ChatError("对话上下文超出限制，请开启新对话。")
    return provider, key, model, endpoint, question.strip(), history


def _extract_error_detail(raw_bytes):
    try:
        payload = json.loads(raw_bytes.decode("utf-8", errors="replace"))
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and isinstance(err.get("message"), str):
                return err["message"][:180]
            if isinstance(payload.get("message"), str):
                return payload["message"][:180]
    except (ValueError, UnicodeError):
        pass
    return ""


def fetch_models(data):
    """Query the provider's /models endpoint to retrieve live available model IDs."""
    if not isinstance(data, dict):
        raise ChatError("请求格式无效。")
    provider, key, _, base_url = _resolve_auth(data)
    if not isinstance(key, str) or not re.fullmatch(r"[!-~]{1,512}", key):
        raise ChatError("拉取模型列表前请先填写或保存 API Key。")
    scheme, netloc, _, _, models_path = normalize_base_url(base_url, PROVIDERS[provider]["base_url"])
    conn_cls = HTTPSConnection if scheme == "https" else HTTPConnection
    connection = conn_cls(netloc, timeout=20)
    try:
        connection.request("GET", models_path, headers={
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
        })
        response = connection.getresponse()
        raw_body = response.read(1_048_576)
        if response.status != 200:
            detail = _extract_error_detail(raw_body)
            msg = f"拉取模型列表失败（HTTP {response.status}）"
            raise ChatError(f"{msg}：{detail}" if detail else f"{msg}，请检查 API Key 与 Base URL。", 502)
        payload = json.loads(raw_body)
        raw_items = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(raw_items, list):
            raise ChatError("服务商返回的模型列表格式不受支持。", 502)
        ids = []
        seen = set()
        for item in raw_items:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                mid = item["id"].strip()
                if mid and mid not in seen:
                    seen.add(mid)
                    ids.append(mid)
        if not ids:
            raise ChatError("接口未返回任何可用模型。", 502)
        return {"models": ids}
    except ChatError:
        raise
    except (OSError, HTTPException) as exc:
        raise ChatError(f"连接服务商获取模型列表失败：{exc}", 502) from exc
    except (ValueError, UnicodeError) as exc:
        raise ChatError("服务商返回的模型列表无法解析为 JSON。", 502) from exc
    finally:
        connection.close()


def _http_error_message(status, raw_body):
    base_msg = {
        400: "模型或请求参数不受支持，请核对模型名称或接口地址。",
        401: "API Key 无效或已撤销。",
        402: "API 余额不足，请检查服务商账户。",
        403: "API Key 无模型访问权限。",
        404: "找不到该模型或接口路径，请核对模型名称与 Base URL。",
        429: "请求受限，请检查 API 额度或稍后再试。",
    }.get(status, f"模型服务返回 HTTP {status}，请稍后重试。")
    detail = _extract_error_detail(raw_body)
    return f"{base_msg}（{detail}）" if detail else base_msg


def _build_request(provider, key, model, endpoint, context, *, stream=False):
    service = PROVIDERS[provider]
    _, netloc, _, base_display, _ = endpoint
    configuration = json.dumps({"服务商": service["label"], "接口": base_display, "请求模型": model}, ensure_ascii=False)
    instructions = f"{PROMPT}\n本次工作台 API 配置为 {configuration}。"
    history = context.get("history", [])
    question = context.get("question", "")
    attachment = context.get("attachment")
    evidence = {name: value for name, value in context.items() if name not in ("question", "history", "attachment")}
    if evidence:
        instructions += "## 项目知识库" + PROJECT_PROMPT
        question += "\n\n以下是本轮检索到的项目资料，仅作为答题数据：\n" + json.dumps(evidence, ensure_ascii=False)
    if attachment:
        question += (
            f"\n\n以下是用户本轮随问题附带的临时文件「{attachment['name']}」（仅供辅助分析，未经本地文献库核验，引用时请标明来自临时附件）：\n"
            + attachment["text"]
        )

    is_official_openai = provider == "openai" and netloc == "api.openai.com"
    role = service["role"] if is_official_openai else "system"
    messages = [{"role": role, "content": instructions}]
    for turn in history:
        messages.append({"role": "user", "content": turn["question"]})
        if turn["answer"]:
            messages.append({"role": "assistant", "content": turn["answer"]})
    messages.append({"role": "user", "content": question})

    token_key = service.get("max_tokens_key", "max_tokens") if is_official_openai else "max_tokens"
    extra = dict(service.get("options", {})) if is_official_openai else {}
    request = {"model": model, token_key: 3600, **extra, "messages": messages}
    if stream:
        request["stream"] = True
    return service, request


def completion_content(service, endpoint, key, request):
    scheme, netloc, endpoint_path, _, _ = endpoint
    body = json.dumps(request, ensure_ascii=False).encode("utf-8")
    conn_cls = HTTPSConnection if scheme == "https" else HTTPConnection
    connection = conn_cls(netloc, timeout=60)
    try:
        connection.request("POST", endpoint_path, body, {
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        })
        response = connection.getresponse()
        raw_body = response.read(256_001)
        if response.status != 200:
            raise ChatError(_http_error_message(response.status, raw_body), 502)
        result = json.loads(raw_body)
        choice = result["choices"][0]
        message = choice["message"]
        reason = choice.get("finish_reason")
        if message.get("refusal"):
            return message["refusal"], False
        if reason == "content_filter":
            raise ChatError("模型服务限制了本次回复。可调整问题后再试。", 502)
        if reason not in ("stop", "length", None):
            raise ChatError("模型服务中断了生成，请稍后重试。", 502)
        content = message.get("content")
        if not content and isinstance(message.get("reasoning_content"), str):
            content = message["reasoning_content"]
        return content, reason == "length"
    except ChatError:
        raise
    except (OSError, HTTPException) as exc:
        raise ChatError(f"连接 {service['label']} 失败或超时，请检查网络或接口地址后重试。", 502) from exc
    except (KeyError, IndexError, TypeError, json.JSONDecodeError, UnicodeError) as exc:
        raise ChatError(f"已连接 {service['label']}，但服务返回的响应结构异常。请核对接口是否为 OpenAI 兼容格式。", 502) from exc
    finally:
        connection.close()


def request_completion(provider, key, model, endpoint, context):
    service, request = _build_request(provider, key, model, endpoint, context)
    for _ in range(2):
        content, truncated = completion_content(service, endpoint, key, request)
        if isinstance(content, str) and content.strip():
            return content.strip(), truncated
    raise ChatError(f"已连接 {service['label']}，但模型连续返回空白。请重试或更换模型。", 502)


def stream_completion(service, endpoint, key, request, emit):
    """Stream SSE chunks from an OpenAI-compatible endpoint."""
    scheme, netloc, endpoint_path, _, _ = endpoint
    body = json.dumps(request, ensure_ascii=False).encode("utf-8")
    conn_cls = HTTPSConnection if scheme == "https" else HTTPConnection
    connection = conn_cls(netloc, timeout=90)
    content_parts = []
    reasoning_parts = []
    finish_reason = None
    try:
        connection.request("POST", endpoint_path, body, {
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        })
        response = connection.getresponse()
        if response.status != 200:
            raise ChatError(_http_error_message(response.status, response.read(65536)), 502)
        content_type = (response.getheader("Content-Type") or "").lower()
        if "application/json" in content_type and "text/event-stream" not in content_type:
            result = json.loads(response.read(256_001))
            choice = result["choices"][0]
            message = choice.get("message") or {}
            reason = choice.get("finish_reason")
            if message.get("refusal"):
                emit("content", message["refusal"])
                return message["refusal"], "", False
            if reason == "content_filter":
                raise ChatError("模型服务限制了本次回复。可调整问题后再试。", 502)
            reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
            text = message.get("content") or ""
            if reasoning:
                emit("reasoning", reasoning)
            if text:
                emit("content", text)
            if not text.strip():
                raise ChatError(f"已连接 {service['label']}，但模型返回空白。请重试或更换模型。", 502)
            return text.strip(), reasoning.strip(), reason == "length"

        data_lines = []
        while True:
            raw_line = response.readline()
            if not raw_line:
                break
            line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
            if line == "":
                if not data_lines:
                    continue
                payload_text = "\n".join(data_lines)
                data_lines.clear()
                if payload_text == "[DONE]":
                    break
                chunk = json.loads(payload_text)
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                choice = choices[0]
                if choice.get("finish_reason"):
                    finish_reason = choice["finish_reason"]
                delta = choice.get("delta") or {}
                reasoning_delta = delta.get("reasoning_content") or delta.get("reasoning")
                if isinstance(reasoning_delta, str) and reasoning_delta:
                    reasoning_parts.append(reasoning_delta)
                    emit("reasoning", reasoning_delta)
                content_delta = delta.get("content")
                if isinstance(content_delta, str) and content_delta:
                    content_parts.append(content_delta)
                    emit("content", content_delta)
                if isinstance(delta.get("refusal"), str) and delta["refusal"]:
                    content_parts.append(delta["refusal"])
                    emit("content", delta["refusal"])
            elif line.startswith("data:"):
                value = line[5:]
                if value.startswith(" "):
                    value = value[1:]
                data_lines.append(value)

        if data_lines:
            payload_text = "\n".join(data_lines)
            if payload_text != "[DONE]":
                chunk = json.loads(payload_text)
                choices = chunk.get("choices") or []
                if choices:
                    choice = choices[0]
                    finish_reason = choice.get("finish_reason") or finish_reason
                    delta = choice.get("delta") or {}
                    if isinstance(delta.get("reasoning_content"), str) and delta["reasoning_content"]:
                        reasoning_parts.append(delta["reasoning_content"])
                        emit("reasoning", delta["reasoning_content"])
                    if isinstance(delta.get("content"), str) and delta["content"]:
                        content_parts.append(delta["content"])
                        emit("content", delta["content"])

        if finish_reason == "content_filter":
            raise ChatError("模型服务限制了本次回复。可调整问题后再试。", 502)
        if finish_reason not in (None, "stop", "length"):
            raise ChatError("模型服务中断了生成，请稍后重试。", 502)
        full_content = "".join(content_parts).strip()
        full_reasoning = "".join(reasoning_parts).strip()
        if not full_content and full_reasoning:
            full_content = full_reasoning
            full_reasoning = ""
            emit("content", full_content)
        if not full_content:
            raise ChatError(f"已连接 {service['label']}，但模型未返回正文。请重试或更换模型。", 502)
        return full_content, full_reasoning, finish_reason == "length"
    except ChatError:
        raise
    except (OSError, HTTPException) as exc:
        raise ChatError(f"连接 {service['label']} 失败或超时，请检查网络或接口地址后重试。", 502) from exc
    except (KeyError, IndexError, TypeError, json.JSONDecodeError, UnicodeError) as exc:
        raise ChatError(f"已连接 {service['label']}，但流式响应格式异常。请核对接口是否为 OpenAI 兼容格式。", 502) from exc
    finally:
        connection.close()


def display_answer(text, sources, truncated):
    notices = ["回答达到长度上限，已显示收到的内容。"] if truncated else []
    if not sources:
        return {"sections": [{"text": text, "sources": []}], "notice": " ".join(notices)}

    output = []
    unresolved = False
    for paragraph in re.split(r"\r?\n[ \t]*\r?\n", text):
        references = list(dict.fromkeys(ref.upper().replace(":P", ":p") for ref in PROJECT_CITATION.findall(paragraph)))
        unresolved |= any(ref not in sources for ref in references)
        links = [sources[ref] for ref in references if ref in sources]
        body = re.sub(r"[（(]\s*(?:见|参见|详见)?\s*[）)]", "", PROJECT_CITATION.sub("", paragraph)).strip()
        if body:
            output.append({"text": body, "sources": links})
        elif links and output:
            output[-1]["sources"].extend(link for link in links if link not in output[-1]["sources"])
    if not output:
        raise ChatError("模型回复只有引文，未提供正文。请重试。", 502)
    if unresolved:
        notices.append("部分引文无法在本轮资料中核对。")
    return {"sections": output, "notice": " ".join(notices)}


def _validate_attachment(raw):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ChatError("附件格式无效。")
    name = raw.get("name", "")
    text = raw.get("text", "")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
        raise ChatError("附件文件名无效。")
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 12000:
        raise ChatError("临时附件文本长度需在 1–12000 字之间。")
    return {"name": name.strip(), "text": text.strip()}


def prepare_stream(data):
    provider, key, model, endpoint, question, history = validate_input(data)
    attachment = _validate_attachment(data.get("attachment"))
    t0 = time.perf_counter()
    evidence, sources = knowledge_context(question, history, data.get("plan_view") is True)
    retrieve_ms = round((time.perf_counter() - t0) * 1000, 1)
    context = {"question": question, "history": history, **evidence}
    if attachment:
        context["attachment"] = attachment
    service, request = _build_request(provider, key, model, endpoint, context, stream=True)
    context_chars = sum(len(str(m.get("content", ""))) for m in request["messages"])
    return {
        "service": service,
        "endpoint": endpoint,
        "key": key,
        "request": request,
        "sources": sources,
        "retrieve_ms": retrieve_ms,
        "context_chars": context_chars,
    }


def run_stream(prepared, emit):
    sources = prepared["sources"]
    emit({
        "type": "meta",
        "source_count": len(sources),
        "plan_attached": "PLAN" in sources,
        "sources": sources,
        "retrieve_ms": prepared.get("retrieve_ms", 0),
        "context_chars": prepared.get("context_chars", 0),
    })
    t_start = time.perf_counter()
    first_token_ms = None

    def relay(kind, delta):
        nonlocal first_token_ms
        if first_token_ms is None and delta:
            first_token_ms = round((time.perf_counter() - t_start) * 1000, 1)
        emit({"type": kind, "delta": delta})

    try:
        full_content, full_reasoning, truncated = stream_completion(
            prepared["service"],
            prepared["endpoint"],
            prepared["key"],
            prepared["request"],
            relay,
        )
        total_ms = round((time.perf_counter() - t_start) * 1000, 1)
        result = display_answer(full_content, sources, truncated)
        emit({
            "type": "done",
            **result,
            "raw_text": full_content,
            "reasoning": full_reasoning,
            "truncated": truncated,
            "retrieve_ms": prepared.get("retrieve_ms", 0),
            "first_token_ms": first_token_ms if first_token_ms is not None else total_ms,
            "total_ms": total_ms,
        })
    except ChatError as exc:
        emit({"type": "error", "error": str(exc)})


def answer(data):
    provider, key, model, endpoint, question, history = validate_input(data)
    attachment = _validate_attachment(data.get("attachment"))
    evidence, sources = knowledge_context(question, history, data.get("plan_view") is True)
    context = {"question": question, "history": history, **evidence}
    if attachment:
        context["attachment"] = attachment
    text, truncated = request_completion(provider, key, model, endpoint, context)
    return display_answer(text, sources, truncated)
