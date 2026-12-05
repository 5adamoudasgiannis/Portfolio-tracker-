const SCREENER_FIELDS = [
  { key: "revGrowth", label: "Revenue Growth %", unit: "%" },
  { key: "grossMargin", label: "Gross Margin %", unit: "%" },
  { key: "opMargin", label: "Operating Margin %", unit: "%" },
  { key: "roic", label: "ROIC %", unit: "%" },
  { key: "ocf", label: "Operating Cash Flow (M)", unit: "M" },
  { key: "capex", label: "CapEx (M)", unit: "M" },
  { key: "fcf", label: "Free Cash Flow (M)", unit: "M" },
  { key: "capexOcfRatio", label: "CapEx / OCF %", unit: "%" },
  { key: "netDebtEbitda", label: "Net Debt / EBITDA", unit: "x" },
  { key: "currentRatio", label: "Current Ratio", unit: "x" },
  { key: "interestCov", label: "Interest Coverage", unit: "x" },
  { key: "dilution", label: "Share Dilution % (YoY)", unit: "%" },
  { key: "forwardPe", label: "Forward P/E", unit: "x" },
  { key: "psgRatio", label: "PSG Ratio", unit: "x" },
  { key: "cashRunway", label: "Cash Runway (μήνες)", unit: "m" }
];

const FUND_KEYS = SCREENER_FIELDS.map(f => f.key);
const CASH_KEYS = ["ocf", "capex", "fcf"];
// Χωρίς αυτά ο κανόνας αξιολόγησης δεν μπορεί να βγάλει ασφαλές verdict
const VERDICT_CRITICAL = ["revGrowth", "grossMargin", "opMargin", "roic", "ocf", "fcf", "capexOcfRatio", "netDebtEbitda", "dilution"];
const CACHE_PREFIXES = ["scr_cache_", "scr_est_", "scr_ai_"];
// Όριο "λογικής" αποτίμησης με PSG (P/S ÷ ανάπτυξη εσόδων %) όταν το P/E δεν είναι θετικό
const PSG_FAIR_MAX = 1.0;

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function normalizeTicker(raw) {
  const t = String(raw || "").trim().toUpperCase();
  const m = t.match(/^([A-Z0-9]+)-([A-Z])$/); // BRK-B -> BRK.B
  return m ? `${m[1]}.${m[2]}` : t;
}

/* ------------------------------------------------------------------ */
/* Cache / φόρτωση data.json                                          */
/* ------------------------------------------------------------------ */

// Μία φορά: σβήνει τις παλιές cache (scr_cache_v3_*) που κρατούσαν εκτιμήσεις AI
function purgeLegacyScreenerCache() {
  try {
    if (localStorage.getItem("scr_flag_purged") === "v4") return;
    Object.keys(localStorage)
      .filter(k => k.startsWith("scr_cache_"))
      .forEach(k => localStorage.removeItem(k));
    localStorage.setItem("scr_flag_purged", "v4");
  } catch (e) {}
}

function purgeScreenerCaches() {
  try {
    Object.keys(localStorage)
      .filter(k => CACHE_PREFIXES.some(p => k.startsWith(p)))
      .forEach(k => localStorage.removeItem(k));
  } catch (e) {}
}

let _marketDataPromise = null;

