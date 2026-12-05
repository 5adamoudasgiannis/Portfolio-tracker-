const DEFAULT_USER_STATE = {
  netInvested: 261.25,
  positions: [
    { ticker: "GOOGL", shares: 0.07572879, avgPrice: 322.07, thesisStamp: "Search + Cloud cash engine σε λογική αποτίμηση." },
    { ticker: "BRK.B", shares: 0.11575447, avgPrice: 509.70, thesisStamp: "Αμυντικός πυλώνας με τεράστια ρευστότητα." },
    { ticker: "NEE", shares: 0.90855405, avgPrice: 83.41, thesisStamp: "Ηγέτης καθαρής ενέργειας και δικτύων στις ΗΠΑ." },
    { ticker: "NVDA", shares: 0.54658774, avgPrice: 178.12, thesisStamp: "AI infrastructure μονοπώλιο με κορυφαίο ROIC." },
    { ticker: "RR.L", shares: 3.14751564, avgPrice: 11.075, thesisStamp: "Ανάκαμψη περιθωρίων σε πολιτική αεροπορία & άμυνα." }
  ],
  watchlists: [
    { ticker: "ABBN.SW", name: "ABB Ltd", category: "core", targetPrice: 49, notes: "Ισχυρός πυλώνας ηλεκτροδότησης & αυτοματισμού, αναμονή για dip.", metrics: { fcfYield: "5.2%", roic: "18.4%", debtEbitda: "0.7x", beta: "1.05" } },
    { ticker: "JNJ", name: "Johnson & Johnson", category: "core", targetPrice: 162, notes: "Αμυντικό MedTech/Pharma με ΑΑΑ ισολογισμό.", metrics: { fcfYield: "4.9%", roic: "16.1%", debtEbitda: "0.8x", beta: "0.55" } },
    { ticker: "RKLB", name: "Rocket Lab", category: "growth", targetPrice: 18, notes: "Κάθετη ολοκλήρωση στο διάστημα, παρακολούθηση Neutron CapEx.", metrics: { revGrowth: "55%", grossMargin: "32%", runway: "22m", psg: "0.24x" } }
  ]
};

function loadInitialUserState() {
  try {
    const saved = JSON.parse(localStorage.getItem("user_portfolio_state"));
    const isLegacyDemo = saved && saved.netInvested === 10000 && saved.positions?.[0]?.shares === 15;
    if (saved && !isLegacyDemo && Array.isArray(saved.positions)) {
      return saved;
    }
  } catch (e) {}
  const freshState = JSON.parse(JSON.stringify(DEFAULT_USER_STATE));
  localStorage.setItem("user_portfolio_state", JSON.stringify(freshState));
  return freshState;
}

