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

function evaluateScreenerVerdict(m) {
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

  const fairValuation = m.forwardPe <= 26 || (m.roic >= 20 && m.forwardPe <= 32);

  if (qualityCore && fairValuation) {
    return { color: "green", title: "Πράσινο — Core Candidate", reason: `ROIC ${m.roic}%, FCF θετικό, CapEx/OCF ${m.capexOcfRatio}% και Forward P/E ${m.forwardPe}x.` };
  }

  if (qualityCore && !fairValuation) {
    return { color: "yellow", title: "Κίτρινο — Quality Watchlist (Ακριβή Αποτίμηση)", reason: `Κορυφαία θεμελιώδη (ROIC ${m.roic}%), αλλά ακριβό Forward P/E (${m.forwardPe}x). Αναμονή για διόρθωση.` };
  }

  const isGrowthWatchlist =
    m.revGrowth >= 15 &&
    m.grossMargin >= 35 &&
    m.netDebtEbitda <= 2.0 &&
    m.dilution <= 5;

  if (isGrowthWatchlist) {
    return { color: "yellow", title: "Κίτρινο — Growth Watchlist", reason: `Ταχεία ανάπτυξη (${m.revGrowth}%) με υγιή ισολογισμό (Net Debt/EBITDA ${m.netDebtEbitda}x).` };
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

async function callGeminiEndpoint(prompt, apiKey) {
  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey.trim()
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }]
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const apiMsg = json.error?.message || `HTTP ${res.status}`;
    throw new Error(`Gemini API (${res.status}): ${apiMsg}`);
  }
  return json.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "";
}

async function analyzeTickerWithGemini(ticker, apiKey) {
  const cacheKey = `scr_cache_v3_${ticker}`;
  const cached = localStorage.getItem(cacheKey);
  if (cached) {
    const parsed = JSON.parse(cached);
    if (Date.now() - parsed.ts < 86400000) return parsed.data;
  }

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
  const fallback = rawText.match(/\{[\s\S]*\}/);
  const jsonStr = fenced ? fenced[1] : (fallback ? fallback[0] : null);
  if (!jsonStr) throw new Error("Δεν βρέθηκαν δομημένα οικονομικά στοιχεία. Δοκίμασε με το ticker (π.χ. NVDA).");

  const data = JSON.parse(jsonStr);

  // Αυτόματη διόρθωση αν επιστραφούν ποσοστά σε δεκαδική μορφή (π.χ. 0.75 αντί για 75)
  if (typeof data.grossMargin === "number" && data.grossMargin > 0 && data.grossMargin < 1) {
    ["revGrowth", "grossMargin", "opMargin", "roic", "capexOcfRatio", "dilution"].forEach(k => {
      if (typeof data[k] === "number") {
        data[k] = Math.round(data[k] * 10000) / 100;
      }
    });
  }

  ["ocf", "capex", "fcf"].forEach(k => {
    if (typeof data[k] === "number" && Math.abs(data[k]) >= 1000000) {
      data[k] = Math.round((data[k] / 1000000) * 100) / 100;
    }
  });
  if (typeof data.capex === "number" && data.capex < 0) {
    data.capex = Math.abs(data.capex);
  }

  localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data }));
  return data;
}

async function compareStocksWithGemini(tickerA, metricsA, tickerB, apiKey) {
  const prompt = `Σύγκρινε 1-προς-1 την εταιρεία ${tickerA} (δεδομένα: ${JSON.stringify(metricsA)}) με την ${tickerB}.
Γράψε 4 σύντομες, περιεκτικές προτάσεις στα Ελληνικά συγκρίνοντας ROIC, FCF conversion (CapEx/OCF), ισολογισμό και αποτίμηση, καταλήγοντας ποια υπερτερεί ποιοτικά.`;

  return await callGeminiEndpoint(prompt, apiKey);
}
