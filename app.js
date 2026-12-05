const DEFAULT_USER_STATE = {
  netInvested: 10000,
  positions: [
    { ticker: "NVDA", shares: 15, avgPrice: 110, targetPct: 20, thesisStamp: "AI infrastructure μονοπώλιο με κορυφαίο ROIC." },
    { ticker: "GOOGL", shares: 14, avgPrice: 155, targetPct: 20, thesisStamp: "Search + Cloud cash engine σε λογική αποτίμηση." },
    { ticker: "BRK.B", shares: 5, avgPrice: 410, targetPct: 20, thesisStamp: "Αμυντικός πυλώνας με τεράστια ρευστότητα." },
    { ticker: "RR.L", shares: 350, avgPrice: 4.80, targetPct: 20, thesisStamp: "Ανάκαμψη περιθωρίων σε πολιτική αεροπορία & άμυνα." },
    { ticker: "NEE", shares: 25, avgPrice: 68, targetPct: 20, thesisStamp: "Ηγέτης καθαρής ενέργειας και δικτύων στις ΗΠΑ." }
  ],
  watchlists: [
    { ticker: "ABBN.SW", name: "ABB Ltd", category: "core", targetPrice: 49, notes: "Ισχυρός πυλώνας ηλεκτροδότησης & αυτοματισμού, αναμονή για dip.", metrics: { fcfYield: "5.2%", roic: "18.4%", debtEbitda: "0.7x", beta: "1.05" } },
    { ticker: "JNJ", name: "Johnson & Johnson", category: "core", targetPrice: 162, notes: "Αμυντικό MedTech/Pharma με ΑΑΑ ισολογισμό.", metrics: { fcfYield: "4.9%", roic: "16.1%", debtEbitda: "0.8x", beta: "0.55" } },
    { ticker: "RKLB", name: "Rocket Lab", category: "growth", targetPrice: 18, notes: "Κάθετη ολοκλήρωση στο διάστημα, παρακολούθηση Neutron CapEx.", metrics: { revGrowth: "55%", grossMargin: "32%", runway: "22m", psg: "0.24x" } }
  ]
};

let userState = JSON.parse(localStorage.getItem("user_portfolio_state")) || DEFAULT_USER_STATE;
let marketData = { updated_at: "—", fx: { EUR: 1, USD: 1.08, GBP: 0.85, CHF: 0.94 }, sp500: { "1M": 0, "3M": 0, YTD: 0, "1Y": 0 }, stocks: {}, snapshots: [] };
let currentPeriod = "YTD";
let currentWlCat = "core";
let activeScreenerResult = null;

function saveLocalState() {
  localStorage.setItem("user_portfolio_state", JSON.stringify(userState));
  syncToGitHubPrivateRepo();
}

async function syncToGitHubPrivateRepo() {
  const token = localStorage.getItem("gh_token");
  const repo = localStorage.getItem("gh_repo");
  if (!token || !repo) return;

  const apiUrl = `https://api.github.com/repos/${repo}/contents/portfolio.json`;
  try {
    let sha = null;
    const getRes = await fetch(apiUrl, { headers: { Authorization: `Bearer ${token}` } });
    if (getRes.ok) {
      const existing = await getRes.json();
      sha = existing.sha;
    }
    const contentB64 = btoa(unescape(encodeURIComponent(JSON.stringify(userState, null, 2))));
    await fetch(apiUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "sync: update portfolio state", content: contentB64, sha })
    });
  } catch (e) {
    console.warn("GitHub sync skipped:", e);
  }
}