// Παρακάμπτει την cache του iOS Safari / GitHub Pages (max-age=600)
function loadMarketData(force = false) {
  if (force || !_marketDataPromise) {
    _marketDataPromise = fetch(`./data.json?_=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" }
    })
      .then(r => {
        if (!r.ok) throw new Error(`data.json: HTTP ${r.status}`);
        return r.json();
      })
      .catch(err => {
        _marketDataPromise = null;
        throw err;
      });
  }
  return _marketDataPromise;
}

function getVerifiedFundamentals(md, ticker) {
  const entry = md && md.stocks && md.stocks[ticker];
  const f = entry && entry.fundamentals;
  if (!f || typeof f !== "object") return null;
  if (FUND_KEYS.filter(k => isNum(f[k])).length < 6) return null;
  return { entry, f, meta: entry.fundamentals_meta || {} };
}

function metricsOnly(r) {
  const o = {};
  FUND_KEYS.forEach(k => { o[k] = isNum(r[k]) ? r[k] : null; });
  return o;
}

/* ------------------------------------------------------------------ */
/* Μηχανή αξιολόγησης (ντετερμινιστικοί κανόνες)                      */
/* ------------------------------------------------------------------ */

function evaluateScreenerVerdict(m) {
  const missing = VERDICT_CRITICAL.filter(k => !isNum(m[k]));
  if (missing.length) {
    const labels = missing.map(k => SCREENER_FIELDS.find(f => f.key === k).label);
    return {
      color: "gray",
      title: "Γκρι — Ελλιπή Δεδομένα",
      reason: `Λείπουν: ${labels.join(", ")}. Συμπλήρωσέ τα και πάτα Επανυπολογισμός.`
    };
  }

  if (m.ocf < 0 && m.revGrowth < 10) {
    return { color: "red", title: "Κόκκινο — Απόρριψη", reason: `Αρνητικό OCF (${m.ocf}M) με χαμηλή ανάπτυξη (${m.revGrowth}%).` };
  }
  if (m.revGrowth < 5 && (m.netDebtEbitda > 2.5 || m.opMargin < 10)) {
    return { color: "red", title: "Κόκκινο — Απόρριψη", reason: `Χαμηλή ανάπτυξη (${m.revGrowth}%) με Op. Margin ${m.opMargin}% και Net Debt/EBITDA ${m.netDebtEbitda}x.` };
  }
  if (m.dilution > 6) {
    return { color: "red", title: "Κόκκινο — Απόρριψη", reason: `Υπερβολικό Share Dilution (${m.dilution}% YoY).` };
  }

  const qualityCore =
    m.revGrowth >= 5 &&
    m.grossMargin >= 30 &&
    m.opMargin >= 15 &&
    m.roic >= 12 &&
    m.fcf > 0 &&
    m.capexOcfRatio <= 70 &&
    m.netDebtEbitda <= 2.0 &&
    m.dilution <= 2.5;

  // Αποτίμηση: Forward P/E όταν είναι θετικό. Αν είναι αρνητικό ή λείπει → PSG (P/S ÷ ανάπτυξη εσόδων)
  const peValid = isNum(m.forwardPe) && m.forwardPe > 0;
  const psgValid = isNum(m.psgRatio) && m.psgRatio > 0;
  const fairValuation = peValid
    ? (m.forwardPe <= 26 || (m.roic >= 20 && m.forwardPe <= 32))
    : (psgValid && m.psgRatio <= PSG_FAIR_MAX);

  if (qualityCore && fairValuation) {
    const valText = peValid
      ? `Forward P/E ${m.forwardPe}x`
      : `PSG ${m.psgRatio}x (το P/E είναι αρνητικό/μη διαθέσιμο)`;
    return { color: "green", title: "Πράσινο — Core Candidate", reason: `ROIC ${m.roic}%, FCF θετικό, CapEx/OCF ${m.capexOcfRatio}% και ${valText}.` };
  }

  if (qualityCore && !fairValuation) {
    let peText;
    if (peValid) peText = `ακριβό Forward P/E (${m.forwardPe}x). Αναμονή για διόρθωση`;
    else if (psgValid) peText = `αρνητικό/μη διαθέσιμο P/E και υψηλό PSG (${m.psgRatio}x > ${PSG_FAIR_MAX}). Αναμονή για διόρθωση`;
    else peText = "μη διαθέσιμα P/E και PSG — έλεγξε χειροκίνητα την αποτίμηση";
    return { color: "yellow", title: "Κίτρινο — Quality Watchlist (Ακριβή Αποτίμηση)", reason: `Κορυφαία θεμελιώδη (ROIC ${m.roic}%), αλλά ${peText}.` };
  }

  const isGrowthWatchlist =
    m.revGrowth >= 15 &&
    m.grossMargin >= 35 &&
    m.netDebtEbitda <= 2.0 &&
    m.dilution <= 5;

  if (isGrowthWatchlist) {
    const psgNote = (!peValid && psgValid) ? ` Αποτίμηση: PSG ${m.psgRatio}x (${m.psgRatio <= PSG_FAIR_MAX ? "λογική" : "υψηλή"}).` : "";
    return { color: "yellow", title: "Κίτρινο — Growth Watchlist", reason: `Ταχεία ανάπτυξη (${m.revGrowth}%) με υγιή ισολογισμό (Net Debt/EBITDA ${m.netDebtEbitda}x).${psgNote}` };
  }

  const isOrange =
    m.revGrowth >= 8 &&
    m.grossMargin >= 28 &&
    m.netDebtEbitda <= 3.5;

  if (isOrange) {
    const flags = [];
    if (m.fcf <= 0) flags.push("αρνητικό FCF");
    if (m.capexOcfRatio > 70) flags.push(`υψηλό CapEx/OCF (${m.capexOcfRatio}%)`);
    if (m.netDebtEbitda > 2.0) flags.push(`μόχλευση (${m.netDebtEbitda}x)`);
    if (m.opMargin < 15) flags.push(`Op. Margin ${m.opMargin}%`);
    return {
      color: "orange",
      title: "Πορτοκαλί — Radar (Υπό Παρακολούθηση)",
      reason: `Ανάπτυξη ${m.revGrowth}%, αλλά απαιτεί έλεγχο σε: ${flags.length ? flags.join(", ") : "περιθώρια/αποτίμηση"}.`
    };
  }

  const missed = [];
  if (m.revGrowth < 8) missed.push(`Rev Growth ${m.revGrowth}%`);
  if (m.grossMargin < 28) missed.push(`Gross Margin ${m.grossMargin}%`);
  if (m.opMargin < 15) missed.push(`Op. Margin ${m.opMargin}%`);
  if (m.roic < 12) missed.push(`ROIC ${m.roic}%`);
  if (m.netDebtEbitda > 3.5) missed.push(`Net Debt/EBITDA ${m.netDebtEbitda}x`);

  return {
    color: "red",
    title: "Κόκκινο — Εκτός Κριτηρίων",
    reason: `Εκτός ορίων: ${missed.length ? missed.join(" · ") : "χαμηλή κερδοφορία/ισολογισμός"}.`
  };
}

/* ------------------------------------------------------------------ */
/* Gemini                                                             */
/* ------------------------------------------------------------------ */

async function callGeminiEndpoint(prompt, apiKey, opts = {}) {
  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
  const body = { contents: [{ parts: [{ text: prompt }] }] };
  if (typeof opts.temperature === "number") {
    body.generationConfig = { temperature: opts.temperature };
  }
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey.trim()
    },
    body: JSON.stringify(body)
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const apiMsg = json.error?.message || `HTTP ${res.status}`;
    throw new Error(`Gemini API (${res.status}): ${apiMsg}`);
  }
  return json.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "";
}

// Σχόλιο 4-5 προτάσεων πάνω σε ΕΠΑΛΗΘΕΥΜΕΝΑ νούμερα (το Gemini δεν δίνει νούμερα)
async function getVerifiedComment(result, apiKey) {
  if (!apiKey) {
    return "Πρόσθεσε Gemini API Key στις Ρυθμίσεις για επενδυτικό σχόλιο AI. Τα νούμερα και το verdict προέρχονται από το yfinance.";
  }

  const sig = `${result.source}|${result.syncedAt}`;
  const cacheKey = `scr_ai_v4_${result.ticker}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached && cached.sig === sig && Date.now() - cached.ts < 86400000 && cached.text) {
      return cached.text;
    }
  } catch (e) {}

  try {
    const verdict = evaluateScreenerVerdict(result);
    const prompt = `Είσαι αυστηρός, αντικειμενικός επενδυτικός αναλυτής. Για την εταιρεία "${result.name}" (${result.ticker}) έχεις ΕΠΑΛΗΘΕΥΜΕΝΑ TTM στοιχεία από το yfinance (τελευταίο τρίμηνο: ${result.asOf || "n/a"}).
ΜΗΝ αλλάξεις, ΜΗΝ διορθώσεις και ΜΗΝ προσθέσεις αριθμούς από τη μνήμη σου — βασίσου μόνο στα παρακάτω.
Ποσοστά σε κλίμακα 0-100· ocf, capex, fcf σε εκατομμύρια ${result.finCurrency}· null = μη διαθέσιμο.
Δεδομένα: ${JSON.stringify(metricsOnly(result))}
Αυτόματο verdict (ντετερμινιστικοί κανόνες): ${verdict.title} — ${verdict.reason}
Γράψε ΜΟΝΟ 4-5 προτάσεις στα Ελληνικά, απλό κείμενο χωρίς markdown, JSON ή λίστες. Εστίασε στη μετατροπή κερδών σε FCF, στην πειθαρχία CapEx, στο χρέος και σε τυχόν αντιφάσεις στα νούμερα.`;

    const text = (await callGeminiEndpoint(prompt, apiKey, { temperature: 0.3 })).trim();
    if (!text) return "Το Gemini δεν επέστρεψε σχόλιο.";
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), sig, text }));
    } catch (e) {}
    return text;
  } catch (err) {
    return `⚠ Το σχόλιο AI δεν ήταν διαθέσιμο: ${err.message}`;
  }
}

