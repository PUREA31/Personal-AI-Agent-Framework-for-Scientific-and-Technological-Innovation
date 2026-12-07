(() => {
  const byId = id => document.getElementById(`agent-${id}`);
  const panel = byId("panel");
  const toggle = byId("toggle");
  const close = byId("close");
  const wbToggle = byId("workbench-toggle");
  const wbExpand = byId("workbench-expand");
  const form = byId("form");
  const log = byId("log");
  const welcome = byId("welcome");
  const question = byId("question");
  const key = byId("key");
  const provider = byId("provider");
  const modelSelect = byId("model-select");
  const model = byId("model");
  const modelList = byId("model-list");
  const baseUrl = byId("baseurl");
  const fetchModelsBtn = byId("fetch-models");
  const settings = byId("settings");
  const status = byId("status");
  const send = byId("send");
  const save = byId("save");
  const forget = byId("forget");
  const profileState = byId("profile-state");
  const history = [];
  const credentials = new Map();
  const fetchedModelsByProvider = new Map();
  let profiles = {};
  let storageAvailable = false;
  let updatingSettings = false;
  let selectedProvider = provider.value;
  let pending = null;

  function syncModelSuggestions(option, overrideList = null) {
    let items = overrideList;
    if (!items && option) {
      items = fetchedModelsByProvider.get(option.value);
      if (!items) {
        try {
          items = JSON.parse(option.dataset.models || "[]");
        } catch {
          items = [];
        }
      }
    }
    items = items || [];
    if (modelList) {
      modelList.replaceChildren(...items.map(name => {
        const opt = document.createElement("option");
        opt.value = name;
        return opt;
      }));
    }
    if (modelSelect) {
      const options = items.map(name => {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        return opt;
      });
      const customOpt = document.createElement("option");
      customOpt.value = "__custom__";
      customOpt.textContent = "手动输入自定义模型 ID…";
      options.push(customOpt);
      modelSelect.replaceChildren(...options);
      const currentVal = model.value.trim();
      modelSelect.value = items.includes(currentVal) ? currentVal : "__custom__";
    }
  }

  model.value = provider.selectedOptions[0].dataset.model || "";
  if (baseUrl) baseUrl.value = provider.selectedOptions[0].dataset.baseurl || "";
  syncModelSuggestions(provider.selectedOptions[0]);

  modelSelect?.addEventListener("change", () => {
    if (modelSelect.value !== "__custom__") {
      model.value = modelSelect.value;
    } else {
      model.focus();
      model.select();
    }
  });
  model.addEventListener("input", () => {
    if (!modelSelect) return;
    const match = [...modelSelect.options].some(o => o.value === model.value.trim() && o.value !== "__custom__");
    modelSelect.value = match ? model.value.trim() : "__custom__";
  });

  function showProfile(message) {
    const saved = profiles[selectedProvider];
    save.disabled = !storageAvailable || !!pending || updatingSettings;
    forget.disabled = !!pending || updatingSettings;
    forget.hidden = !saved?.saved && !saved?.unreadable;
    key.placeholder = saved?.saved ? "已保存，留空使用" : "支持 sk-... 或 Bearer 密钥";
    profileState.textContent = message || (saved?.saved ? "已加密保存，可留空直接提问。"
      : saved?.unreadable ? "已保存的配置不可读取，请重新填写并保存。" : "");
  }

  function switchProfile(value) {
    selectedProvider = value;
    provider.value = value;
    const option = provider.selectedOptions[0];
    const current = credentials.get(value);
    key.value = current?.key || "";
    model.value = current?.model || profiles[value]?.model || option?.dataset.model || "";
    if (baseUrl) {
      baseUrl.value = current?.baseUrl || profiles[value]?.base_url || option?.dataset.baseurl || "";
    }
    syncModelSuggestions(option);
    showProfile();
  }

  async function profileRequest(data) {
    const response = await fetch("/api/agent/settings", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  provider.addEventListener("change", () => {
    credentials.set(selectedProvider, {
      key: key.value,
      model: model.value,
      baseUrl: baseUrl?.value || "",
    });
    switchProfile(provider.value);
  });

  const directConfig = document.getElementById("agent-standalone-config");
  const isDirect = Boolean(directConfig);
  if (isDirect) {
    const badge = panel.querySelector(".agent-badge");
    if (badge) badge.textContent = "单文件便携版 · 支持本地资料联动";
    save.hidden = true;
    byId("server-note").hidden = true;
    byId("standalone-controls").hidden = false;
    settings.open = true;
    byId("form").querySelector(".agent-hint").textContent =
      "Ctrl + Enter 快速发送 · 可在 API 设置中附上方案和文献卡";
  }

  if (!isDirect) {
    profileRequest({action: "status"}).then(result => {
      profiles = result.profiles;
      storageAvailable = result.supported;
      const untouched = !credentials.size && !key.value && model.value === provider.selectedOptions[0].dataset.model;
      if (result.active && untouched) switchProfile(result.active);
      else showProfile();
    }).catch(() => showProfile("无法读取保存配置。仍可手动填写 API Key。"));
  }

  async function updateProfile(action) {
    updatingSettings = true;
    provider.disabled = true;
    key.disabled = true;
    model.disabled = true;
    if (baseUrl) baseUrl.disabled = true;
    showProfile();
    let message;
    try {
      const result = await profileRequest({
        action,
        provider: selectedProvider,
        key: action === "save" ? key.value.trim() : "",
        model: model.value.trim(),
        base_url: baseUrl ? baseUrl.value.trim() : "",
      });
      profiles[selectedProvider] = result;
      credentials.delete(selectedProvider);
      key.value = "";
      if (result.model) model.value = result.model;
      if (baseUrl && result.base_url) baseUrl.value = result.base_url;
      message = action === "save" ? "已使用 Windows 加密保存。" : "已清除保存的配置。";
    } catch (error) {
      message = error.message;
    } finally {
      updatingSettings = false;
      provider.disabled = false;
      key.disabled = false;
      model.disabled = false;
      if (baseUrl) baseUrl.disabled = false;
      showProfile(message);
    }
  }

  save.addEventListener("click", () => updateProfile("save"));
  forget.addEventListener("click", () => updateProfile("forget"));
  fetchModelsBtn?.addEventListener("click", async () => {
    fetchModelsBtn.disabled = true;
    showProfile("正在从服务商接口拉取最新模型列表…");
    try {
      const data = {
        provider: selectedProvider,
        key: key.value.trim(),
        base_url: baseUrl ? baseUrl.value.trim() : "",
      };
      let models;
      if (isDirect) {
        const config = JSON.parse(directConfig.textContent);
        models = await fetchStandaloneModels(config, data);
      } else {
        const response = await fetch("/api/agent/models", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify(data),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "拉取模型列表失败。");
        models = result.models || [];
      }
      fetchedModelsByProvider.set(selectedProvider, models);
      if (!models.includes(model.value.trim()) && models.length) {
        model.value = models[0];
      }
      syncModelSuggestions(provider.selectedOptions[0], models);
      showProfile(`已获取 ${models.length} 个最新可用模型，可在下拉框直接选择。`);
    } catch (error) {
      showProfile(error.message);
    } finally {
      fetchModelsBtn.disabled = false;
    }
  });

  document.body.classList.add("ai-workspace");

  function notifyLayoutChange() {
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }

  function syncWorkbenchButtons() {
    if (wbToggle) {
      const collapsed = document.body.classList.contains("workbench-collapsed");
      wbToggle.textContent = collapsed ? "显示附属工作台" : "隐藏附属工作台";
    }
    if (wbExpand) {
      const wide = document.body.classList.contains("workbench-wide");
      wbExpand.textContent = wide ? "恢复分栏比例" : "放大工作台";
    }
  }

  function revealWorkbenchSubframe() {
    if (document.body.classList.contains("workbench-collapsed")) {
      document.body.classList.remove("workbench-collapsed");
      syncWorkbenchButtons();
      notifyLayoutChange();
    }
  }

  function setOpen(open, focusTarget = true) {
    panel.hidden = !open;
    toggle.hidden = open;
    toggle.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("agent-open", open);
    notifyLayoutChange();
    if (focusTarget) (open ? question : toggle).focus();
  }

  function element(tag, text, className = "") {
    const item = document.createElement(tag);
    item.className = className;
    item.textContent = text;
    return item;
  }

  function setBusy(busy) {
    send.disabled = busy;
    provider.disabled = busy;
    send.textContent = busy ? "思考中…" : "发送";
    showProfile();
  }

  const USER_ICON = '<svg class="turn-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.8-3.8 5-5.5 8-5.5s6.2 1.7 8 5.5"/></svg>';
  const AI_SPARK_ICON = '<svg class="turn-icon is-ai" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3 11.7 8.3 17 10l-5.3 1.7L10 17l-1.7-5.3L3 10l5.3-1.7L10 3z"/><path d="M18.5 3.5 19.3 5.7 21.5 6.5l-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/></svg>';

  function createTurnHeader(isUser, metaText = "") {
    const head = element("div", "", "turn-head");
    head.innerHTML = isUser ? USER_ICON : AI_SPARK_ICON;
    const name = element("span", isUser ? "研究员" : "科研智能助手", "turn-author");
    head.append(name);
    if (metaText) head.append(element("span", metaText, "turn-meta"));
    return head;
  }

  function appendFormattedLine(target, rawText) {
    const clean = rawText.replace(/\*\*(.+?)\*\*/g, "$1");
    const leadMatch = clean.match(/^([^：:]{2,24}[：:])\s*(.+)$/);
    if (leadMatch) {
      target.append(element("strong", leadMatch[1] + " "));
      target.append(document.createTextNode(leadMatch[2]));
    } else {
      target.textContent = clean;
    }
  }

  function renderRichBody(container, text) {
    const lines = text.split(/\r?\n/);
    let list = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) { list = null; continue; }
      const bullet = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (bullet) {
        if (!list) {
          list = element("ul", "", "turn-bullets");
          container.append(list);
        }
        const li = element("li", "");
        appendFormattedLine(li, bullet[1]);
        list.append(li);
      } else {
        list = null;
        const p = element("p", "");
        appendFormattedLine(p, trimmed);
        container.append(p);
      }
    }
  }

  function renderUserTurn(text) {
    const turn = element("div", "", "agent-turn user");
    turn.append(createTurnHeader(true, "· 提问"));
    turn.append(element("p", text, "turn-user-text"));
    return turn;
  }

  function renderAnswer(sections, elapsedSec = null) {
    const turn = element("article", "", "agent-turn");
    const meta = elapsedSec === null ? "" : `· ${elapsedSec.toFixed(1)}s`;
    turn.append(createTurnHeader(false, meta));
    for (const section of sections) {
      const part = element("section", "");
      renderRichBody(part, section.text);
      const links = element("div", "", "agent-sources");
      for (const source of section.sources) {
        const isPlan = Boolean(source.anchor) || source.id === "PLAN";
        const link = element("a", source.anchor ? source.location : `${source.id} · ${source.location}`,
          isPlan ? "is-plan" : "is-lit");
        link.title = source.title || source.id;
        if (source.anchor) {
          link.href = `#${encodeURIComponent(source.anchor)}`;
        } else {
          link.href = `#paper-${encodeURIComponent(source.id)}`;
          link.dataset.citationId = source.id;
          if (source.page) link.dataset.citationPage = String(source.page);
        }
        link.addEventListener("click", event => {
          revealWorkbenchSubframe();
          if (!source.anchor) {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent("agent-open-source", {
              detail: {
                id: source.id,
                page: source.page || null,
                excerpt: source.excerpt || "",
                title: source.title || "",
                location: source.location || "",
              },
            }));
            location.hash = `paper-${encodeURIComponent(source.id)}`;
          }
          if (matchMedia("(max-width: 1023px)").matches) setOpen(false);
        });
        links.append(link);
      }
      if (links.childElementCount) part.append(links);
      turn.append(part);
    }
    log.append(turn);
  }

  window.openAgentSettings = () => {
    setOpen(true, false);
    settings.open = true;
    settings.scrollIntoView({block: "nearest"});
    (key.value.trim() ? model : key).focus();
  };
  document.getElementById("nav-api-settings")?.addEventListener("click", () => window.openAgentSettings());

  const THEMES = [
    {id: "dark", label: "实验室暗色"},
    {id: "light", label: "日间学术白"},
    {id: "teal", label: "临床薄荷青"},
    {id: "navy", label: "深海科研蓝"},
    {id: "nord", label: "晨雾学术灰"},
  ];
  const LAYOUTS = ["layout-c", "layout-a", "layout-b"];
  const themeBtn = document.getElementById("nav-theme-toggle");

  function applyTheme(theme) {
    const valid = THEMES.some(t => t.id === theme) ? theme : "dark";
    document.documentElement.dataset.theme = valid;
    const idx = THEMES.findIndex(t => t.id === valid);
    const nextTheme = THEMES[(idx + 1) % THEMES.length];
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", String(valid === "dark" || valid === "navy"));
      const label = themeBtn.querySelector(".nav-label");
      const text = `切换：${nextTheme.label}`;
      if (label) label.textContent = text;
      else themeBtn.textContent = text;
      themeBtn.title = `当前：${THEMES[idx].label} · 点击切换为 ${nextTheme.label}`;
    }
    for (const card of document.querySelectorAll("[data-theme-card]")) {
      card.dataset.active = String(card.dataset.themeCard === valid);
    }
    try { localStorage.setItem("workbench-theme", valid); } catch {}
    window.dispatchEvent(new Event("workbench-theme-change"));
  }

  function applyLayout(layout) {
    const valid = LAYOUTS.includes(layout) ? layout : "layout-c";
    document.body.dataset.layout = valid;
    for (const card of document.querySelectorAll("[data-layout-card]")) {
      card.dataset.active = String(card.dataset.layoutCard === valid);
    }
    try { localStorage.setItem("workbench-layout", valid); } catch {}
    notifyLayoutChange();
  }

  let initialTheme = "dark";
  let initialLayout = "layout-c";
  try {
    initialTheme = localStorage.getItem("workbench-theme") || "dark";
    initialLayout = localStorage.getItem("workbench-layout") || "layout-c";
  } catch {}
  applyTheme(initialTheme);
  applyLayout(initialLayout);

  themeBtn?.addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme || "dark";
    const idx = THEMES.findIndex(t => t.id === cur);
    applyTheme(THEMES[(idx + 1) % THEMES.length].id);
  });

  for (const btn of document.querySelectorAll("[data-apply-theme]")) {
    btn.addEventListener("click", () => applyTheme(btn.dataset.applyTheme));
  }
  for (const btn of document.querySelectorAll("[data-apply-layout]")) {
    btn.addEventListener("click", () => applyLayout(btn.dataset.applyLayout));
  }

  const rail = document.querySelector(".workbench-rail");
  const railExpandBtn = document.getElementById("rail-expand-btn");
  railExpandBtn?.addEventListener("click", () => {
    const expanded = rail?.classList.toggle("rail-expanded");
    railExpandBtn.setAttribute("aria-expanded", String(Boolean(expanded)));
  });
  for (const navLink of document.querySelectorAll(".workbench-nav a[data-workspace]")) {
    navLink.addEventListener("click", () => {
      revealWorkbenchSubframe();
      rail?.classList.remove("rail-expanded");
      railExpandBtn?.setAttribute("aria-expanded", "false");
    });
  }

  const resizer = document.getElementById("split-resizer");
  if (resizer) {
    let dragging = false;
    const setSplit = pct => {
      const clamped = Math.max(35, Math.min(75, pct));
      document.body.classList.remove("workbench-wide");
      document.documentElement.style.setProperty("--split-left", `${clamped.toFixed(1)}%`);
      syncWorkbenchButtons();
      notifyLayoutChange();
    };
    resizer.addEventListener("pointerdown", event => {
      dragging = true;
      resizer.classList.add("is-dragging");
      resizer.setPointerCapture(event.pointerId);
    });
    resizer.addEventListener("pointermove", event => {
      if (!dragging || !window.innerWidth) return;
      setSplit((event.clientX / window.innerWidth) * 100);
    });
    const stopDrag = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("is-dragging");
    };
    resizer.addEventListener("pointerup", stopDrag);
    resizer.addEventListener("pointercancel", stopDrag);
    resizer.addEventListener("keydown", event => {
      const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--split-left")) || 60;
      if (event.key === "ArrowLeft") { event.preventDefault(); setSplit(cur - 3); }
      if (event.key === "ArrowRight") { event.preventDefault(); setSplit(cur + 3); }
    });
  }

  toggle.addEventListener("click", () => setOpen(true));
  close.addEventListener("click", () => setOpen(false));
  wbToggle?.addEventListener("click", () => {
    document.body.classList.toggle("workbench-collapsed");
    syncWorkbenchButtons();
    notifyLayoutChange();
  });
  wbExpand?.addEventListener("click", () => {
    document.body.classList.remove("workbench-collapsed");
    document.body.classList.toggle("workbench-wide");
    syncWorkbenchButtons();
    notifyLayoutChange();
  });
  for (const sublink of panel.querySelectorAll(".agent-sublink")) {
    sublink.addEventListener("click", () => {
      revealWorkbenchSubframe();
      if (matchMedia("(max-width: 1023px)").matches) setOpen(false);
    });
  }
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") setOpen(false);
  });
  setOpen(true, false);
  syncWorkbenchButtons();

  byId("new").addEventListener("click", () => {
    pending?.abort();
    pending = null;
    history.length = 0;
    log.replaceChildren(welcome);
    welcome.hidden = false;
    question.value = "";
    status.textContent = "";
    setBusy(false);
    question.focus();
  });

  for (const example of panel.querySelectorAll(".agent-example")) {
    example.addEventListener("click", () => {
      const promptSpan = example.querySelector("span:last-child");
      question.value = (promptSpan ? promptSpan.textContent : example.textContent).trim();
      question.focus();
    });
  }

  question.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const prompt = question.value.trim();
    const apiKey = key.value.trim();
    const modelName = model.value.trim();
    if (!prompt) {
      status.textContent = "请输入问题。";
      question.focus();
      return;
    }
    if (!apiKey && (!profiles[selectedProvider]?.saved || isDirect)) {
      settings.open = true;
      status.textContent = "请先填写 API Key。";
      key.focus();
      return;
    }

    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    setBusy(true);
    status.textContent = "正在生成回答…";
    const startTime = performance.now();

    try {
      const payload = {
        provider: selectedProvider,
        key: apiKey,
        model: modelName,
        base_url: baseUrl ? baseUrl.value.trim() : "",
        question: prompt,
        history: history.slice(-4),
        plan_view: document.getElementById("workspace-overview")?.hidden === false,
      };
      let data;
      if (isDirect) {
        const config = JSON.parse(directConfig.textContent);
        const attach = byId("attach-project").checked;
        data = await requestStandaloneAnswer(config, payload, attach, controller.signal);
      } else {
        const response = await fetch("/api/agent/chat", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        data = await response.json();
        if (!response.ok) throw new Error(data.error || "请求失败，请重试。");
      }

      welcome.hidden = true;
      log.append(renderUserTurn(prompt));
      renderAnswer(data.sections, (performance.now() - startTime) / 1000);
      log.scrollTop = log.scrollHeight;
      history.push({question: prompt, answer: data.sections.map(s => s.text).join("\n\n")});
      question.value = "";
      status.textContent = data.notice || "";
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = error.message;
    } finally {
      if (pending === controller) {
        pending = null;
        setBusy(false);
      }
    }
  });
})();
