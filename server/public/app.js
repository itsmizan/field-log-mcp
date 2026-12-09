"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (value) =>
  String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const safeUrl = (value) => {
  try {
    const u = new URL(value, location.origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
};

const STATUS_LABEL = {
  queued: "queued",
  active: "in progress",
  attested: "attested",
  verified: "verified",
};

let data = null;
let token = sessionStorage.getItem("proofToken") || "";
let filters = { q: "", phase: "all", status: "all" };
let lastFocus = null;

/* ---------- boot ---------- */

async function init() {
  readFiltersFromUrl();
  setupChrome();
  try {
    const res = await fetch("/api/state", { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (error) {
    $("#ledger").innerHTML = `<p class="empty">Could not load the log. ${esc(error.message)}</p>`;
    return;
  }
  buildChips();
  wireChips();
  render();
  syncAuthButton();

  $("#q").addEventListener("input", (event) => {
    filters.q = event.target.value.trim().toLowerCase();
    render();
    syncUrl();
  });

  $$("[data-close]").forEach((el) => el.addEventListener("click", closeDrawer));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("#authModal").hidden) return closeAuth();
    if (!$("#connectModal").hidden) return closeConnect();
    closeDrawer();
  });

  if (location.hash) {
    const id = location.hash.slice(1);
    const item = data.items.find((i) => i.id === id);
    if (item) openDrawer(item);
  }
}

/* ---------- filtering ---------- */

function readFiltersFromUrl() {
  const params = new URLSearchParams(location.search);
  filters.q = (params.get("q") || "").toLowerCase();
  filters.phase = params.get("phase") || "all";
  filters.status = params.get("status") || "all";
  $("#q").value = params.get("q") || "";
}

function syncUrl() {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.phase !== "all") params.set("phase", filters.phase);
  if (filters.status !== "all") params.set("status", filters.status);
  const query = params.toString();
  history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
}

function matches(item) {
  if (filters.phase !== "all" && String(item.phase) !== filters.phase) return false;
  if (item.skipped && filters.status !== "all") return false;
  if (filters.status !== "all" && item.status !== filters.status) return false;
  if (!filters.q) return true;
  const haystack = `${item.name} ${item.tagline} ${item.what} ${item.why} ${item.time}`.toLowerCase();
  return haystack.includes(filters.q);
}

/* ---------- chips ---------- */

function buildChips() {
  const phaseWrap = $("#phaseChips");
  const phaseButtons = [{ id: "all", label: "All" }].concat(
    data.phases.map((p) => ({ id: String(p.id), label: p.code }))
  );
  phaseWrap.innerHTML = phaseButtons
    .map(
      (p) =>
        `<button class="chip${filters.phase === p.id ? " on" : ""}" type="button" data-phase="${esc(
          p.id
        )}" title="Phase ${esc(p.label)}">${esc(p.label)}</button>`
    )
    .join("");

  const statusWrap = $("#statusChips");
  const statuses = [
    { id: "all", label: "Any" },
    { id: "verified", label: "Verified" },
    { id: "attested", label: "Attested" },
    { id: "active", label: "Active" },
    { id: "queued", label: "Queued" },
  ];
  statusWrap.innerHTML = statuses
    .map(
      (s) =>
        `<button class="chip${filters.status === s.id ? " on" : ""}" type="button" data-status="${esc(
          s.id
        )}">${esc(s.label)}</button>`
    )
    .join("");
}

function wireChips() {
  $("#phaseChips").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-phase]");
    if (!btn) return;
    filters.phase = btn.dataset.phase;
    buildChips();
    render();
    syncUrl();
  });
  $("#statusChips").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-status]");
    if (!btn) return;
    filters.status = btn.dataset.status;
    buildChips();
    render();
    syncUrl();
  });
}

/* ---------- render ---------- */

function render() {
  renderStats();
  renderSpine();
  renderLedger();
}