// FALLBACK: εκτίμηση AI για tickers που δεν υπάρχουν στο data.json
async function estimateWithGemini(ticker, apiKey) {
  const cacheKey = `scr_est_v4_${ticker}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || "null");
    if (cached && Date.now() - cached.ts < 86400000) return cached.data;
  } catch (e) {}

  const prompt = `Δώσε τα πιο πρόσφατα γνωστά TTM χρηματοοικονομικά στοιχεία για την εισηγμένη εταιρεία "${ticker}".
Επίστρεψε ΑΠΟΚΛΕΙΣΤΙΚΑ ένα JSON block σε μορφή \`\`\`json ... \`\`\` με αριθμούς μόνο (χωρίς σύμβολα):
- Όλα τα ποσοστά σε κλίμακα 0-100 (π.χ. 25.4 για 25.4%, ΟΧΙ 0.254).
- Τα ocf, capex, fcf σε ΕΚΑΤΟΜΜΥΡΙΑ / Millions (π.χ. 61000 για 61B, 450 για 450M).
{
  "name": "Πλήρες όνομα εταιρείας",
  "currency": "USD ή EUR ή GBP ή CHF",
  "price": 135.0,
  "revGrowth": 22.5,
  "grossMargin": 55.0,
  "opMargin": 28.0,
  "roic": 24.0,
  "ocf": 12000,
  "capex": 2500,
  "fcf": 9500,
  "capexOcfRatio": 20.8,
  "netDebtEbitda": 0.5,
  "currentRatio": 2.1,
  "interestCov": 18.0,
  "dilution": 0.5,
  "forwardPe": 24.0,
  "psgRatio": 1.1,
  "cashRunway": 24,
  "aiComment": "Αυστηρή, αντικειμενική επενδυτική κριτική 4-5 προτάσεων στα Ελληνικά. Εστίασε στη μετατροπή κερδών σε FCF, την πειθαρχία CapEx, το χρέος και τυχόν αντιφάσεις."
}`;

  const rawText = await callGeminiEndpoint(prompt, apiKey);
  const fenced = rawText.match(/```json\s*([\s\S]*?)```/);
  const loose = rawText.match(/\{[\s\S]*\}/);
  const jsonStr = fenced ? fenced[1] : (loose ? loose[0] : null);
  if (!jsonStr) throw new Error("Δεν βρέθηκαν δομημένα οικονομικά στοιχεία. Δοκίμασε με το ticker (π.χ. NVDA).");

  const data = JSON.parse(jsonStr);

  FUND_KEYS.forEach(k => {
    const n = parseFloat(data[k]);
    data[k] = Number.isFinite(n) ? n : null;
  });
  if (isNum(data.price) === false) data.price = parseFloat(data.price) || 0;

  // Ποσοστά σε δεκαδική μορφή (0.75 αντί για 75)
  if (isNum(data.grossMargin) && data.grossMargin > 0 && data.grossMargin < 1) {
    ["revGrowth", "grossMargin", "opMargin", "roic", "capexOcfRatio", "dilution"].forEach(k => {
      if (isNum(data[k])) data[k] = Math.round(data[k] * 10000) / 100;
    });
  }
  // Ποσά σε μονάδες αντί για εκατομμύρια
  CASH_KEYS.forEach(k => {
    if (isNum(data[k]) && Math.abs(data[k]) >= 1000000) {
      data[k] = Math.round((data[k] / 1000000) * 100) / 100;
    }
  });
  if (isNum(data.capex) && data.capex < 0) data.capex = Math.abs(data.capex);

  try {
    localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data }));
  } catch (e) {}
  return data;
}

