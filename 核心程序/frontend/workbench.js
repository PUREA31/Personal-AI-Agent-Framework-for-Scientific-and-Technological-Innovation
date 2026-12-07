(() => {
  const query = document.getElementById("paper-query");
  const topic = document.getElementById("paper-topic");
  const rows = [...document.querySelectorAll("[data-paper-row]")];
  const details = [...document.querySelectorAll("[data-paper-detail]")];
  const prev = document.getElementById("paper-prev");
  const next = document.getElementById("paper-next");
  const position = document.getElementById("paper-position");
  const callout = document.getElementById("paper-excerpt-callout");
  const calloutLoc = document.getElementById("paper-excerpt-loc");
  const calloutText = document.getElementById("paper-excerpt-text");
  const calloutPdf = document.getElementById("paper-excerpt-pdf");

  function updateLibrary(requestedId = "") {
    if (!rows.length) return;
    const text = (query?.value || "").trim().toLowerCase();
    const selectedTopic = topic?.value || "";
    const visible = [];
    for (const row of rows) {
      const tags = (row.dataset.tags || "").split(/\s+/);
      const match = (!selectedTopic || tags.includes(selectedTopic))
        && (!text || row.textContent.toLowerCase().includes(text));
      row.hidden = !match;
      if (match) visible.push(row);
    }
    const countEl = document.getElementById("paper-count");
    if (countEl) countEl.textContent = `${visible.length} 条`;
    const emptyEl = document.getElementById("paper-empty");
    if (emptyEl) emptyEl.hidden = visible.length > 0;

    let activeLink = visible.find(r => r.querySelector("a")?.getAttribute("href") === `#${requestedId}`)?.querySelector("a")
      || visible.find(r => r.querySelector("a[aria-current='true']"))?.querySelector("a")
      || visible[0]?.querySelector("a");

    const activeHref = activeLink?.getAttribute("href") || "";
    for (const r of rows) {
      const a = r.querySelector("a");
      if (a) a.setAttribute("aria-current", String(a === activeLink));
    }
    for (const d of details) {
      d.hidden = `#${d.id}` !== activeHref;
    }
    const idx = visible.findIndex(r => r.querySelector("a") === activeLink);
    if (position) position.textContent = visible.length ? `${idx + 1} / ${visible.length}` : "0 / 0";
    if (prev) prev.disabled = idx <= 0;
    if (next) next.disabled = idx < 0 || idx >= visible.length - 1;
  }

  prev?.addEventListener("click", () => {
    const visible = rows.filter(r => !r.hidden);
    const idx = visible.findIndex(r => r.querySelector("a[aria-current='true']"));
    const target = visible[idx - 1]?.querySelector("a");
    if (target) {
      location.hash = target.getAttribute("href").slice(1);
    }
  });
  next?.addEventListener("click", () => {
    const visible = rows.filter(r => !r.hidden);
    const idx = visible.findIndex(r => r.querySelector("a[aria-current='true']"));
    const target = visible[idx + 1]?.querySelector("a");
    if (target) {
      location.hash = target.getAttribute("href").slice(1);
    }
  });
  query?.addEventListener("input", () => updateLibrary());
  topic?.addEventListener("change", () => updateLibrary());
  document.getElementById("paper-excerpt-close")?.addEventListener("click", () => {
    if (callout) callout.hidden = true;
  });

  window.addEventListener("agent-open-source", event => {
    const detail = event.detail || {};
    if (!detail.id) return;
    if (query) query.value = "";
    if (topic) topic.value = "";
    updateLibrary(`paper-${detail.id}`);
    if (callout && (detail.excerpt || detail.location)) {
      calloutLoc.textContent = detail.page ? `${detail.id} · 第 ${detail.page} 页` : `${detail.id} · ${detail.location}`;
      calloutText.textContent = detail.excerpt || detail.title || "";
      callout.hidden = false;
      if (calloutPdf) calloutPdf.hidden = true;
    }
  });

  const workspaces = [...document.querySelectorAll(".workbench-body > main[id^='workspace-']")];
  const navLinks = [...document.querySelectorAll(".workbench-nav a[data-workspace]")];
  const home = document.querySelector(".page")?.dataset.home || "overview";

  function showWorkspace(key) {
    const hash = key.replace(/^#/, "");
    let area = hash;
    let paperTarget = "";
    if (hash.startsWith("paper-")) {
      area = "literature";
      paperTarget = hash;
    }
    if (!workspaces.some(w => w.id === `workspace-${area}`)) {
      area = home;
    }
    for (const w of workspaces) {
      w.hidden = w.id !== `workspace-${area}`;
    }
    for (const link of navLinks) {
      link.setAttribute("aria-current", link.dataset.workspace === area ? "page" : "false");
    }
    if (area === "literature") {
      updateLibrary(paperTarget);
    }
  }

  window.addEventListener("hashchange", () => showWorkspace(location.hash || home));
  showWorkspace(location.hash || home);

  const reader = document.getElementById("pdf-reader");
  const preview = document.getElementById("pdf-preview");
  const pdfTitle = document.getElementById("pdf-title");
  const pdfOpen = document.getElementById("pdf-open");
  const pdfDownload = document.getElementById("pdf-download");
  for (const btn of document.querySelectorAll(".pdf-button")) {
    btn.addEventListener("click", () => {
      const filename = btn.dataset.filename;
      if (!filename || !reader) return;
      const url = `/pdfs/${encodeURIComponent(filename)}`;
      if (pdfTitle) pdfTitle.textContent = filename;
      if (pdfOpen) pdfOpen.href = url;
      if (pdfDownload) { pdfDownload.href = url; pdfDownload.download = filename; }
      if (preview) preview.src = url;
      reader.showModal();
    });
  }
})();