let userState = loadInitialUserState();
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
  let totalCostEur = 0;
  let weightedBeta = 0;
  let weightedVol = 0;
  const alerts = [];

  const spPeriodRet = currentPeriod === "ALL" ? (marketData.sp500["1Y"] ?? 0) : (marketData.sp500[currentPeriod] ?? 0);

  const enriched = userState.positions.map(pos => {
    const info = getStockInfo(pos.ticker);
    const fxRate = marketData.fx[info.currency] || 1;
    const valEur = pos.shares * info.price_eur;
    const costEur = (pos.shares * pos.avgPrice) / fxRate;
    const gainEur = valEur - costEur;
    const totalRetPct = costEur > 0 ? ((valEur / costEur) - 1) * 100 : 0;
    const periodRet = currentPeriod === "ALL" ? totalRetPct : (info.returns[currentPeriod] ?? 0);
    const alphaVsSp = periodRet - spPeriodRet;

    totalEur += valEur;
    totalCostEur += costEur;

    if (info.earnings_days !== null && info.earnings_days <= 7) {
      alerts.push(`Αποτελέσματα ${pos.ticker} σε ${info.earnings_days} ημέρες.`);
    }
    if (Math.abs(info.day_chg) >= 4) {
      alerts.push(`${pos.ticker} (${info.day_chg > 0 ? "+" : ""}${info.day_chg}%): ${info.alert_news || "Έντονη ημερήσια κίνηση"}`);
    }
    return { ...pos, info, valEur, costEur, gainEur, totalRetPct, periodRet, alphaVsSp };
  });

  enriched.forEach(item => {
    const w = totalEur > 0 ? item.valEur / totalEur : 0;
    weightedBeta += w * item.info.beta;
    weightedVol += w * item.info.volatility;
  });

   const banner = document.getElementById("alert-banner");
  if (alerts.length > 0) {
    banner.textContent = "⚡ " + alerts.join(" • ");
    banner.style.cursor = "pointer";
    banner.onclick = () => {
      const urgent = enriched.find(i => (i.info.earnings_days !== null && i.info.earnings_days <= 7) || Math.abs(i.info.day_chg) >= 4);
      if (urgent) jumpToScreener(urgent.ticker);
    };
    banner.classList.remove("hidden");
  } else if (enriched.length > 0) {
    const withNews = [...enriched]
      .filter(i => i.info.alert_news && i.info.alert_news.trim() !== "")
      .sort((a, b) => Math.abs(b.info.day_chg) - Math.abs(a.info.day_chg));

    const lead = withNews[0] || [...enriched].sort((a, b) => Math.abs(b.info.day_chg) - Math.abs(a.info.day_chg))[0];
    const chgStr = `${lead.info.day_chg >= 0 ? "+" : ""}${lead.info.day_chg}%`;

    banner.textContent = lead.info.alert_news
      ? `📰 ${lead.ticker} (${chgStr}): ${lead.info.alert_news}`
      : `📈 Κίνηση ημέρας: ${lead.ticker} (${chgStr})`;
    banner.style.cursor = "pointer";
    banner.onclick = () => jumpToScreener(lead.ticker);
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const effectiveCost = userState.netInvested > 0 ? userState.netInvested : totalCostEur;
  const netGainEur = totalEur - effectiveCost;
  const netGainPct = effectiveCost > 0 ? (netGainEur / effectiveCost) * 100 : 0;

  let displayPct = netGainPct;
  let displayGainEur = netGainEur;
  if (currentPeriod !== "ALL") {
    const startTotalEur = enriched.reduce((acc, i) => {
      const factor = 1 + (i.periodRet / 100);
      return acc + (factor > 0.01 ? i.valEur / factor : i.valEur);
    }, 0);
    displayGainEur = totalEur - startTotalEur;
    displayPct = startTotalEur > 0 ? (displayGainEur / startTotalEur) * 100 : 0;
  }

  document.getElementById("hero-total-value").textContent = `€${totalEur.toLocaleString("el-GR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const gainEl = document.getElementById("hero-gain");
  gainEl.textContent = `${displayPct >= 0 ? "+" : ""}${displayPct.toFixed(2)}% (${displayGainEur >= 0 ? "+" : ""}€${displayGainEur.toFixed(2)})`;
  gainEl.className = `hero-gain ${displayPct >= 0 ? "positive" : "negative"}`;
  document.getElementById("hero-benchmark").textContent = `vs S&P 500 (${currentPeriod}): ${spPeriodRet >= 0 ? "+" : ""}${spPeriodRet.toFixed(1)}%`;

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
    const isUnderperforming = item.totalRetPct <= -15 || item.alphaVsSp <= -15;

    let badge = "";
    if (isUnderperforming) {
      badge = `<span class="badge-pill" style="background:rgba(239,68,68,0.16);color:#f87171;border:1px solid rgba(239,68,68,0.35);">⚠ Υποαπόδοση (${item.alphaVsSp >= 0 ? "+" : ""}${item.alphaVsSp.toFixed(0)}% vs S&P)</span>`;
    } else if (item.info.earnings_days !== null && item.info.earnings_days <= 7) {
      badge = `<span class="badge-pill">Earnings ${item.info.earnings_days}d</span>`;
    } else if (Math.abs(item.info.day_chg) >= 4) {
      badge = `<span class="badge-pill">Κίνηση ${item.info.day_chg}%</span>`;
    }

    const periodLabel = currentPeriod === "ALL"
      ? `Alpha vs S&P (1Y): ${item.alphaVsSp >= 0 ? "+" : ""}${item.alphaVsSp.toFixed(1)}%`
      : `${currentPeriod}: ${item.periodRet >= 0 ? "+" : ""}${item.periodRet.toFixed(1)}% (vs S&P: ${item.alphaVsSp >= 0 ? "+" : ""}${item.alphaVsSp.toFixed(1)}%)`;

    return `
      <div class="pos-card" onclick="this.querySelector('.pos-drawer').classList.toggle('hidden')">
        <div class="pos-top">
          <div>
            <div class="ticker-title">${item.ticker}</div>
            <div class="company-sub">${item.info.name}</div>
          </div>
          <div class="pos-right">
            <div><strong>€${item.valEur.toFixed(2)}</strong></div>
            <div class="${item.totalRetPct >= 0 ? "green" : "red"}" style="font-size:0.82rem;">
              ${item.gainEur >= 0 ? "+" : ""}€${item.gainEur.toFixed(2)} (${item.totalRetPct >= 0 ? "+" : ""}${item.totalRetPct.toFixed(1)}%)
            </div>
            ${badge}
          </div>
        </div>
        <div class="weight-bar-wrap">
          <div class="weight-labels">
            <span>Βάρος: ${actualPct.toFixed(1)}%</span>
            <span class="${item.alphaVsSp >= 0 ? "green" : "red"}">${periodLabel}</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, actualPct)}%"></div></div>
        </div>
        <div class="pos-drawer hidden">
          <div>Μετοχές: <strong>${Number(item.shares.toFixed(6))}</strong></div>
          <div>Μέση Τιμή: <strong>${item.avgPrice} ${item.info.currency}</strong></div>
          <div>Κόστος Κτήσης: <strong>€${item.costEur.toFixed(2)}</strong></div>
          <div>Τρέχουσα: <strong>${item.info.price} ${item.info.currency}</strong></div>
          ${item.thesisStamp ? `<div class="thesis-note">📌 ${item.thesisStamp}</div>` : ""}
          <div style="grid-column:1/-1;display:flex;gap:8px;margin-top:6px;">
            <button type="button" class="btn-sm" style="flex:1;padding:7px 10px;" onclick="event.stopPropagation(); openDepositForTicker('${item.ticker}')">+ Προσθήκη Αγοράς (€)</button>
            <button type="button" class="btn-sm" style="flex:1;padding:7px 10px;" onclick="event.stopPropagation(); jumpToScreener('${item.ticker}')">Screener →</button>
          </div>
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
  container.innerHTML = userState.positions.map((p, idx) => `
    <div class="set-pos-row">
      <input type="text" value="${p.ticker}" onchange="updatePosField(${idx}, 'ticker', this.value.toUpperCase())" />
      <input type="number" step="0.000001" value="${p.shares}" placeholder="Shares" onchange="updatePosField(${idx}, 'shares', parseFloat(this.value))" />
      <input type="number" step="0.001" value="${p.avgPrice}" placeholder="Avg" onchange="updatePosField(${idx}, 'avgPrice', parseFloat(this.value))" />
      <button class="btn-sm" onclick="removePosition(${idx})">✕</button>
    </div>
  `).join("");

  const badge = document.getElementById("target-sum-badge");
  if (badge) {
    badge.textContent = `${userState.positions.length} ενεργές θέσεις`;
    badge.style.color = "var(--muted)";
  }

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
    thesisStamp: `Target ${item.targetPrice} ${info.currency} | ${item.notes}`
  });
  userState.watchlists.splice(idx, 1);
  saveLocalState();
  renderAll();
  alert(`${ticker} μεταφέρθηκε στο Χαρτοφυλάκιο. Πάτα "+ Προσθήκη Αγοράς (€)" για να περάσεις την αγορά σου.`);
}

