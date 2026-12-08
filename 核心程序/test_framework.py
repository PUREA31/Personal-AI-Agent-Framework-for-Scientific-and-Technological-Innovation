"""Unit tests for the Generic Research Agent Workbench framework."""

from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import app
import chat_engine
import knowledge_adapter

OPEN_LOCAL = build_opener(ProxyHandler({})).open


class KnowledgeAdapterTests(unittest.TestCase):
    def test_explicit_ref_retrieves_matching_card(self):
        evidence, sources = knowledge_adapter.knowledge_context("请解释 REF01 的适用边界")
        self.assertIn("cards", evidence)
        self.assertEqual(evidence["cards"][0]["ref"], "REF01")
        self.assertIn("REF01", sources)

    def test_plan_view_attaches_project_plan(self):
        evidence, sources = knowledge_adapter.knowledge_context("随便问一个问题", plan_view=True)
        self.assertIn("project_plan", evidence)
        self.assertIn("PLAN", sources)

    def test_general_question_without_plan_view_returns_empty(self):
        evidence, sources = knowledge_adapter.knowledge_context("今天天气怎么样？", plan_view=False)
        self.assertEqual(evidence, {})
        self.assertEqual(sources, {})


class ChatEngineTests(unittest.TestCase):
    def test_kimi_and_custom_provider_validation(self):
        self.assertIn("kimi", chat_engine.PROVIDERS)
        self.assertIn("anthropic", chat_engine.PROVIDERS)
        self.assertEqual(chat_engine.PROVIDERS["openai"]["model"], "gpt-6.2-sol")
        self.assertEqual(chat_engine.PROVIDERS["kimi"]["model"], "kimi-k3.1-pro")
        provider, key, model, endpoint, question, _ = chat_engine.validate_input({
            "provider": "kimi",
            "key": "Bearer sk-kimi-test123",
            "model": "kimi-k3.1-pro",
            "question": "你好",
        })
        self.assertEqual(provider, "kimi")
        self.assertEqual(key, "sk-kimi-test123")
        self.assertEqual(model, "kimi-k3.1-pro")
        self.assertEqual(endpoint, ("https", "api.moonshot.cn", "/v1/chat/completions", "https://api.moonshot.cn/v1", "/v1/models"))

    def test_slash_model_and_custom_base_url_normalization(self):
        _, _, model, endpoint, _, _ = chat_engine.validate_input({
            "provider": "siliconflow",
            "key": "sk-sf-test",
            "model": "deepseek-ai/DeepSeek-V4",
            "base_url": "https://my-proxy.example.com",
            "question": "测试",
        })
        self.assertEqual(model, "deepseek-ai/DeepSeek-V4")
        self.assertEqual(endpoint[2], "/v1/chat/completions")
        self.assertEqual(endpoint[4], "/v1/models")

        _, _, _, endpoint2, _, _ = chat_engine.validate_input({
            "provider": "zhipu",
            "key": "sk-zp-test",
            "model": "glm-5.3-flash",
            "base_url": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            "question": "测试",
        })
        self.assertEqual(endpoint2[2], "/api/paas/v4/chat/completions")
        self.assertEqual(endpoint2[4], "/api/paas/v4/models")

    def test_display_answer_parses_citations(self):
        sources = {
            "PLAN": {"id": "PLAN", "title": "方案", "location": "研究概览", "anchor": "overview"},
            "REF01": {"id": "REF01", "title": "文献 1", "location": "Vol. 12"},
        }
        result = chat_engine.display_answer(
            "第一段依据方案设定 [PLAN]。\n\n第二段参考示例文献 [REF01]。",
            sources,
            truncated=False,
        )
        self.assertEqual(len(result["sections"]), 2)
        self.assertEqual(result["sections"][0]["sources"][0]["id"], "PLAN")
        self.assertEqual(result["sections"][1]["sources"][0]["id"], "REF01")
        self.assertEqual(result["notice"], "")

    def test_validate_input_rejects_empty_question(self):
        with self.assertRaises(chat_engine.ChatError):
            chat_engine.validate_input({"provider": "openai", "key": "sk-test", "model": "gpt-4o-mini", "question": "   "})

    def test_stream_completion_parses_sse_and_attachment(self):
        with patch("chat_engine.HTTPSConnection") as https:
            response = https.return_value.getresponse.return_value
            response.status = 200
            response.getheader.return_value = "text/event-stream"
            response.readline.side_effect = [
                b'data: {"choices":[{"delta":{"reasoning_content":"\xe6\x80\x9d\xe8\x80\x83"}}]}\n',
                b'\n',
                b'data: {"choices":[{"delta":{"content":"\xe6\xb5\x81\xe5\xbc\x8f\xe5\x9b\x9e\xe7\xad\x94"}}]}\n',
                b'\n',
                b'data: [DONE]\n',
                b'\n',
                b'',
            ]
            events = []
            service = chat_engine.PROVIDERS["deepseek"]
            endpoint = ("https", "api.deepseek.com", "/v1/chat/completions", "https://api.deepseek.com/v1", "/v1/models")
            _, req = chat_engine._build_request(
                "deepseek", "sk-test", "deepseek-chat", endpoint,
                {"question": "分析数据", "attachment": {"name": "sample.csv", "text": "t,q\n2,18"}},
                stream=True,
            )
            content, reasoning, truncated = chat_engine.stream_completion(
                service, endpoint, "sk-test", req, lambda k, d: events.append((k, d))
            )
            self.assertEqual((content, reasoning, truncated), ("流式回答", "思考", False))
            self.assertEqual(events, [("reasoning", "思考"), ("content", "流式回答")])
            self.assertIn("sample.csv", req["messages"][-1]["content"])


class WebServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        cls.port = cls.server.server_port
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_health_endpoint(self):
        with OPEN_LOCAL(f"http://127.0.0.1:{self.port}/api/health") as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["app"], app.APP_SIGNATURE)

    def test_homepage_renders_generic_ui_and_providers(self):
        with OPEN_LOCAL(f"http://127.0.0.1:{self.port}/") as resp:
            self.assertEqual(resp.status, 200)
            html = resp.read().decode("utf-8")
        self.assertIn("AI 科研问答主界面", html)
        self.assertIn("Kimi (Moonshot)", html)
        self.assertIn("agent-baseurl", html)
        self.assertIn("workspace-overview", html)
        self.assertIn("workspace-literature", html)
        self.assertIn("workspace-themes", html)
        self.assertIn("workspace-custom", html)
        self.assertNotIn("硝苯地平", html)

    def test_ui_gallery_image_served(self):
        with OPEN_LOCAL(f"http://127.0.0.1:{self.port}/ui-gallery/01_%E5%AE%9E%E9%AA%8C%E5%AE%A4%E6%9A%97%E8%89%B2_%E5%B8%83%E5%B1%80C.png") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Content-Type"), "image/png")

    def test_settings_status_endpoint(self):
        req = Request(
            f"http://127.0.0.1:{self.port}/api/agent/settings",
            data=json.dumps({"action": "status"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with OPEN_LOCAL(req) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        self.assertIn("profiles", payload)
        self.assertIn("supported", payload)

    def test_models_endpoint_requires_key(self):
        req = Request(
            f"http://127.0.0.1:{self.port}/api/agent/models",
            data=json.dumps({"provider": "kimi", "key": ""}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(HTTPError) as ctx:
            OPEN_LOCAL(req)
        self.assertEqual(ctx.exception.code, 400)

    def test_chat_validation_returns_400(self):
        req = Request(
            f"http://127.0.0.1:{self.port}/api/agent/chat",
            data=json.dumps({"provider": "openai", "key": "", "model": "gpt-4o-mini", "question": ""}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(HTTPError) as ctx:
            OPEN_LOCAL(req)
        self.assertEqual(ctx.exception.code, 400)

    def test_standalone_html_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "standalone.html"
            out.write_text(app.render_page(standalone_chat=True), encoding="utf-8")
            content = out.read_text(encoding="utf-8")
            self.assertIn("agent-standalone-config", content)
            self.assertIn("requestStandaloneAnswer", content)
            self.assertIn("requestStandaloneStream", content)
            self.assertIn("api.moonshot.cn", content)
            self.assertNotIn("硝苯地平", content)

    def test_stream_endpoint_returns_sse_events(self):
        with patch("chat_engine.HTTPSConnection") as https:
            response = https.return_value.getresponse.return_value
            response.status = 200
            response.getheader.return_value = "text/event-stream; charset=utf-8"
            response.readline.side_effect = [
                b'data: {"choices":[{"delta":{"content":"\xe6\xb5\x8b\xe8\xaf\x95 [REF01]"}}]}\n',
                b'\n',
                b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
                b'\n',
                b'data: [DONE]\n',
                b'\n',
                b'',
            ]
            req = Request(
                f"http://127.0.0.1:{self.port}/api/agent/stream",
                data=json.dumps({
                    "provider": "deepseek",
                    "key": "sk-test",
                    "model": "deepseek-chat",
                    "question": "解释 REF01",
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with OPEN_LOCAL(req) as resp:
                self.assertEqual(resp.status, 200)
                body = resp.read().decode("utf-8")
            events = [json.loads(line[6:]) for line in body.splitlines() if line.startswith("data: ")]
            self.assertEqual([e["type"] for e in events], ["meta", "content", "done"])
            self.assertIn("retrieve_ms", events[0])
            self.assertIn("first_token_ms", events[2])
            self.assertEqual(events[2]["sections"][0]["sources"][0]["id"], "REF01")


if __name__ == "__main__":
    unittest.main()