function renderStats() {
  const { stats, meta } = data;
  $("#counter").textContent = `${stats.done}/${meta.total}`;
  $("#stat-done").textContent = stats.done;
  $("#stat-verified").textContent = stats.verified;
  $("#stat-active").textContent = stats.active;
  const updated = new Date(meta.updatedAt);
  const stamp = updated.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  $("#updated").textContent = stamp;
  $("#footUpdated").textContent = `last write ${updated.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function renderSpine() {
  const spine = $("#spine");
  const heights = ["tick-h1", "tick-h2", "tick-h3", "tick-h4", "tick-h5"];
  spine.innerHTML = data.items
    .map((item) => {
      const h = heights[(item.step * 7) % heights.length];
      return `<span class="tick ${item.skipped ? "skipped" : esc(item.status)} ${h}" title="${esc(
        String(item.step).padStart(2, "0")
      )} ${esc(item.name)} · ${item.skipped ? "skip" : esc(STATUS_LABEL[item.status])}"></span>`;
    })
    .join("");
}

function renderLedger() {
  const visible = data.items.filter(matches);
  const ledger = $("#ledger");

  const visibleMain = visible.filter((i) => !i.skipped).length;
  const visibleSkip = visible.length - visibleMain;
  $("#resultCount").textContent = `${visibleMain} ${visibleMain === 1 ? "trial" : "trials"}${
    visibleSkip ? ` · ${visibleSkip} skipped` : ""
  }`;
  const phase = data.phases.find((p) => String(p.id) === filters.phase);
  $("#filterNote").textContent = phase ? `phase ${phase.code} · ${phase.name}` : "all phases";

  if (!visible.length) {
    ledger.innerHTML = `<p class="empty">Nothing matches. Clear a filter.</p>`;
    return;
  }

  let html = "";
  for (const phase of data.phases) {
    const all = data.items.filter((i) => i.phase === phase.id);
    const items = all.filter(matches);
    if (!items.length) continue;
    const done = all.filter((i) => i.status === "verified" || i.status === "attested").length;
    html += `
      <div class="phase">
        <span class="phase-code">${esc(phase.code)}</span>
        <span class="phase-name">${esc(phase.name)}</span>
        <span class="phase-progress">${phase.name === "Skip" ? `${all.length} skipped · excluded` : `${done}/${all.length} · ${esc(phase.weeks)}`}</span>
        <span class="phase-thesis">${esc(phase.thesis)}</span>
      </div>`;
    html += items.map(rowHtml).join("");
  }
  ledger.innerHTML = html;
  $$(".row", ledger).forEach((row) => {
    row.addEventListener("click", () => {
      const item = data.items.find((i) => i.id === row.dataset.id);
      if (item) openDrawer(item);
    });
  });
}

function rowHtml(item) {
  const proofCount = item.proofs.length;
  const proofLabel = item.skipped
    ? "no proof needed"
    : proofCount
      ? `${proofCount} proof${proofCount > 1 ? "s" : ""}`
      : "no proof";
  const stepLabel = item.skipped
    ? `✕${String(data.items.filter((i) => i.phase === item.phase).indexOf(item) + 1).padStart(2, "0")}`
    : String(item.step).padStart(2, "0");
  return `
    <button class="row${item.skipped ? " is-skipped" : ""}" type="button" data-id="${esc(item.id)}">
      <span class="step">${stepLabel}</span>
      <span class="row-main">
        <span class="row-name">${esc(item.name)}</span>
        <span class="row-tag">${esc(item.tagline)}</span>
      </span>
      <span class="row-proofs">${esc(proofLabel)}</span>
      ${
        item.skipped
          ? `<span class="stamp skip">skip</span>`
          : `<span class="stamp ${esc(item.status)}">${esc(STATUS_LABEL[item.status])}</span>`
      }
    </button>`;
}

/* ---------- drawer ---------- */