function openDepositForTicker(ticker) {
  const dcaInput = document.getElementById("dca-amount");
  if (dcaInput) dcaInput.value = "";
  calculateSmartDCA(ticker);
  document.getElementById("modal-dca").classList.remove("hidden");
  setTimeout(() => {
    const targetInput = document.querySelector(`#dca-breakdown input[data-buy-eur="${ticker}"]`);
    if (targetInput) targetInput.focus();
  }, 50);
}

function updateDepositPreviews() {
  let totalAddedEur = 0;
  document.querySelectorAll("#dca-breakdown .buy-row-item").forEach(row => {
    const ticker = row.dataset.ticker;
    const pos = userState.positions.find(p => p.ticker === ticker);
    const info = getStockInfo(ticker);
    const fxRate = marketData.fx[info.currency] || 1;
    const eurVal = parseFloat(row.querySelector("input[data-buy-eur]").value) || 0;
    const execPrice = parseFloat(row.querySelector("input[data-buy-price]").value) || info.price;
    const previewEl = row.querySelector(".buy-preview-line");

    if (eurVal > 0 && execPrice > 0 && pos) {
      totalAddedEur += eurVal;
      const nativeSpent = eurVal * fxRate;
      const addedShares = nativeSpent / execPrice;
      const newShares = pos.shares + addedShares;
      const newAvg = ((pos.shares * pos.avgPrice) + nativeSpent) / newShares;
      previewEl.textContent = `+${addedShares.toFixed(6)} μετ. · Νέα μέση τιμή: ${newAvg.toFixed(2)} ${info.currency}`;
      previewEl.style.color = "var(--green)";
    } else {
      previewEl.textContent = `Τρέχον: ${Number(pos.shares.toFixed(5))} μετ. @ ${pos.avgPrice} ${info.currency}`;
      previewEl.style.color = "var(--muted)";
    }
  });

  const dcaInput = document.getElementById("dca-amount");
  if (dcaInput && totalAddedEur > 0) {
    dcaInput.value = totalAddedEur.toFixed(2);
  }
}

function distributeEqualDeposit() {
  const total = parseFloat(document.getElementById("dca-amount").value) || 0;
  if (total <= 0 || userState.positions.length === 0) return;
  const perStock = (total / userState.positions.length).toFixed(2);
  document.querySelectorAll("#dca-breakdown input[data-buy-eur]").forEach(inp => {
    inp.value = perStock;
  });
  updateDepositPreviews();
}

