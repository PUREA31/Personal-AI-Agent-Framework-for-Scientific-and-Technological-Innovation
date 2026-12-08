(() => {
  const byId = id => document.getElementById(`agent-${id}`);
  const panel = byId("panel");
  const toggle = byId("toggle");
  const close = byId("close");
  const wbToggle = byId("workbench-toggle");
  const wbExpand = byId("workbench-expand");
  const sessionsBtn = byId("sessions-btn");
  const sessionsDrawer = byId("sessions-drawer");
  const sessionsList = byId("sessions-list");
  const exportMdBtn = byId("export-md");
  const exportJsonBtn = byId("export-json");
  const form = byId("form");
  const log = byId("log");
  const welcome = byId("welcome");
  const question = byId("question");
  const composerBox = byId("composer-box");
  const attachBtn = byId("attach-btn");
  const fileInput = byId("file-input");
  const attachmentChip = byId("attachment-chip");
  const attachmentName = byId("attachment-name");
  const attachmentClear = byId("attachment-clear");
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
  const stopBtn = byId("stop");
  const save = byId("save");
  const forget = byId("forget");
  const profileState = byId("profile-state");
  const credentials = new Map();
  const fetchedModelsByProvider = new Map();
  let profiles = {};
  let storageAvailable = false;
  let updatingSettings = false;
  let selectedProvider = provider.value;
  let pending = null;
  let pendingAttachment = null;

  const directConfig = document.getElementById("agent-standalone-config");
  const isDirect = Boolean(directConfig);

  // --- Local Persistence (IndexedDB with localStorage fallback) ---
  const DB_NAME = "generic-research-agent-chat";
  const DB_VERSION = 1;
  const LS_KEY = "generic-research-agent-sessions-v1";
  const LS_DRAFT = "generic-research-agent-draft-v1";
  let sessions = [];
  let activeSessionId = null;
  let dbPromise = null;

  function openChatDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(resolve => {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", {keyPath: "id"});
          if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", {keyPath: "key"});
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function dbLoadAll() {
    const db = await openChatDb();
    if (db) {
      try {
        return await new Promise(resolve => {
          const tx = db.transaction(["sessions", "meta"], "readonly");
          const allReq = tx.objectStore("sessions").getAll();
          const activeReq = tx.objectStore("meta").get("activeSessionId");
          const draftReq = tx.objectStore("meta").get("draft");
          tx.oncomplete = () => resolve({
            sessions: (allReq.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
            activeId: activeReq.result?.value || null,
            draft: draftReq.result?.value || "",
          });
          tx.onerror = () => resolve(null);
        });
      } catch {}
    }
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEY) || "null");
      const draft = localStorage.getItem(LS_DRAFT) || "";
      if (saved && Array.isArray(saved.sessions)) return {...saved, draft};
    } catch {}
    return {sessions: [], activeId: null, draft: ""};
  }

  async function dbSaveSession(session) {
    const db = await openChatDb();
    if (db) {
      try {
        await new Promise(resolve => {
          const tx = db.transaction(["sessions", "meta"], "readwrite");
          tx.objectStore("sessions").put(session);
          tx.objectStore("meta").put({key: "activeSessionId", value: activeSessionId});
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
        return;
      } catch {}
    }
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({sessions: sessions.slice(0, 30), activeId: activeSessionId}));
    } catch {}
  }

  async function dbDeleteSession(id) {
    const db = await openChatDb();
    if (db) {
      try {
        await new Promise(resolve => {
          const tx = db.transaction(["sessions", "meta"], "readwrite");
          tx.objectStore("sessions").delete(id);
          tx.objectStore("meta").put({key: "activeSessionId", value: activeSessionId});
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
        return;
      } catch {}
    }
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({sessions: sessions.slice(0, 30), activeId: activeSessionId}));
    } catch {}
  }

  async function dbSaveMeta(metaKey, value) {
    const db = await openChatDb();
    if (db) {
      try {
        await new Promise(resolve => {
          const tx = db.transaction("meta", "readwrite");
          tx.objectStore("meta").put({key: metaKey, value});
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
        return;
      } catch {}
    }
    if (metaKey === "draft") {
      try { localStorage.setItem(LS_DRAFT, value || ""); } catch {}
    } else if (metaKey === "activeSessionId") {
      try { localStorage.setItem(LS_KEY, JSON.stringify({sessions: sessions.slice(0, 30), activeId: value})); } catch {}
    }
  }

  function makeSessionId() {
    return "s-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
  }

  function currentSession() {
    return sessions.find(s => s.id === activeSessionId) || null;
  }

  function ensureSession(seedTitle = "新科研对话") {
    let cur = currentSession();
    if (!cur) {
      cur = {id: makeSessionId(), title: seedTitle, updatedAt: Date.now(), turns: []};
      sessions.unshift(cur);
      activeSessionId = cur.id;
    }
    return cur;
  }

  function recentHistory(limitTurns = null) {
    const cur = currentSession();
    if (!cur) return [];
    const list = limitTurns === null ? cur.turns : cur.turns.slice(0, limitTurns);
    return list.slice(-4).map(t => ({
      question: t.question,
      answer: Array.from(t.answer || "").slice(0, 4000).join(""),
    }));
  }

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

  if (isDirect) {
    const badge = panel.querySelector(".agent-badge");
    if (badge) badge.textContent = "单文件便携版 · 支持本地资料联动";
    save.hidden = true;
    byId("server-note").hidden = true;
    byId("standalone-controls").hidden = false;
    settings.open = true;
    byId("form").querySelector(".agent-hint").textContent =
      "Ctrl + Enter 快速发送 · 支持流式输出与拖拽文件 · 可在 API 设置中附上方案和文献卡";
  }

  const loadedProfiles = isDirect ? Promise.resolve() : profileRequest({action: "status"}).then(result => {
    profiles = result.profiles;
    storageAvailable = result.supported;
    const untouched = !credentials.size && !key.value && model.value === provider.selectedOptions[0].dataset.model;
    if (result.active && untouched) switchProfile(result.active);
    else showProfile();
  }).catch(() => showProfile("无法读取保存配置。仍可手动填写 API Key。"));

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
    if (text) item.textContent = text;
    return item;
  }

  function setBusy(busy) {
    send.disabled = busy;
    provider.disabled = busy;
    send.textContent = busy ? "思考中…" : "发送";
    if (stopBtn) stopBtn.hidden = !busy;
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

  function openSourceTarget(source, event) {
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
  }

  function buildSourceLink(source, compact = false) {
    const isPlan = Boolean(source.anchor) || source.id === "PLAN";
    const label = compact ? source.id : (source.anchor ? source.location : `${source.id} · ${source.location}`);
    const link = element("a", label, (compact ? "inline-cite" : "") + (isPlan ? " is-plan" : " is-lit"));
    link.title = source.title || source.id;
    if (source.anchor) {
      link.href = `#${encodeURIComponent(source.anchor)}`;
    } else {
      link.href = `#paper-${encodeURIComponent(source.id)}`;
      link.dataset.citationId = source.id;
      if (source.page) link.dataset.citationPage = String(source.page);
    }
    link.addEventListener("click", event => openSourceTarget(source, event));
    return link;
  }

  function appendMathNodes(target, expr) {
    const parts = expr.split(/([_^]\{[^}]+\}|[_^][A-Za-z0-9]+)/g);
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("_")) {
        const sub = document.createElement("sub");
        sub.textContent = part.slice(1).replace(/^\{|\}$/g, "");
        target.append(sub);
      } else if (part.startsWith("^")) {
        const sup = document.createElement("sup");
        sup.textContent = part.slice(1).replace(/^\{|\}$/g, "");
        target.append(sup);
      } else {
        target.append(document.createTextNode(part));
      }
    }
  }

  const INLINE_TOKEN = /(\[\[?(?:PLAN|REF\d{2,3}(?::p\d+)?)\]\]?|`[^`\n]+`|\$[^$\n]+\$|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/gi;

  function appendInline(target, rawText, sourceMap = null) {
    let lastIndex = 0;
    INLINE_TOKEN.lastIndex = 0;
    let match;
    while ((match = INLINE_TOKEN.exec(rawText)) !== null) {
      if (match.index > lastIndex) {
        target.append(document.createTextNode(rawText.slice(lastIndex, match.index)));
      }
      const token = match[0];
      if (token.startsWith("[")) {
        const ref = token.replace(/^\[+|\]+$/g, "").toUpperCase().replace(":P", ":p");
        const source = sourceMap?.[ref] || sourceMap?.[ref.split(":")[0]];
        if (source) {
          target.append(buildSourceLink({...source, id: ref}, true));
        } else {
          target.append(document.createTextNode(token));
        }
      } else if (token.startsWith("`")) {
        target.append(element("code", token.slice(1, -1), "turn-inline-code"));
      } else if (token.startsWith("$")) {
        const span = element("span", "", "turn-math-inline");
        appendMathNodes(span, token.slice(1, -1));
        target.append(span);
      } else if (token.startsWith("**")) {
        const strong = document.createElement("strong");
        appendInline(strong, token.slice(2, -2), sourceMap);
        target.append(strong);
      } else if (token.startsWith("*")) {
        const em = document.createElement("em");
        appendInline(em, token.slice(1, -1), sourceMap);
        target.append(em);
      }
      lastIndex = INLINE_TOKEN.lastIndex;
    }
    if (lastIndex < rawText.length) {
      target.append(document.createTextNode(rawText.slice(lastIndex)));
    }
  }

  function appendFormattedLine(target, rawText, sourceMap = null) {
    const clean = rawText.replace(/\*\*(.+?)\*\*/g, "$1");
    const leadMatch = !rawText.includes("`") && !rawText.includes("$")
      ? clean.match(/^([^：:]{2,24}[：:])\s*(.+)$/) : null;
    if (leadMatch && rawText.startsWith(leadMatch[1])) {
      target.append(element("strong", leadMatch[1] + " "));
      appendInline(target, rawText.slice(leadMatch[1].length).trimStart(), sourceMap);
    } else {
      appendInline(target, rawText, sourceMap);
    }
  }

  function isTableDivider(line) {
    return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
  }

  function splitTableRow(line) {
    return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
  }

  function renderRichBody(container, text, sourceMap = null) {
    container.replaceChildren();
    const lines = text.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (!trimmed) { i++; continue; }

      const fenceMatch = trimmed.match(/^```([A-Za-z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || "text";
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const codeText = codeLines.join("\n");
        const fig = element("figure", "", "turn-code-figure");
        const bar = element("figcaption", "", "turn-code-bar");
        bar.append(element("span", lang));
        const copyCodeBtn = element("button", "复制代码", "turn-action-btn");
        copyCodeBtn.type = "button";
        copyCodeBtn.addEventListener("click", () => {
          navigator.clipboard?.writeText(codeText).then(() => {
            copyCodeBtn.textContent = "已复制";
            setTimeout(() => { copyCodeBtn.textContent = "复制代码"; }, 1200);
          }).catch(() => {});
        });
        bar.append(copyCodeBtn);
        const pre = document.createElement("pre");
        pre.setAttribute("role", "region");
        pre.setAttribute("aria-label", `${lang} 代码块`);
        pre.tabIndex = 0;
        const code = document.createElement("code");
        code.textContent = codeText;
        pre.append(code);
        fig.append(bar, pre);
        container.append(fig);
        continue;
      }

      if (trimmed.startsWith("$$")) {
        let mathText = "";
        if (trimmed.length > 4 && trimmed.endsWith("$$")) {
          mathText = trimmed.slice(2, -2).trim();
          i++;
        } else {
          const mathLines = [trimmed.slice(2)];
          i++;
          while (i < lines.length && !lines[i].trim().endsWith("$$")) {
            mathLines.push(lines[i]);
            i++;
          }
          if (i < lines.length) {
            mathLines.push(lines[i].trim().slice(0, -2));
            i++;
          }
          mathText = mathLines.join("\n").trim();
        }
        const mathDiv = element("div", "", "turn-math-block");
        appendMathNodes(mathDiv, mathText);
        container.append(mathDiv);
        continue;
      }

      if (trimmed.includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        const headers = splitTableRow(trimmed);
        i += 2;
        const wrap = element("div", "", "turn-table-wrap");
        const table = element("table", "", "turn-table");
        const thead = document.createElement("thead");
        const headTr = document.createElement("tr");
        for (const h of headers) {
          const th = document.createElement("th");
          appendInline(th, h, sourceMap);
          headTr.append(th);
        }
        thead.append(headTr);
        const tbody = document.createElement("tbody");
        while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("```")) {
          const cells = splitTableRow(lines[i]);
          const tr = document.createElement("tr");
          for (let c = 0; c < headers.length; c++) {
            const td = document.createElement("td");
            appendInline(td, cells[c] ?? "", sourceMap);
            tr.append(td);
          }
          tbody.append(tr);
          i++;
        }
        table.append(thead, tbody);
        wrap.append(table);
        container.append(wrap);
        continue;
      }

      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length <= 2 ? "h3" : "h4";
        const h = element(level, "", "turn-h");
        appendInline(h, headingMatch[2], sourceMap);
        container.append(h);
        i++;
        continue;
      }

      if (trimmed.startsWith(">")) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        const bq = element("blockquote", "", "turn-quote");
        appendInline(bq, quoteLines.join("\n"), sourceMap);
        container.append(bq);
        continue;
      }

      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      const olMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
      if (ulMatch || olMatch) {
        const ordered = Boolean(olMatch);
        const list = element(ordered ? "ol" : "ul", "", "turn-bullets");
        while (i < lines.length) {
          const t = lines[i].trim();
          const m = ordered ? t.match(/^\d+[.)]\s+(.+)$/) : t.match(/^[-*•]\s+(.+)$/);
          if (!m) break;
          const li = document.createElement("li");
          appendFormattedLine(li, m[1], sourceMap);
          list.append(li);
          i++;
        }
        container.append(list);
        continue;
      }

      const p = document.createElement("p");
      appendFormattedLine(p, trimmed, sourceMap);
      container.append(p);
      i++;
    }
  }

  function splitMarkdownBlocks(text) {
    const lines = text.split(/\r?\n/);
    const blocks = [];
    let current = [];
    let inFence = false;
    let inMath = false;
    const flush = () => {
      const joined = current.join("\n").trim();
      if (joined) blocks.push(joined);
      current = [];
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (!inMath && trimmed.startsWith("```")) {
        inFence = !inFence;
        current.push(line);
        continue;
      }
      if (!inFence && trimmed.startsWith("$$")) {
        if (!(trimmed.length > 4 && trimmed.endsWith("$$"))) inMath = !inMath;
        current.push(line);
        continue;
      }
      if (!inFence && !inMath && trimmed === "") {
        flush();
        continue;
      }
      current.push(line);
    }
    flush();
    return blocks;
  }

  function renderStreamingBody(liveBody, text, sourceMap, streamCache) {
    const blocks = splitMarkdownBlocks(text);
    if (!blocks.length) return;
    if (!streamCache.committedWrap) {
      streamCache.committedWrap = document.createElement("div");
      streamCache.tailWrap = document.createElement("div");
      liveBody.replaceChildren(streamCache.committedWrap, streamCache.tailWrap);
      streamCache.committedTexts = [];
    }
    const stableEnd = Math.max(0, blocks.length - 1);
    if (stableEnd < streamCache.committedTexts.length) {
      streamCache.committedWrap.replaceChildren();
      streamCache.committedTexts = [];
    }
    for (let idx = streamCache.committedTexts.length; idx < stableEnd; idx++) {
      const blockEl = document.createElement("div");
      renderRichBody(blockEl, blocks[idx], sourceMap);
      streamCache.committedWrap.append(blockEl);
      streamCache.committedTexts.push(blocks[idx]);
    }
    const tailText = blocks[blocks.length - 1];
    if (tailText !== streamCache.lastTailText) {
      renderRichBody(streamCache.tailWrap, tailText, sourceMap);
      streamCache.lastTailText = tailText;
    }
  }

  function renderUserTurn(turnData, turnIndex) {
    const turn = element("div", "", "agent-turn user");
    const meta = turnData.attachmentName ? `· 提问 · 附件：${turnData.attachmentName}` : "· 提问";
    turn.append(createTurnHeader(true, meta));
    turn.append(element("p", turnData.question, "turn-user-text"));
    const actions = element("div", "", "turn-actions");
    const editBtn = element("button", "编辑重问", "turn-action-btn");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
      if (pending) return;
      const cur = currentSession();
      if (cur && Number.isInteger(turnIndex)) {
        cur.turns = cur.turns.slice(0, turnIndex);
        cur.updatedAt = Date.now();
        dbSaveSession(cur);
        renderSession(cur);
      }
      question.value = turnData.question;
      question.focus();
      status.textContent = "已回到该轮提问，修改后重新发送即可开启新分支。";
    });
    actions.append(editBtn);
    turn.append(actions);
    return turn;
  }

  function createThinkingDetails(initialText = "", openByDefault = false) {
    const details = document.createElement("details");
    details.className = "turn-thinking";
    details.open = openByDefault;
    details.hidden = !initialText;
    const summary = element("summary", initialText ? `已深度思考（${initialText.length} 字）` : "思考过程");
    const body = element("div", initialText, "turn-thinking-body");
    details.append(summary, body);
    return {details, summary, body};
  }

  function formatTurnMeta(turnData) {
    const parts = [];
    if (typeof turnData.retrieveMs === "number") parts.push(`检索 ${Math.round(turnData.retrieveMs)}ms`);
    if (typeof turnData.firstTokenMs === "number") parts.push(`首字 ${(turnData.firstTokenMs / 1000).toFixed(1)}s`);
    if (typeof turnData.elapsedSec === "number") parts.push(`总计 ${turnData.elapsedSec.toFixed(1)}s`);
    return parts.length ? "· " + parts.join(" · ") : "";
  }

  function appendAnswerActions(turn, turnData, turnIndex) {
    const actions = element("div", "", "turn-actions");
    const copyBtn = element("button", "复制", "turn-action-btn");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => {
      const text = turnData.rawText || turnData.answer || "";
      navigator.clipboard?.writeText(text).then(() => {
        copyBtn.textContent = "已复制";
        setTimeout(() => { copyBtn.textContent = "复制"; }, 1200);
      }).catch(() => {
        status.textContent = "当前环境不支持一键复制，请手动选择文本。";
      });
    });
    actions.append(copyBtn);

    if (Number.isInteger(turnIndex)) {
      const regenBtn = element("button", "重新生成", "turn-action-btn");
      regenBtn.type = "button";
      regenBtn.addEventListener("click", () => {
        if (pending) return;
        const cur = currentSession();
        if (!cur) return;
        const targetQuestion = cur.turns[turnIndex]?.question;
        if (!targetQuestion) return;
        cur.turns = cur.turns.slice(0, turnIndex);
        cur.updatedAt = Date.now();
        dbSaveSession(cur);
        renderSession(cur);
        submitQuestion(targetQuestion);
      });
      actions.append(regenBtn);
    }

    if (turnData.truncated) {
      const contBtn = element("button", "继续生成", "turn-action-btn is-continue");
      contBtn.type = "button";
      contBtn.addEventListener("click", () => {
        if (pending) return;
        submitQuestion("请接着上面未说完的内容继续补充完整，不要重复已输出的部分。");
      });
      actions.append(contBtn);
    }
    turn.append(actions);
  }

  function renderAnswerTurn(turnData, turnIndex) {
    const turn = element("article", "", "agent-turn");
    turn.append(createTurnHeader(false, formatTurnMeta(turnData)));
    if (turnData.reasoning) {
      const thinking = createThinkingDetails(turnData.reasoning, false);
      turn.append(thinking.details);
    }
    for (const section of turnData.sections || []) {
      const part = document.createElement("section");
      renderRichBody(part, section.text);
      const links = element("div", "", "agent-sources");
      for (const source of section.sources || []) {
        links.append(buildSourceLink(source, false));
      }
      if (links.childElementCount) part.append(links);
      turn.append(part);
    }
    appendAnswerActions(turn, turnData, turnIndex);
    return turn;
  }

  function renderSession(session) {
    log.replaceChildren(welcome);
    if (!session || !session.turns.length) {
      welcome.hidden = false;
      return;
    }
    welcome.hidden = true;
    session.turns.forEach((t, idx) => {
      log.append(renderUserTurn(t, idx));
      if (t.sections) log.append(renderAnswerTurn(t, idx));
    });
    log.scrollTop = log.scrollHeight;
  }

  function renderSessionsList() {
    if (!sessionsList) return;
    sessionsList.replaceChildren();
    if (!sessions.length) {
      sessionsList.append(element("li", "暂无本地历史会话。提问后会自动保存。", "agent-session-meta"));
      return;
    }
    for (const s of sessions) {
      const li = element("li", "", "agent-session-item" + (s.id === activeSessionId ? " is-active" : ""));
      const openBtn = element("button", s.title || "未命名对话", "agent-session-open");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        if (pending) return;
        activeSessionId = s.id;
        dbSaveMeta("activeSessionId", activeSessionId);
        renderSession(s);
        renderSessionsList();
        status.textContent = `已切换到会话：${s.title}`;
      });
      const meta = element("span", `${s.turns.length} 轮`, "agent-session-meta");
      const delBtn = element("button", "删除", "agent-session-del");
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        if (pending) return;
        sessions = sessions.filter(item => item.id !== s.id);
        if (activeSessionId === s.id) {
          activeSessionId = sessions[0]?.id || null;
          renderSession(currentSession());
        }
        dbDeleteSession(s.id);
        renderSessionsList();
      });
      li.append(openBtn, meta, delBtn);
      sessionsList.append(li);
    }
  }

  function downloadText(filename, content, mime) {
    const blob = new Blob([content], {type: mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  sessionsBtn?.addEventListener("click", () => {
    if (!sessionsDrawer) return;
    const willOpen = sessionsDrawer.hidden;
    sessionsDrawer.hidden = !willOpen;
    sessionsBtn.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) renderSessionsList();
  });

  exportMdBtn?.addEventListener("click", () => {
    const cur = currentSession();
    if (!cur || !cur.turns.length) {
      status.textContent = "当前会话还没有可导出的对话。";
      return;
    }
    const lines = [`# ${cur.title || "科研问答记录"}`, ""];
    cur.turns.forEach((t, idx) => {
      lines.push(`## 第 ${idx + 1} 轮提问`, "", t.question, "");
      if (t.reasoning) lines.push("<details><summary>思考过程</summary>", "", t.reasoning, "", "</details>", "");
      lines.push("### 回答", "", t.rawText || t.answer || "", "");
      const refs = [...new Map((t.sections || []).flatMap(s => s.sources || []).map(src => [src.id, src])).values()];
      if (refs.length) {
        lines.push("**关联来源**：" + refs.map(r => `${r.id}（${r.title} · ${r.location}）`).join("；"), "");
      }
    });
    downloadText(`research-chat-${cur.id}.md`, lines.join("\n"), "text/markdown;charset=utf-8");
    status.textContent = "已导出 Markdown 对话留痕。";
  });

  exportJsonBtn?.addEventListener("click", () => {
    const cur = currentSession();
    if (!cur || !cur.turns.length) {
      status.textContent = "当前会话还没有可导出的对话。";
      return;
    }
    downloadText(`research-chat-${cur.id}.json`, JSON.stringify(cur, null, 2), "application/json;charset=utf-8");
    status.textContent = "已导出 JSON 会话记录。";
  });

  function setAttachment(fileObj) {
    pendingAttachment = fileObj;
    if (attachmentChip && attachmentName) {
      if (fileObj) {
        attachmentName.textContent = `临时附件：${fileObj.name}（${fileObj.text.length} 字）`;
        attachmentChip.hidden = false;
      } else {
        attachmentChip.hidden = true;
        attachmentName.textContent = "";
      }
    }
  }

  async function handlePickedFile(file) {
    if (!file) return;
    const ext = file.name.split(".").pop()?.toLowerCase() || "";
    if (!["csv", "txt", "md", "json", "tsv"].includes(ext)) {
      status.textContent = "目前支持 CSV / TSV / TXT / MD / JSON 文本文件；PDF 请放到课题资料目录查阅。";
      return;
    }
    const raw = await file.text();
    const clipped = raw.slice(0, 12000).trim();
    if (!clipped) {
      status.textContent = "所选文件内容为空。";
      return;
    }
    setAttachment({name: file.name, text: clipped});
    status.textContent = raw.length > 12000
      ? `已附带「${file.name}」（已截取前 12000 字），发送问题即可结合分析。`
      : `已附带「${file.name}」，发送问题即可结合分析。`;
  }

  attachBtn?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    if (fileInput.files?.[0]) handlePickedFile(fileInput.files[0]);
    fileInput.value = "";
  });
  attachmentClear?.addEventListener("click", () => setAttachment(null));
  if (composerBox) {
    composerBox.addEventListener("dragover", e => { e.preventDefault(); composerBox.classList.add("is-dragover"); });
    composerBox.addEventListener("dragleave", () => composerBox.classList.remove("is-dragover"));
    composerBox.addEventListener("drop", e => {
      e.preventDefault();
      composerBox.classList.remove("is-dragover");
      if (e.dataTransfer?.files?.[0]) handlePickedFile(e.dataTransfer.files[0]);
    });
  }

  dbLoadAll().then(saved => {
    if (!saved) return;
    sessions = saved.sessions || [];
    activeSessionId = saved.activeId && sessions.some(s => s.id === saved.activeId)
      ? saved.activeId : (sessions[0]?.id || null);
    if (saved.draft && !question.value) question.value = saved.draft;
    const cur = currentSession();
    if (cur && cur.turns.length) renderSession(cur);
  });

  let draftTimer = null;
  question.addEventListener("input", () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => dbSaveMeta("draft", question.value), 250);
  });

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
    activeSessionId = null;
    dbSaveMeta("activeSessionId", null);
    log.replaceChildren(welcome);
    welcome.hidden = false;
    question.value = "";
    dbSaveMeta("draft", "");
    setAttachment(null);
    status.textContent = "";
    setBusy(false);
    if (sessionsDrawer && !sessionsDrawer.hidden) renderSessionsList();
    question.focus();
  });

  stopBtn?.addEventListener("click", () => {
    if (pending) pending.abort();
  });

  for (const example of panel.querySelectorAll(".agent-example")) {
    example.addEventListener("click", () => {
      const promptSpan = example.querySelector("span:last-child");
      question.value = (promptSpan ? promptSpan.textContent : example.textContent).trim();
      question.focus();
    });
  }

  question.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  async function readServerStream(response, onEvent) {
    const ctype = (response.headers.get("content-type") || "").toLowerCase();
    if (!response.body || !ctype.includes("text/event-stream")) {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "请求失败，请重试。");
      onEvent({type: "done", ...result, raw_text: result.sections.map(s => s.text).join("\n\n"), reasoning: "", truncated: false});
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let dataLines = [];
    const flushEvent = () => {
      if (!dataLines.length) return;
      const raw = dataLines.join("\n");
      dataLines = [];
      let evt;
      try { evt = JSON.parse(raw); } catch { return; }
      onEvent(evt);
    };
    while (true) {
      const {value, done} = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, {stream: true});
      const lines = buffer.split(/\r\n|\n|\r/);
      buffer = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        if (line === "") flushEvent();
        else if (line.startsWith("data:")) dataLines.push(line.slice(line.startsWith("data: ") ? 6 : 5));
      }
      if (done) { flushEvent(); break; }
    }
  }

  async function submitQuestion(rawPrompt, explicitAttachment = undefined) {
    await loadedProfiles;
    const cleanText = rawPrompt.trim();
    const apiKey = key.value.trim();
    const modelName = model.value.trim();
    if (!cleanText || pending || updatingSettings) return;
    const attachment = explicitAttachment !== undefined ? explicitAttachment : pendingAttachment;

    if (!apiKey && (!profiles[selectedProvider]?.saved || isDirect)) {
      settings.open = true;
      status.textContent = "请先填写 API Key。";
      key.focus();
      return;
    }

    const session = ensureSession(cleanText.slice(0, 28));
    const historySlice = recentHistory();
    const controller = new AbortController();
    pending = controller;
    setBusy(true);
    status.textContent = "正在连接模型并检索项目资料…";
    const t0 = performance.now();
    welcome.hidden = true;

    const turnIdx = session.turns.length;
    const turnDraft = {id: makeSessionId(), question: cleanText, attachmentName: attachment?.name || ""};
    const userTurnEl = renderUserTurn(turnDraft, turnIdx);
    const liveTurnEl = element("article", "", "agent-turn");
    const liveHead = createTurnHeader(false, "· 连接中…");
    const liveThinking = createThinkingDetails("", false);
    const liveBody = element("div", "", "turn-stream-body turn-cursor");
    liveTurnEl.append(liveHead, liveThinking.details, liveBody);
    log.append(userTurnEl, liveTurnEl);
    log.scrollTop = log.scrollHeight;

    question.value = "";
    dbSaveMeta("draft", "");
    setAttachment(null);

    let sourceMap = null;
    let rawReasoning = "";
    let rawContent = "";
    let retrieveMs = null;
    let firstTokenMs = null;
    let finalResult = null;
    let streamError = null;
    let renderTimer = 0;
    let rafId = 0;
    const streamCache = {};

    const flushRender = () => {
      renderTimer = 0;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 140;
        renderStreamingBody(liveBody, rawContent, sourceMap, streamCache);
        if (nearBottom) log.scrollTop = log.scrollHeight;
      });
    };

    const scheduleRender = () => {
      if (!renderTimer) renderTimer = setTimeout(flushRender, 85);
    };

    const handleEvent = evt => {
      if (controller !== pending) return;
      if (evt.type === "meta") {
        sourceMap = evt.sources || null;
        if (typeof evt.retrieve_ms === "number") retrieveMs = evt.retrieve_ms;
        const metaEl = liveHead.querySelector(".turn-meta");
        if (metaEl && !isDirect) {
          const msPart = retrieveMs !== null ? `检索 ${Math.round(retrieveMs)}ms · ` : "";
          const kbPart = evt.context_chars ? `上下文 ${(evt.context_chars / 1000).toFixed(1)}k 字 · ` : "";
          metaEl.textContent = `· ${msPart}${kbPart}已检索 ${evt.source_count || 0} 条来源`;
        }
      } else if (evt.type === "reasoning") {
        if (firstTokenMs === null && evt.delta) firstTokenMs = performance.now() - t0;
        rawReasoning += evt.delta || "";
        liveThinking.details.hidden = false;
        liveThinking.summary.textContent = `深度思考中（${rawReasoning.length} 字）…`;
        liveThinking.body.textContent = rawReasoning;
        status.textContent = "模型正在推理…";
      } else if (evt.type === "content") {
        if (firstTokenMs === null && evt.delta) firstTokenMs = performance.now() - t0;
        rawContent += evt.delta || "";
        if (rawReasoning) liveThinking.summary.textContent = `已深度思考（${rawReasoning.length} 字）`;
        status.textContent = "正在实时生成回答…";
        scheduleRender();
      } else if (evt.type === "done") {
        finalResult = evt;
      } else if (evt.type === "error") {
        streamError = new Error(evt.error || "流式响应失败。");
      }
    };

    try {
      const payload = {
        provider: selectedProvider,
        key: apiKey,
        model: modelName,
        base_url: baseUrl ? baseUrl.value.trim() : "",
        question: cleanText,
        history: historySlice,
        plan_view: document.getElementById("workspace-overview")?.hidden === false,
        ...(attachment ? {attachment} : {}),
      };
      if (isDirect) {
        const config = JSON.parse(directConfig.textContent);
        const attach = byId("attach-project").checked;
        await requestStandaloneStream(config, payload, attach, controller.signal, handleEvent);
      } else {
        const response = await fetch("/api/agent/stream", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        await readServerStream(response, handleEvent);
      }
      if (streamError) throw streamError;
      if (!finalResult) throw new Error("连接提前结束，未收到完整回复。");
      if (controller !== pending) return;

      clearTimeout(renderTimer);
      cancelAnimationFrame(rafId);
      const elapsedSec = (performance.now() - t0) / 1000;
      const answerText = (finalResult.sections || []).map(s => s.text).join("\n\n");
      const savedTurn = {
        id: turnDraft.id,
        question: cleanText,
        answer: answerText,
        rawText: finalResult.raw_text || answerText,
        reasoning: finalResult.reasoning || rawReasoning,
        sections: finalResult.sections || [],
        notice: finalResult.notice || "",
        truncated: Boolean(finalResult.truncated),
        retrieveMs: typeof finalResult.retrieve_ms === "number" ? finalResult.retrieve_ms : retrieveMs,
        firstTokenMs: typeof finalResult.first_token_ms === "number" ? finalResult.first_token_ms : firstTokenMs,
        elapsedSec,
        attachmentName: attachment?.name || "",
      };
      session.turns.push(savedTurn);
      if (session.turns.length === 1) session.title = cleanText.slice(0, 28);
      session.updatedAt = Date.now();
      await dbSaveSession(session);
      if (sessionsDrawer && !sessionsDrawer.hidden) renderSessionsList();

      liveTurnEl.replaceWith(renderAnswerTurn(savedTurn, turnIdx));
      status.textContent = finalResult.notice || "";
    } catch (error) {
      if (controller !== pending) return;
      clearTimeout(renderTimer);
      cancelAnimationFrame(rafId);
      if (error.name === "AbortError" && (rawContent.trim() || rawReasoning.trim())) {
        const elapsedSec = (performance.now() - t0) / 1000;
        const partialSections = [{text: rawContent.trim() || "（仅输出了思考过程，正文已停止）", sources: []}];
        const savedTurn = {
          id: turnDraft.id,
          question: cleanText,
          answer: partialSections[0].text,
          rawText: rawContent.trim(),
          reasoning: rawReasoning.trim(),
          sections: partialSections,
          notice: "已停止生成。",
          truncated: true,
          elapsedSec,
          attachmentName: attachment?.name || "",
        };
        session.turns.push(savedTurn);
        if (session.turns.length === 1) session.title = cleanText.slice(0, 28);
        session.updatedAt = Date.now();
        await dbSaveSession(session);
        liveTurnEl.replaceWith(renderAnswerTurn(savedTurn, turnIdx));
        status.textContent = "已停止生成，保留已输出内容。";
      } else {
        userTurnEl.remove();
        liveTurnEl.remove();
        welcome.hidden = Boolean(session.turns.length);
        if (!question.value) question.value = cleanText;
        if (attachment) setAttachment(attachment);
        if (!session.turns.length) {
          sessions = sessions.filter(s => s.id !== session.id);
          activeSessionId = sessions[0]?.id || null;
        }
        status.textContent = error.name === "AbortError"
          ? "已取消本次提问。"
          : (error instanceof TypeError || error instanceof SyntaxError
            ? "无法连接工作台服务，请确认本地服务仍在运行。" : error.message);
      }
    } finally {
      if (pending === controller) {
        pending = null;
        setBusy(false);
      }
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    submitQuestion(question.value);
  });
})();