/* ------------------------------------------------------------------ */
/* Κύρια ροή: data.json πρώτα, AI μόνο ως fallback / σχολιασμός       */
/* ------------------------------------------------------------------ */

async function analyzeTicker(ticker, apiKey) {
  let md = null;
  let loadError = null;
  try {
    md = await loadMarketData(true);
  } catch (e) {
    loadError = e;
    console.warn("data.json δεν φορτώθηκε:", e);
  }

  const verified = getVerifiedFundamentals(md, ticker);

  // 1) Επαληθευμένα δεδομένα yfinance
  if (verified) {
    const { entry, f, meta } = verified;
    const result = {
      ticker,
      name: entry.name || ticker,
      currency: entry.currency || "USD",
      price: entry.price,
      source: "yfinance",
      asOf: meta.as_of || null,
      syncedAt: md.updated_at || null,
      finCurrency: meta.financial_currency || entry.currency || "USD",
      revBasis: meta.rev_growth_basis || null,
      revPeriod: meta.rev_growth_period_end || null,
      stale: !!meta.stale,
      edited: false,
      aiComment: ""
    };
    FUND_KEYS.forEach(k => { result[k] = isNum(f[k]) ? f[k] : null; });
    result.aiComment = await getVerifiedComment(result, apiKey);
    return result;
  }

  // 2) Εκτός data.json
  const note = loadError
    ? "το data.json δεν φορτώθηκε"
    : (md && md.stocks && md.stocks[ticker]
      ? "το data.json έχει το ticker αλλά χωρίς fundamentals (δες τα logs του GitHub Action)"
      : "το ticker δεν υπάρχει στο data.json");

  // 2α) Χωρίς Gemini key: κενό πρότυπο για χειροκίνητη συμπλήρωση
  if (!apiKey) {
    const manual = {
      ticker, name: ticker, currency: "USD", price: 0,
      source: "manual", note, edited: false,
      aiComment: `Δεν υπάρχουν επαληθευμένα δεδομένα (${note}) και δεν έχει οριστεί Gemini API Key. Συμπλήρωσε τα πεδία χειροκίνητα και πάτα Επανυπολογισμός.`
    };
    FUND_KEYS.forEach(k => { manual[k] = null; });
    return manual;
  }

  // 2β) Εκτίμηση AI (όχι επαληθευμένη)
  const est = await estimateWithGemini(ticker, apiKey);
  return { ticker, ...est, source: "ai", note, edited: false };
}

async function compareStocksWithGemini(tickerA, metricsA, tickerB, apiKey) {
  let bText = "(δεν υπάρχουν διαθέσιμα δεδομένα· χρησιμοποίησε μόνο ποιοτικές γνώσεις και δήλωσε την αβεβαιότητα)";
  try {
    const md = await loadMarketData();
    const v = getVerifiedFundamentals(md, normalizeTicker(tickerB));
    if (v) bText = `(επαληθευμένα yfinance δεδομένα: ${JSON.stringify(metricsOnly(v.f))})`;
  } catch (e) {}

  const prompt = `Σύγκρινε 1-προς-1 την εταιρεία ${tickerA} (δεδομένα: ${JSON.stringify(metricsOnly(metricsA))}) με την ${tickerB} ${bText}.
Γράψε 4 σύντομες, περιεκτικές προτάσεις στα Ελληνικά συγκρίνοντας ROIC, FCF conversion (CapEx/OCF), ισολογισμό και αποτίμηση, καταλήγοντας ποια υπερτερεί ποιοτικά. Μην εφεύρεις νούμερα που δεν σου δόθηκαν.`;

  return await callGeminiEndpoint(prompt, apiKey, { temperature: 0.3 });
}