function openDrawer(item) {
  lastFocus = document.activeElement;
  const phase = data.phases.find((p) => p.id === item.phase);
  const body = $("#drawerBody");

  const links = item.links
    .map((l) => {
      const url = safeUrl(l.url);
      return url ? `<li><a href="${esc(url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a></li>` : "";
    })
    .join("");

  const proofs = item.skipped
    ? `<p class="proof-empty">Skipped — no proof required, and this item is not queued.</p>`
    : item.proofs.length
      ? item.proofs.map(proofHtml).join("")
      : `<p class="proof-empty">No proof yet. This trial does not count until one is attached.</p>`;

  body.innerHTML = `
    <header class="drawer-head">
      <p class="kicker">${item.skipped ? "Skip bench" : `Trial ${String(item.step).padStart(2, "0")}`} · Phase ${esc(
        phase ? phase.code : "?"
      )} · ${esc(phase ? phase.name : "")}</p>
      <h2 id="drawerTitle">${esc(item.name)}</h2>
      <p class="drawer-tag">${esc(item.tagline)}</p>
      <div class="drawer-meta">
        ${
          item.skipped
            ? `<span class="stamp skip">skip</span>`
            : `<span class="stamp ${esc(item.status)}">${esc(STATUS_LABEL[item.status])}</span>`
        }
        <span>${esc(item.time)}</span>
        <span>score ${esc(item.score)}</span>
        <span>tier ${esc(item.tier)}</span>
        ${item.rank ? `<span>rank ${esc(item.rank)} by score</span>` : ""}
        ${item.skipped ? "" : `<span>best: ${esc(item.bestProof)}</span>`}
      </div>
    </header>
    <div class="drawer-body">
      <section>
        <h3>What it is</h3>
        <p>${esc(item.what)}</p>
      </section>
      <section>
        <h3>${item.skipped ? "Why it is skipped" : "Why here"}</h3>
        <p>${esc(item.why)}</p>
      </section>
      ${item.warning ? `<section><p class="warn"><strong>Careful.</strong> ${esc(item.warning)}</p></section>` : ""}
      <section>
        <h3>Links</h3>
        <ul class="links">${links || "<li class='fine'>No links.</li>"}</ul>
      </section>
      <section>
        <h3>Proof · ${item.proofs.length}</h3>
        <div class="proof-list">${proofs}</div>
        ${
          item.skipped
            ? `<p class="fine spaced">Skipped items do not take proof.</p>`
            : token
              ? ownerFormHtml(item)
              : `<p class="fine spaced">Unlock owner mode to attach proof.</p>`
        }
      </section>
    </div>`;

  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
  document.body.classList.add("is-locked");
  history.replaceState(null, "", `${location.pathname}${location.search}#${item.id}`);
  const closeBtn = $(".drawer-close");
  if (closeBtn) closeBtn.focus();

  if (token && !item.skipped) wireOwnerForm(item);
  $$(".proof-del", body).forEach((btn) =>
    btn.addEventListener("click", () => deleteProof(item, btn.dataset.proof))
  );
}

