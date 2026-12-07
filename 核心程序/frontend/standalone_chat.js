function normalizeStandaloneEndpoint(rawUrl, fallbackUrl) {
  const candidate = (rawUrl && rawUrl.trim() ? rawUrl : fallbackUrl).trim();
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("接口地址（Base URL）格式无效。");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("接口地址必须以 https:// 或 http:// 开头。");
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  if (path.endsWith("/chat/completions")) {
    const base = path.slice(0, -"/chat/completions".length);
    return {chatUrl: `${parsed.origin}${path}`, modelsUrl: `${parsed.origin}${base}/models`};
  }
  if (!path) {
    return {chatUrl: `${parsed.origin}/v1/chat/completions`, modelsUrl: `${parsed.origin}/v1/models`};
  }
  return {chatUrl: `${parsed.origin}${path}/chat/completions`, modelsUrl: `${parsed.origin}${path}/models`};
}

function normalizeStandaloneKey(rawKey) {
  const cleaned = (rawKey || "").trim();
  return cleaned.toLowerCase().startsWith("bearer ") ? cleaned.slice(7).trim() : cleaned;
}

async function fetchStandaloneModels(config, data) {
  const service = config.providers[data.provider];
  const {modelsUrl} = normalizeStandaloneEndpoint(data.base_url, service.base_url);
  const apiKey = normalizeStandaloneKey(data.key);
  if (!apiKey) throw new Error("拉取模型列表前请先填写 API Key。");
  const response = await fetch(modelsUrl, {
    method: "GET",
    headers: {Authorization: `Bearer ${apiKey}`, Accept: "application/json"},
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || "";
    throw new Error(detail ? `拉取模型列表失败（HTTP ${response.status}）：${detail}` : `拉取模型列表失败（HTTP ${response.status}）`);
  }
  const list = Array.isArray(payload?.data) ? payload.data.map(m => m?.id).filter(Boolean) : [];
  if (!list.length) throw new Error("接口未返回任何可用模型。");
  return [...new Set(list)];
}

async function requestStandaloneAnswer(config, data, attachProject, signal) {
  const service = config.providers[data.provider];
  const {chatUrl: endpointUrl} = normalizeStandaloneEndpoint(data.base_url, service.base_url);
  const apiKey = normalizeStandaloneKey(data.key);
  let instructions = `${config.prompt}\n本次工作台配置的服务商为 ${service.label}，模型为 ${data.model}。`;
  let question = data.question;
  if (attachProject) {
    instructions += config.projectPrompt;
    question += "\n\n本轮项目资料（方案和文献卡，未附正文摘录）\n" + JSON.stringify(config.evidence);
  }
  const isOfficialOpenAI = data.provider === "openai" && endpointUrl.startsWith("https://api.openai.com/");
  const role = isOfficialOpenAI ? service.role : "system";
  const messages = [{role, content: instructions}];
  for (const turn of data.history) {
    messages.push({role: "user", content: turn.question}, {role: "assistant", content: turn.answer});
  }
  messages.push({role: "user", content: question});

  const tokenKey = isOfficialOpenAI ? (service.max_tokens_key || "max_tokens") : "max_tokens";
  const extra = isOfficialOpenAI ? service.options : {};
  const payload = {model: data.model, [tokenKey]: 3600, ...extra, messages};

  let response;
  try {
    response = await fetch(endpointUrl, {
      method: "POST",
      headers: {"Content-Type": "application/json", Authorization: `Bearer ${apiKey}`},
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    if (error.name === "TimeoutError") throw new Error("模型请求超时，问题已保留，可重试。");
    throw new Error("无法直连模型。若浏览器或服务商限制本地文件跨域请求，请运行本地服务版（http://127.0.0.1:8766）。");
  }
  if (!response.ok) {
    const errJson = await response.json().catch(() => null);
    const detail = errJson?.error?.message || errJson?.message || "";
    const errors = {
      400: "请求未被模型接受，请核对模型名称或接口地址。",
      401: "API Key 未通过验证，请检查密钥。",
      402: "API 余额不足，请检查服务商账户。",
      403: "模型服务拒绝访问，请核对账户权限。",
      404: "找不到该模型或接口路径，请核对模型名称与 Base URL。",
      429: "请求受限，请检查 API 额度或稍后重试。",
    };
    const base = errors[response.status] || `模型服务返回 HTTP ${response.status}，请稍后重试。`;
    throw new Error(detail ? `${base}（${String(detail).slice(0, 160)}）` : base);
  }

  const reply = await response.json().catch(() => null);
  const choice = reply?.choices?.[0];
  const content = choice?.message?.refusal || choice?.message?.content || choice?.message?.reasoning_content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("模型没有返回可显示的正文，请重试或更换模型。");
  }
  const sources = new Map();
  if (attachProject) {
    sources.set("PLAN", {id: "PLAN", title: "当前项目研究方案", location: "研究概览面板", anchor: "overview"});
    for (const card of config.evidence.cards) {
      sources.set(card.ref, {id: card.ref, title: card.short, location: card.location});
    }
  }
  let unresolvedCitation = false;
  const sections = content.trim().split(/\r?\n\s*\r?\n/).map(paragraph => {
    const citations = new Set();
    const text = paragraph.replace(/\[{1,2}(PLAN|REF\d{2,3}(?::p\d+)?)\]{1,2}/gi, (marker, ref) => {
      const source = sources.get(ref.toUpperCase());
      if (!source) {
        unresolvedCitation = true;
        return marker;
      }
      citations.add(source);
      return "";
    }).trim();
    return {text: text || paragraph, sources: [...citations]};
  });
  const notices = [];
  if (choice.finish_reason === "length") notices.push("模型回复达到长度限制。");
  if (unresolvedCitation) notices.push("部分引文无法在本轮资料中核对。");
  return {sections, notice: notices.join(" ")};
}