function calculateSmartDCA(focusTicker = null) {
  let currentTotal = 0;
  const currencyTotals = {};

  userState.positions.forEach(p => {
    const info = getStockInfo(p.ticker);
    const val = p.shares * info.price_eur;
    currentTotal += val;
    currencyTotals[info.currency] = (currencyTotals[info.currency] || 0) + val;
  });

  const depositVal = parseFloat(document.getElementById("dca-amount")?.value) || 0;
  const quickDistBtn = depositVal > 0
    ? `<button type="button" class="btn-sm" style="width:100%;margin-bottom:10px;padding:7px;" onclick="distributeEqualDeposit()">Ισόποση κατανομή €${depositVal.toFixed(2)} σε όλες (${userState.positions.length} μετοχές)</button>`
    : "";

  const rowsHtml = userState.positions.map(p => {
    const info = getStockInfo(p.ticker);
    const isFocused = focusTicker === p.ticker;
    return `
      <div class="buy-row-item" data-ticker="${p.ticker}" style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.07);${isFocused ? "background:rgba(59,130,246,0.08);border-radius:8px;padding:8px;" : ""}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="min-width:64px;">
            <strong>${p.ticker}</strong>
            <div style="font-size:0.72rem;color:var(--muted);">${info.currency}</div>
          </div>
          <div style="flex:1;">
            <label style="display:block;font-size:0.68rem;color:var(--muted);">Ποσό (€)</label>
            <input type="number" step="0.01" min="0" placeholder="0.00" data-buy-eur="${p.ticker}" oninput="updateDepositPreviews()" style="width:100%;padding:6px 8px;" />
          </div>
          <div style="flex:1;">
            <label style="display:block;font-size:0.68rem;color:var(--muted);">Τιμή (${info.currency})</label>
            <input type="number" step="0.001" min="0" value="${info.price}" data-buy-price="${p.ticker}" oninput="updateDepositPreviews()" style="width:100%;padding:6px 8px;" />
          </div>
        </div>
        <div class="buy-preview-line" style="font-size:0.73rem;color:var(--muted);margin-top:4px;">
          Τρέχον: ${Number(p.shares.toFixed(5))} μετ. @ ${p.avgPrice} ${info.currency}
        </div>
      </div>
    `;
  }).join("");

  document.getElementById("dca-breakdown").innerHTML = `
    <div style="font-size:0.76rem;color:var(--muted);margin-bottom:8px;">
      Γράψε το ποσό (€) στη μετοχή που αγόρασες. Τα τεμάχια και η μέση τιμή ενημερώνονται αυτόματα:
    </div>
    ${quickDistBtn}
    ${rowsHtml}
  `;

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
    const dcaInput = document.getElementById("dca-amount");
    if (dcaInput) dcaInput.value = "";
    calculateSmartDCA();
    document.getElementById("modal-dca").classList.remove("hidden");
  });

  document.getElementById("dca-amount").addEventListener("input", () => {
    const hasIndividual = [...document.querySelectorAll("#dca-breakdown input[data-buy-eur]")].some(i => (parseFloat(i.value) || 0) > 0);
    if (!hasIndividual) calculateSmartDCA();
  });

  document.getElementById("btn-apply-dca").addEventListener("click", () => {
    let totalAppliedEur = 0;
    document.querySelectorAll("#dca-breakdown .buy-row-item").forEach(row => {
      const ticker = row.dataset.ticker;
      const pos = userState.positions.find(p => p.ticker === ticker);
      const info = getStockInfo(ticker);
      const fxRate = marketData.fx[info.currency] || 1;
      const eurVal = parseFloat(row.querySelector("input[data-buy-eur]").value) || 0;
      const execPrice = parseFloat(row.querySelector("input[data-buy-price]").value) || info.price;

      if (eurVal > 0 && execPrice > 0 && pos) {
        const nativeSpent = eurVal * fxRate;
        const addedShares = nativeSpent / execPrice;
        const newShares = pos.shares + addedShares;
        const newAvg = ((pos.shares * pos.avgPrice) + nativeSpent) / newShares;

        pos.shares = Number(newShares.toFixed(8));
        pos.avgPrice = Number(newAvg.toFixed(4));
        totalAppliedEur += eurVal;
      }
    });

    if (totalAppliedEur === 0) {
      totalAppliedEur = parseFloat(document.getElementById("dca-amount").value) || 0;
    }

    if (totalAppliedEur > 0) {
      userState.netInvested = Number((userState.netInvested + totalAppliedEur).toFixed(2));
      saveLocalState();
      renderAll();
    }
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
    userState.positions.push({ ticker: "NEW", shares: 0, avgPrice: 0, thesisStamp: "" });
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