function proofHtml(proof) {
  const url = proof.url ? safeUrl(proof.url) : null;
  const isImage = proof.url && (proof.url.startsWith("/proofs/") || /\.(png|jpe?g|webp)(\?|$)/i.test(proof.url));
  const date = new Date(proof.at).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  return `
    <article class="proof">
      <div class="proof-top">
        <span class="proof-type">${esc(proof.type)}</span>
        ${proof.machine ? `<span class="stamp verified">machine</span>` : `<span class="stamp attested">attested</span>`}
        <span class="proof-date">${esc(date)}</span>
      </div>
      ${proof.note ? `<p class="proof-note">${esc(proof.note)}</p>` : ""}
      ${isImage && url ? `<img src="${esc(url)}" alt="Proof for this trial" loading="lazy">` : ""}
      ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>` : ""}
      ${proof.detail ? `<p class="fine">${esc(proof.detail)}</p>` : ""}
      ${token ? `<button class="proof-del" type="button" data-proof="${esc(proof.id)}">remove</button>` : ""}
    </article>`;
}

function closeDrawer() {
  const drawer = $("#drawer");
  if (!drawer.classList.contains("open")) return;
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  if ($("#connectModal").hidden) document.body.classList.remove("is-locked");
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}

/* ---------- owner form ---------- */

function ownerFormHtml(item) {
  const types = data.proofTypes
    .filter((t) => !(item.id === "mas" && t.id === "repo"))
    .map(
      (t) =>
        `<option value="${esc(t.id)}"${t.id === item.bestProof ? " selected" : ""}>${esc(
          t.label
        )}${t.machine ? " (verified)" : ""}</option>`
    )
    .join("");
  return `
    <form class="owner-form" id="proofForm">
      <h4>Attach proof</h4>
      <label>Type
        <select id="proofType">${types}</select>
      </label>
      <label id="urlWrap">URL
        <input id="proofUrl" type="url" placeholder="https://github.com/itsmizan/…" autocomplete="off">
      </label>
      <label id="fileWrap" hidden>Image (max 3 MB)
        <input id="proofFile" type="file" accept="image/png,image/jpeg,image/webp">
      </label>
      <label>Note
        <textarea id="proofNote" maxlength="600" placeholder="What this proves, in one line."></textarea>
      </label>
      <div class="row-actions">
        <button class="primary" type="submit" id="proofSubmit">Submit proof</button>
        ${
          item.status === "queued"
            ? `<button class="ghost" type="button" id="startBtn">Mark in progress</button>`
            : `<button class="ghost" type="button" id="resetBtn">Reset trial</button>`
        }
      </div>
      <p class="fine" id="proofHint"></p>
    </form>`;
}

function wireOwnerForm(item) {
  const form = $("#proofForm");
  const type = $("#proofType");
  const urlWrap = $("#urlWrap");
  const urlInput = $("#proofUrl");
  const fileWrap = $("#fileWrap");
  const hint = $("#proofHint");

  const update = () => {
    const t = type.value;
    fileWrap.hidden = t !== "screenshot";
    urlWrap.hidden = t === "opencode" ? false : t === "screenshot" ? false : false;
    const hints = {
      repo: "Must be github.com/itsmizan/<repo>. The server verifies existence.",
      screenshot: "Upload a file or paste an image URL. Attested, not machine-checked.",
      opencode: "Paste a session link, or put the session id and confirmation in the note. URL is optional.",
      link: "Any public URL a stranger can open.",
    };
    hint.textContent = hints[t] || "";
    const placeholders = {
      repo: "https://github.com/itsmizan/my-repo",
      screenshot: "https://…/screenshot.png",
      opencode: "https://opencode.ai/s/… (optional)",
      link: "https://…",
    };
    urlInput.placeholder = placeholders[t] || "https://…";
  };
  type.addEventListener("change", update);
  update();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = $("#proofSubmit");
    submit.disabled = true;
    try {
      const payload = {
        id: item.id,
        type: type.value,
        url: urlInput.value.trim(),
        note: $("#proofNote").value.trim(),
      };
      const file = $("#proofFile").files[0];
      if (type.value === "screenshot" && file) {
        if (file.size > 3 * 1024 * 1024) throw new Error("Image is larger than 3 MB.");
        payload.image = await readAsDataUrl(file);
        payload.url = "";
      }
      const res = await fetch("/api/proof", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      replaceItem(out.item);
      toast(out.proof.machine ? "Proof accepted and machine-verified." : "Proof attached.");
      openDrawer(out.item);
    } catch (error) {
      toast(error.message);
    } finally {
      submit.disabled = false;
    }
  });

  const startBtn = $("#startBtn");
  if (startBtn) {
    startBtn.addEventListener("click", () => setStatus(item, "active"));
  }
  const resetBtn = $("#resetBtn");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      if (!confirm(`Reset "${item.name}"? All proof will be deleted.`)) return;
      setStatus(item, "reset");
    });
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });
}

async function setStatus(item, status) {
  try {
    const res = await fetch("/api/item", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: item.id, status }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    replaceItem(out.item);
    toast(status === "active" ? "Marked in progress." : "Trial reset.");
    render();
    openDrawer(out.item);
  } catch (error) {
    toast(error.message);
  }
}

async function deleteProof(item, proofId) {
  if (!confirm("Remove this proof?")) return;
  try {
    const res = await fetch("/api/proof", {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: item.id, proofId }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    replaceItem(out.item);
    toast("Proof removed.");
    render();
    openDrawer(out.item);
  } catch (error) {
    toast(error.message);
  }
}

function replaceItem(item) {
  const index = data.items.findIndex((i) => i.id === item.id);
  if (index !== -1) data.items[index] = item;
  data.meta.updatedAt = new Date().toISOString();
  data.stats = {
    done: data.items.filter((i) => i.status === "verified" || i.status === "attested").length,
    verified: data.items.filter((i) => i.status === "verified").length,
    attested: data.items.filter((i) => i.status === "attested").length,
    active: data.items.filter((i) => i.status === "active").length,
  };
  data.stats.queued = data.items.length - data.stats.done - data.stats.active;
  render();
}

/* ---------- agent wire ---------- */

const MCP_ENDPOINT = `${location.origin}/mcp`;
let connectLastFocus = null;
let authLastFocus = null;
let mcpTokenValue = "";
let tokenRevealed = false;

function setupChrome() {
  for (const code of $$("code")) {
    if (code.textContent.includes("https://milog.hamizan.my.id/mcp")) {
      code.textContent = code.textContent.split("https://milog.hamizan.my.id/mcp").join(MCP_ENDPOINT);
    }
  }
  $$(".connect-panel .cmd[data-write] code").forEach((code) => {
    code.dataset.template = code.textContent;
  });

  for (const id of ["connectBtn", "connectNav", "connectInline"]) {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", openConnect);
  }
  $("#connectModal").addEventListener("click", (event) => {
    if (event.target.id === "connectModal") closeConnect();
  });
  $$("[data-connect-close]").forEach((el) => el.addEventListener("click", closeConnect));

  document.addEventListener("click", onCopyClick);
  document.addEventListener("keydown", onTabTrap);
  $$(".connect-tab").forEach((tab) => {
    tab.addEventListener("click", () => selectConnectTab(tab));
    tab.addEventListener("keydown", onTabKey);
  });

  $("#connectUnlock").addEventListener("click", openAuth);
  $("#tokenReveal").addEventListener("click", toggleToken);
  $("#tokenCopy").addEventListener("click", () => {
    if (mcpTokenValue) copyText(mcpTokenValue, $("#tokenCopy"));
  });
  $("#tokenRotate").addEventListener("click", rotateToken);

  $("#authBtn").addEventListener("click", onAuthButton);
  $("#authForm").addEventListener("submit", onAuthSubmit);
  $$("[data-auth-close]").forEach((el) => el.addEventListener("click", closeAuth));
  $("#authModal").addEventListener("click", (event) => {
    if (event.target.id === "authModal") closeAuth();
  });
}

function onCopyClick(event) {
  const btn = event.target.closest("button");
  if (!btn || btn.id === "tokenCopy") return;
  if (btn.dataset.copy) {
    copyText(btn.dataset.copy, btn);
    return;
  }
  if (btn.classList.contains("wire-copy") || btn.classList.contains("cmd-copy")) {
    const wrap = btn.closest(".cmd") || btn.closest(".wire-item");
    const code = wrap && wrap.querySelector("code");
    if (code) copyText(code.textContent, btn);
  }
}

async function copyText(text, button) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch {}
    area.remove();
  }
  if (!button) return;
  const old = button.textContent;
  button.textContent = "copied";
  clearTimeout(button._copyTimer);
  button._copyTimer = setTimeout(() => {
    button.textContent = old;
  }, 1600);
}

function openConnect() {
  closeDrawer();
  closeAuth();
  connectLastFocus = document.activeElement;
  $("#connectModal").hidden = false;
  document.body.classList.add("is-locked");
  refreshMcpAccess();
  $("#tab-claude").focus();
}

function closeConnect() {
  const modal = $("#connectModal");
  if (modal.hidden) return;
  modal.hidden = true;
  clearMcpAccess();
  if (!$("#drawer").classList.contains("open")) document.body.classList.remove("is-locked");
  if (connectLastFocus && connectLastFocus.focus) connectLastFocus.focus();
}

function selectConnectTab(tab) {
  $$(".connect-tab").forEach((el) => {
    const on = el === tab;
    el.setAttribute("aria-selected", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  $$(".connect-panel").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== tab.dataset.tab;
  });
}

function onTabKey(event) {
  const tabs = $$(".connect-tab");
  const index = tabs.indexOf(event.currentTarget);
  let next = null;
  if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
  else if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
  else if (event.key === "Home") next = tabs[0];
  else if (event.key === "End") next = tabs[tabs.length - 1];
  if (!next) return;
  event.preventDefault();
  selectConnectTab(next);
  next.focus();
}

async function refreshMcpAccess() {
  const row = $("#tokenRow");
  const unlock = $("#connectUnlock");
  const state = $("#accessState");

  if (!token) {
    row.hidden = true;
    unlock.hidden = false;
    state.textContent = "Unlock owner to reveal the write token.";
    applyToken("");
    return;
  }

  try {
    const res = await fetch("/api/mcp-access", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    mcpTokenValue = out.token;
    paintToken();
    row.hidden = false;
    unlock.hidden = true;
    state.textContent = "Write token loaded. Reveal it to copy.";
    applyToken(out.token);
  } catch (error) {
    mcpTokenValue = "";
    row.hidden = true;
    unlock.hidden = false;
    state.textContent = error.message;
    applyToken("");
  }
}

function clearMcpAccess() {
  mcpTokenValue = "";
  tokenRevealed = false;
  paintToken();
  const reveal = $("#tokenReveal");
  reveal.textContent = "show";
  reveal.setAttribute("aria-pressed", "false");
  $("#tokenRow").hidden = true;
  $("#accessState").textContent = "Unlock owner to reveal the write token.";
  $("#connectUnlock").hidden = Boolean(token);
  applyToken("");
}

function paintToken() {
  const input = $("#mcpToken");
  input.value = mcpTokenValue ? (tokenRevealed ? mcpTokenValue : "•".repeat(32)) : "";
}

function applyToken(value) {
  $$(".connect-panel .cmd[data-write] code").forEach((code) => {
    const template = code.dataset.template || code.textContent;
    code.textContent = value ? template.split("<token>").join(value) : template;
  });
}

function toggleToken() {
  tokenRevealed = !tokenRevealed;
  paintToken();
  const btn = $("#tokenReveal");
  btn.textContent = tokenRevealed ? "hide" : "show";
  btn.setAttribute("aria-pressed", String(tokenRevealed));
}

async function rotateToken() {
  if (!token) return;
  if (!confirm("Rotate the MCP write token? Existing agent configs stop writing until updated.")) return;
  const btn = $("#tokenRotate");
  btn.disabled = true;
  try {
    const res = await fetch("/api/mcp-access/rotate", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    mcpTokenValue = out.token;
    paintToken();
    applyToken(out.token);
    toast("MCP token rotated. Update any agent configs.");
  } catch (error) {
    toast(error.message);
  } finally {
    btn.disabled = false;
  }
}

function onTabTrap(event) {
  if (event.key !== "Tab") return;
  let root = null;
  if (!$("#authModal").hidden) root = $("#authModal");
  else if (!$("#connectModal").hidden) root = $(".connect-card");
  else if ($("#drawer").classList.contains("open")) root = $(".drawer-panel");
  if (!root) return;
  const nodes = $$(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    root
  ).filter((el) => !el.hidden && el.offsetParent !== null);
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/* ---------- auth ---------- */

function syncAuthButton() {
  const btn = $("#authBtn");
  btn.textContent = token ? "Owner ✓" : "Owner";
  btn.classList.toggle("is-owner", Boolean(token));
}

function onAuthButton() {
  if (token) {
    token = "";
    sessionStorage.removeItem("proofToken");
    clearMcpAccess();
    syncAuthButton();
    toast("Locked. Owner controls hidden.");
    if (location.hash && data) {
      const id = location.hash.slice(1);
      const item = data.items.find((i) => i.id === id);
      if (item) openDrawer(item);
    }
    return;
  }
  openAuth();
}

function openAuth() {
  authLastFocus = document.activeElement;
  $("#authModal").hidden = false;
  $("#tokenInput").value = "";
  $("#tokenInput").focus();
}

async function onAuthSubmit(event) {
  event.preventDefault();
  const value = $("#tokenInput").value.trim();
  if (!value) return;
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: value }),
    });
    const out = await res.json();
    if (!res.ok || !out.ok) throw new Error(out.error || "Wrong token.");
    token = value;
    sessionStorage.setItem("proofToken", token);
    closeAuth();
    syncAuthButton();
    toast("Owner mode on.");
    if (!$("#connectModal").hidden) {
      await refreshMcpAccess();
      $("#tab-claude").focus();
    }
    if (location.hash && data) {
      const id = location.hash.slice(1);
      const item = data.items.find((i) => i.id === id);
      if (item) openDrawer(item);
    }
  } catch (error) {
    toast(error.message);
  }
}

function closeAuth() {
  const modal = $("#authModal");
  if (modal.hidden) return;
  modal.hidden = true;
  if (authLastFocus && authLastFocus.focus) authLastFocus.focus();
}

/* ---------- toast ---------- */

let toastTimer = null;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

init();