async function initApp() {
  purgeLegacyScreenerCache();

  try {
    // loadMarketData (screener.js): cache: "no-store" + timestamp → πάντα φρέσκο data.json
    const fresh = await loadMarketData(true);
    if (fresh && fresh.stocks) marketData = fresh;
  } catch (e) {
    console.warn("Using fallback market data.", e);
  }

  const token = localStorage.getItem("gh_token");
  const repo = localStorage.getItem("gh_repo");
  if (token && repo) {
    try {
      const ghRes = await fetch(`https://api.github.com/repos/${repo}/contents/portfolio.json`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (ghRes.ok) {
        const fileObj = await ghRes.json();
        const decoded = decodeURIComponent(escape(atob(fileObj.content)));
        userState = JSON.parse(decoded);
        localStorage.setItem("user_portfolio_state", JSON.stringify(userState));
      }
    } catch (e) {}
  }

  document.getElementById("sync-badge").textContent = `Sync: ${marketData.updated_at}`;
  renderAll();
  renderRecentChips();
  setupListeners();
}

function getStockInfo(ticker) {
  return marketData.stocks[ticker] || {
    name: ticker, currency: "USD", price: 100, price_eur: 92.5, day_chg: 0,
    beta: 1.0, volatility: 18.0, earnings_days: null, alert_news: "",
    returns: { "1M": 0, "3M": 0, YTD: 0, "1Y": 0 }
  };
}

function renderPortfolio() {
  let totalEur = 0;
  let weightedBeta = 0;
  let weightedVol = 0;
  const alerts = [];

  const enriched = userState.positions.map(pos => {
    const info = getStockInfo(pos.ticker);
    const valEur = pos.shares * info.price_eur;
    const costEur = (pos.shares * pos.avgPrice) / (marketData.fx[info.currency] || 1);
    const totalRetPct = costEur > 0 ? ((valEur / costEur) - 1) * 100 : 0;
    const periodRet = currentPeriod === "ALL" ? totalRetPct : (info.returns[currentPeriod] ?? 0);

    totalEur += valEur;
    if (info.earnings_days !== null && info.earnings_days <= 7) {
      alerts.push(`Αποτελέσματα ${pos.ticker} σε ${info.earnings_days} ημέρες.`);
    }
    if (Math.abs(info.day_chg) >= 4) {
      alerts.push(`${pos.ticker} (${info.day_chg > 0 ? "+" : ""}${info.day_chg}%): ${info.alert_news || "Έντονη ημερήσια κίνηση"}`);
    }
    return { ...pos, info, valEur, costEur, periodRet };
  });

  enriched.forEach(item => {
    const w = totalEur > 0 ? item.valEur / totalEur : 0;
    weightedBeta += w * item.info.beta;
    weightedVol += w * item.info.volatility;
  });

  const banner = document.getElementById("alert-banner");
  if (alerts.length > 0) {
    banner.textContent = "⚡ " + alerts.join(" • ");
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const netGainEur = totalEur - userState.netInvested;
  const netGainPct = userState.netInvested > 0 ? (netGainEur / userState.netInvested) * 100 : 0;

  let displayPct = netGainPct;
  let spPct = marketData.sp500["1Y"] || 0;
  if (currentPeriod !== "ALL") {
    displayPct = enriched.reduce((acc, i) => acc + (totalEur > 0 ? (i.valEur / totalEur) * i.periodRet : 0), 0);
    spPct = marketData.sp500[currentPeriod] ?? 0;
  }

  document.getElementById("hero-total-value").textContent = `€${totalEur.toLocaleString("el-GR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const gainEl = document.getElementById("hero-gain");
  gainEl.textContent = `${displayPct >= 0 ? "+" : ""}${displayPct.toFixed(2)}% (${netGainEur >= 0 ? "+" : ""}€${netGainEur.toFixed(2)})`;
  gainEl.className = `hero-gain ${displayPct >= 0 ? "positive" : "negative"}`;
  document.getElementById("hero-benchmark").textContent = `vs S&P 500 (${currentPeriod}): ${spPct >= 0 ? "+" : ""}${spPct.toFixed(1)}%`;

  document.getElementById("metric-beta").textContent = weightedBeta.toFixed(2);
  document.getElementById("metric-vol").textContent = `${weightedVol.toFixed(1)}%`;

  if (enriched.length > 0) {
    const sorted = [...enriched].sort((a, b) => b.periodRet - a.periodRet);
    const mvp = sorted[0];
    const lag = sorted[sorted.length - 1];
    document.getElementById("metric-mvp").textContent = `${mvp.ticker} ${mvp.periodRet >= 0 ? "+" : ""}${mvp.periodRet.toFixed(1)}%`;
    document.getElementById("metric-laggard").textContent = `${lag.ticker} ${lag.periodRet >= 0 ? "+" : ""}${lag.periodRet.toFixed(1)}%`;
  }

  document.getElementById("positions-count").textContent = `${enriched.length} θέσεις`;
  const list = document.getElementById("positions-list");
  list.innerHTML = enriched.map(item => {
    const actualPct = totalEur > 0 ? (item.valEur / totalEur) * 100 : 0;
    const barWidth = Math.min(100, (actualPct / Math.max(1, item.targetPct)) * 50);
    const badge = item.info.earnings_days !== null && item.info.earnings_days <= 7
      ? `<span class="badge-pill">Earnings ${item.info.earnings_days}d</span>`
      : (Math.abs(item.info.day_chg) >= 4 ? `<span class="badge-pill">Κίνηση ${item.info.day_chg}%</span>` : "");

    return `
      <div class="pos-card" onclick="this.querySelector('.pos-drawer').classList.toggle('hidden')">
        <div class="pos-top">
          <div>
            <div class="ticker-title">${item.ticker}</div>
            <div class="company-sub">${item.info.name}</div>
          </div>
          <div class="pos-right">
            <div><strong>€${item.valEur.toFixed(2)}</strong></div>
            <div class="${item.periodRet >= 0 ? "green" : "red"}" style="font-size:0.82rem;">
              ${item.periodRet >= 0 ? "+" : ""}${item.periodRet.toFixed(1)}%
            </div>
            ${badge}
          </div>
        </div>
        <div class="weight-bar-wrap">
          <div class="weight-labels">
            <span>Βάρος: ${actualPct.toFixed(1)}%</span>
            <span>Στόχος: ${item.targetPct}%</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${barWidth}%"></div></div>
        </div>
        <div class="pos-drawer hidden">
          <div>Μετοχές: <strong>${item.shares}</strong></div>
          <div>Μέση Τιμή: <strong>${item.avgPrice} ${item.info.currency}</strong></div>
          <div>Ατομικό Beta: <strong>${item.info.beta}</strong></div>
          <div>Τρέχουσα: <strong>${item.info.price} ${item.info.currency}</strong></div>
          ${item.thesisStamp ? `<div class="thesis-note">📌 ${item.thesisStamp}</div>` : ""}
        </div>
      </div>
    `;
  }).join("");
}

function renderWatchlists() {
  ["core", "growth", "radar"].forEach(cat => {
    document.getElementById(`cnt-${cat}`).textContent = userState.watchlists.filter(w => w.category === cat).length;
  });

  const items = userState.watchlists.filter(w => w.category === currentWlCat);
  const container = document.getElementById("watchlist-cards");
  if (items.length === 0) {
    container.innerHTML = `<div class="muted-text" style="text-align:center;padding:20px;">Καμία εταιρεία σε αυτή την κατηγορία.</div>`;
    return;
  }

  container.innerHTML = items.map(w => {
    const info = getStockInfo(w.ticker);
    const mos = w.targetPrice > 0 ? ((w.targetPrice - info.price) / w.targetPrice) * 100 : 0;
    const m = w.metrics || {};
    const metricCells = Object.entries(m).slice(0, 4).map(([k, v]) => `<div><span>${k}</span><strong>${v}</strong></div>`).join("");

    return `
      <div class="wl-card">
        <div class="wl-top">
          <div>
            <div class="ticker-title">${w.ticker}</div>
            <div class="company-sub">${w.name || info.name}</div>
          </div>
          <div class="pos-right"><strong>${info.price} ${info.currency}</strong></div>
        </div>
        <div class="mos-badge ${mos >= 0 ? "mos-pos" : "mos-neg"}">
          Margin of Safety: ${mos >= 0 ? "+" : ""}${mos.toFixed(1)}% (Target ${w.targetPrice || "—"})
        </div>
        <div class="wl-metrics">${metricCells || "<div><span>Δείκτες</span><strong>Από Screener</strong></div>"}</div>
        <div class="company-sub" style="color:var(--text);">${w.notes || "Χωρίς σημείωση."}</div>
        <div class="wl-actions">
          <button onclick="openEditWl('${w.ticker}')">Επεξεργασία</button>
          <button onclick="jumpToScreener('${w.ticker}')">Screener</button>
          <button onclick="promoteToPortfolio('${w.ticker}')">Προώθηση ↗</button>
        </div>
      </div>
    `;
  }).join("");
}

function renderSettings() {
  const container = document.getElementById("settings-positions-list");
  let sumPct = 0;
  container.innerHTML = userState.positions.map((p, idx) => {
    sumPct += Number(p.targetPct || 0);
    return `
      <div class="set-pos-row">
        <input type="text" value="${p.ticker}" onchange="updatePosField(${idx}, 'ticker', this.value.toUpperCase())" />
        <input type="number" step="0.001" value="${p.shares}" placeholder="Shares" onchange="updatePosField(${idx}, 'shares', parseFloat(this.value))" />
        <input type="number" step="0.01" value="${p.avgPrice}" placeholder="Avg" onchange="updatePosField(${idx}, 'avgPrice', parseFloat(this.value))" />
        <input type="number" step="1" value="${p.targetPct}" placeholder="%" onchange="updatePosField(${idx}, 'targetPct', parseFloat(this.value))" />
        <button class="btn-sm" onclick="removePosition(${idx})">✕</button>
      </div>
    `;
  }).join("");

  const badge = document.getElementById("target-sum-badge");
  badge.textContent = `Σύνολο: ${sumPct}%`;
  badge.style.color = sumPct === 100 ? "var(--green)" : "var(--amber)";

  document.getElementById("input-net-invested").value = userState.netInvested;
  document.getElementById("input-gemini-key").value = localStorage.getItem("gemini_api_key") || "";
  document.getElementById("input-gh-token").value = localStorage.getItem("gh_token") || "";
  document.getElementById("input-gh-repo").value = localStorage.getItem("gh_repo") || "";

  document.getElementById("fx-rates-display").innerHTML = `
    <div>EUR/USD<br><strong>${marketData.fx.USD}</strong></div>
    <div>EUR/GBP<br><strong>${marketData.fx.GBP}</strong></div>
    <div>EUR/CHF<br><strong>${marketData.fx.CHF}</strong></div>
  `;
}

function updatePosField(idx, field, val) {
  userState.positions[idx][field] = val;
  saveLocalState();
  renderAll();
}

function removePosition(idx) {
  userState.positions.splice(idx, 1);
  saveLocalState();
  renderAll();
}

function openEditWl(ticker) {
  const item = userState.watchlists.find(w => w.ticker === ticker);
  if (!item) return;
  document.getElementById("wl-edit-title").textContent = `Επεξεργασία ${ticker}`;
  document.getElementById("wl-edit-ticker").value = ticker;
  document.getElementById("wl-edit-target").value = item.targetPrice || "";
  document.getElementById("wl-edit-notes").value = item.notes || "";
  document.getElementById("modal-wl-edit").classList.remove("hidden");
}

function promoteToPortfolio(ticker) {
  const idx = userState.watchlists.findIndex(w => w.ticker === ticker);
  if (idx === -1) return;
  const item = userState.watchlists[idx];
  const info = getStockInfo(ticker);
  userState.positions.push({
    ticker: item.ticker,
    shares: 0,
    avgPrice: info.price,
    targetPct: 10,
    thesisStamp: `Target ${item.targetPrice} ${info.currency} | ${item.notes}`
  });
  userState.watchlists.splice(idx, 1);
  saveLocalState();
  renderAll();
  alert(`${ticker} μεταφέρθηκε στο Χαρτοφυλάκιο. Όρισε μετοχές & % στις Ρυθμίσεις.`);
}

function calculateSmartDCA() {
  const deposit = parseFloat(document.getElementById("dca-amount").value) || 0;
  let currentTotal = 0;
  const currencyTotals = {};

  const rows = userState.positions.map(p => {
    const info = getStockInfo(p.ticker);
    const val = p.shares * info.price_eur;
    currentTotal += val;
    currencyTotals[info.currency] = (currencyTotals[info.currency] || 0) + val;
    return { ...p, val };
  });

  const futureTotal = currentTotal + deposit;
  let totalDeficit = 0;
  rows.forEach(r => {
    r.deficit = Math.max(0, futureTotal * (r.targetPct / 100) - r.val);
    totalDeficit += r.deficit;
  });

  document.getElementById("dca-breakdown").innerHTML = rows.map(r => {
    const alloc = totalDeficit > 0 ? (r.deficit / totalDeficit) * deposit : deposit / Math.max(1, rows.length);
    return `<div class="dca-row"><span>${r.ticker} (Στόχος ${r.targetPct}%)</span><strong>+€${alloc.toFixed(2)}</strong></div>`;
  }).join("");

  const fxText = Object.entries(currencyTotals)
    .map(([c, v]) => `${c} ${currentTotal > 0 ? ((v / currentTotal) * 100).toFixed(0) : 0}%`)
    .join(" · ");
  document.getElementById("fx-exposure-bar").textContent = fxText || "—";
}

function switchTab(tabId, title) {
  document.querySelectorAll(".tab-view").forEach(v => v.classList.remove("active"));
  document.getElementById(tabId).classList.add("active");
  document.querySelectorAll(".nav-item").forEach(n => n.classList.toggle("active", n.dataset.tab === tabId));
  if (title) document.getElementById("page-title").textContent = title;
}

function jumpToScreener(ticker) {
  switchTab("view-screener", "QUICK SCREENER");
  document.getElementById("screener-input").value = ticker;
  runScreener(ticker);
}

function renderRecentChips() {
  const recent = JSON.parse(localStorage.getItem("scr_recent") || "[]");
  document.getElementById("recent-chips").innerHTML = recent
    .map(t => `<button class="chip" onclick="jumpToScreener('${t}')">${t}</button>`)
    .join("");
}

// Τιμές ocf/capex/fcf είναι ΠΑΝΤΑ σε εκατομμύρια (π.χ. 61000 → "61B")
function formatMetricValue(key, rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === "") return "";
  const num = parseFloat(rawVal);
  if (!Number.isFinite(num)) return "";
  if (CASH_KEYS.includes(key)) {
    if (Math.abs(num) >= 1000) return `${parseFloat((num / 1000).toFixed(1))}B`;
    return `${parseFloat(num.toFixed(1))}M`;
  }
  return num;
}

// Κενό πεδίο → null (όχι 0), ώστε να μη "γεμίζει" σιωπηλά ο κανόνας αξιολόγησης
function parseMetricInput(key, rawStr) {
  const str = String(rawStr ?? "").trim().toUpperCase();
  if (str === "") return null;
  if (CASH_KEYS.includes(key)) {
    const num = parseFloat(str.replace(/[^0-9.-]/g, ""));
    if (!Number.isFinite(num)) return null;
    if (str.endsWith("B")) return num * 1000;
    if (str.endsWith("T")) return num * 1000000;
    return num;
  }
  const n = parseFloat(str);
  return Number.isFinite(n) ? n : null;
}

async function runScreener(rawTicker) {
  const ticker = normalizeTicker(rawTicker);
  if (!ticker) return;
  const apiKey = (localStorage.getItem("gemini_api_key") || "").trim();

  document.getElementById("screener-loading").classList.remove("hidden");
  document.getElementById("screener-results").classList.add("hidden");

  try {
    // data.json (yfinance) πρώτα· Gemini μόνο για σχόλιο ή ως fallback
    activeScreenerResult = await analyzeTicker(ticker, apiKey);
    const recent = [ticker, ...JSON.parse(localStorage.getItem("scr_recent") || "[]").filter(t => t !== ticker)].slice(0, 6);
    localStorage.setItem("scr_recent", JSON.stringify(recent));
    renderRecentChips();
    renderScreenerOutput();
  } catch (err) {
    alert(err.message);
  } finally {
    document.getElementById("screener-loading").classList.add("hidden");
  }
}

function renderSourceBadge(r) {
  const el = document.getElementById("screener-source");
  if (!el) return;
  const missingCount = FUND_KEYS.filter(k => !isNum(r[k])).length;
  const palette = {
    yfinance: ["rgba(34,197,94,0.14)", "#4ade80"],
    ai: ["rgba(245,158,11,0.14)", "#fbbf24"],
    manual: ["rgba(148,163,184,0.14)", "#cbd5e1"]
  };
  const [bg, fg] = palette[r.source] || palette.manual;

  let text;
  if (r.source === "yfinance") {
    text = `📊 Πηγή: yfinance / data.json · TTM έως ${r.asOf || "n/a"} · sync ${r.syncedAt || "n/a"}`;
    if (r.stale) text += " · ⚠ παλιά δεδομένα (το τελευταίο update απέτυχε)";
    const basisLabel = {
      ttm_yoy: "TTM vs προηγ. TTM",
      annual_yoy: "πλήρης χρήση (FY)",
      latest_quarter_yoy: "⚠ μόνο τελευταίο τρίμηνο",
      yahoo_info: "⚠ Yahoo (τρίμηνο)"
    }[r.revBasis];
    if (basisLabel) text += ` · Rev Growth: ${basisLabel}${r.revPeriod ? " έως " + r.revPeriod : ""}`;
  } else if (r.source === "ai") {
    text = `⚠ Πηγή: Εκτίμηση AI (Gemini) — ΟΧΙ επαληθευμένα δεδομένα (${r.note || "εκτός data.json"})`;
  } else {
    text = `✍ Πηγή: Χειροκίνητη συμπλήρωση (${r.note || "εκτός data.json"})`;
  }
  if (r.edited) text += " · ✎ επεξεργασμένο από εσένα";
  if (missingCount) text += ` · λείπουν ${missingCount}/${FUND_KEYS.length} δείκτες`;

  el.style.cssText = `background:${bg};color:${fg};font-size:0.74rem;line-height:1.35;padding:6px 10px;border-radius:8px;margin-bottom:8px;`;
  el.textContent = text;
}

function renderScreenerOutput() {
  const r = activeScreenerResult;
  if (!r) return;

  renderSourceBadge(r);

  const verdict = evaluateScreenerVerdict(r);
  const vEl = document.getElementById("screener-verdict");
  vEl.className = `verdict-banner verdict-${verdict.color}`;
  vEl.removeAttribute("style");
  if (verdict.color === "gray") {
    vEl.style.cssText = "background:rgba(148,163,184,0.14);color:#cbd5e1;border:1px solid rgba(148,163,184,0.35);";
  }
  vEl.innerHTML = `${verdict.title}<div style="font-size:0.78rem;font-weight:400;margin-top:4px;">${verdict.reason}</div>`;

  document.getElementById("screener-ai-text").textContent = r.aiComment || "";
  document.getElementById("screener-metrics-grid").innerHTML = SCREENER_FIELDS.map(f => {
    const isCash = CASH_KEYS.includes(f.key);
    const displayVal = formatMetricValue(f.key, r[f.key]);
    return `
      <div class="metric-edit-item">
        <label>${f.label}</label>
        <input type="${isCash ? "text" : "number"}" step="0.1" placeholder="—" data-mkey="${f.key}" data-orig="${displayVal}" value="${displayVal}" />
      </div>
    `;
  }).join("");

  const allTickers = [...new Set([
    ...userState.positions.map(p => p.ticker),
    ...userState.watchlists.map(w => w.ticker)
  ])];
  document.getElementById("compare-select").innerHTML = allTickers.map(t => `<option value="${t}">${t}</option>`).join("");
  document.getElementById("screener-results").classList.remove("hidden");
}

function renderAll() {
  renderPortfolio();
  renderWatchlists();
  renderSettings();
}

function setupListeners() {
  document.querySelectorAll(".nav-item").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab, btn.dataset.title));
  });

  document.getElementById("global-ticker-search").addEventListener("keydown", e => {
    if (e.key === "Enter" && e.target.value.trim()) {
      const val = e.target.value;
      e.target.value = "";
      jumpToScreener(val);
    }
  });

  document.querySelectorAll("#period-pills button").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#period-pills button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      currentPeriod = btn.dataset.period;
      renderPortfolio();
    });
  });

  document.querySelectorAll("#watchlist-filters button").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#watchlist-filters button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      currentWlCat = btn.dataset.cat;
      renderWatchlists();
    });
  });

  document.getElementById("btn-open-dca").addEventListener("click", () => {
    calculateSmartDCA();
    document.getElementById("modal-dca").classList.remove("hidden");
  });
  document.getElementById("dca-amount").addEventListener("input", calculateSmartDCA);
  document.getElementById("btn-apply-dca").addEventListener("click", () => {
    const dep = parseFloat(document.getElementById("dca-amount").value) || 0;
    userState.netInvested = Number((userState.netInvested + dep).toFixed(2));
    saveLocalState();
    renderAll();
    document.getElementById("modal-dca").classList.add("hidden");
  });

  document.querySelectorAll(".modal-close").forEach(btn => {
    btn.addEventListener("click", () => document.getElementById(btn.dataset.close).classList.add("hidden"));
  });

  document.getElementById("btn-save-wl-edit").addEventListener("click", () => {
    const ticker = document.getElementById("wl-edit-ticker").value;
    const item = userState.watchlists.find(w => w.ticker === ticker);
    if (item) {
      item.targetPrice = parseFloat(document.getElementById("wl-edit-target").value) || 0;
      item.notes = document.getElementById("wl-edit-notes").value;
      saveLocalState();
      renderWatchlists();
    }
    document.getElementById("modal-wl-edit").classList.add("hidden");
  });

  document.getElementById("btn-run-screener").addEventListener("click", () => {
    runScreener(document.getElementById("screener-input").value);
  });

  document.getElementById("btn-recalc-screener").addEventListener("click", () => {
    if (!activeScreenerResult) return;
    let changed = false;
    // Ενημερώνονται ΜΟΝΟ τα πεδία που άλλαξες εσύ (τα υπόλοιπα κρατούν την ακρίβεια του yfinance)
    document.querySelectorAll("#screener-metrics-grid input").forEach(inp => {
      if (inp.value === inp.dataset.orig) return;
      activeScreenerResult[inp.dataset.mkey] = parseMetricInput(inp.dataset.mkey, inp.value);
      changed = true;
    });
    if (changed) activeScreenerResult.edited = true;
    renderScreenerOutput();
  });

  document.querySelectorAll(".btn-save-wl").forEach(btn => {
    btn.addEventListener("click", () => {
      const r = activeScreenerResult;
      if (!r) return;
      const cat = btn.dataset.target;
      const fmt = (v, suffix) => (isNum(v) ? `${v}${suffix}` : "—");
      userState.watchlists = userState.watchlists.filter(w => w.ticker !== r.ticker);
      userState.watchlists.push({
        ticker: r.ticker,
        name: r.name,
        category: cat,
        targetPrice: r.price || 0,
        notes: (r.aiComment || "").slice(0, 120),
        metrics: {
          "Rev Gr": fmt(r.revGrowth, "%"),
          "ROIC": fmt(r.roic, "%"),
          "CapEx/OCF": fmt(r.capexOcfRatio, "%"),
          "Debt/EB": fmt(r.netDebtEbitda, "x")
        }
      });
      saveLocalState();
      renderWatchlists();
      alert(`Αποθηκεύτηκε στο ${cat.toUpperCase()}!`);
    });
  });

  document.getElementById("btn-open-compare").addEventListener("click", () => {
    document.getElementById("compare-box").classList.toggle("hidden");
  });

  document.getElementById("btn-run-compare").addEventListener("click", async () => {
    const apiKey = (localStorage.getItem("gemini_api_key") || "").trim();
    const targetTicker = document.getElementById("compare-select").value;
    const out = document.getElementById("compare-result-text");
    if (!apiKey) {
      out.textContent = "Πρόσθεσε Gemini API Key στις Ρυθμίσεις.";
      return;
    }
    if (!activeScreenerResult) return;
    out.textContent = "Σύγκριση σε εξέλιξη...";
    try {
      out.textContent = await compareStocksWithGemini(activeScreenerResult.ticker, activeScreenerResult, targetTicker, apiKey);
    } catch (err) {
      out.textContent = `⚠ ${err.message}`;
    }
  });

  document.getElementById("btn-add-position").addEventListener("click", () => {
    userState.positions.push({ ticker: "NEW", shares: 0, avgPrice: 0, targetPct: 0, thesisStamp: "" });
    renderSettings();
  });

  document.getElementById("btn-save-settings").addEventListener("click", () => {
    userState.netInvested = parseFloat(document.getElementById("input-net-invested").value) || 0;
    localStorage.setItem("gemini_api_key", document.getElementById("input-gemini-key").value.trim());
    localStorage.setItem("gh_token", document.getElementById("input-gh-token").value.trim());
    localStorage.setItem("gh_repo", document.getElementById("input-gh-repo").value.trim());
    saveLocalState();
    renderAll();
    alert("Οι ρυθμίσεις αποθηκεύτηκαν!");
  });

  document.getElementById("btn-export-json").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(userState, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "portfolio-backup.json";
    a.click();
  });

  document.getElementById("input-import-json").addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      userState = JSON.parse(ev.target.result);
      saveLocalState();
      renderAll();
      alert("Επιτυχής εισαγωγή δεδομένων!");
    };
    reader.readAsText(file);
  });

  document.getElementById("btn-clear-cache").addEventListener("click", async () => {
    purgeScreenerCaches();
    try {
      const fresh = await loadMarketData(true);
      if (fresh && fresh.stocks) {
        marketData = fresh;
        document.getElementById("sync-badge").textContent = `Sync: ${marketData.updated_at}`;
        renderAll();
      }
    } catch (e) {}
    alert("Η προσωρινή μνήμη του Screener καθαρίστηκε και το data.json ξαναφορτώθηκε.");
  });
}

initApp();
