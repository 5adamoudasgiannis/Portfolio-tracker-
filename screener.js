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
  // Κόκκινο: Αρνητική/στάσιμη ανάπτυξη με υψηλό χρέος ή κακό OCF
  if (m.ocf < 0 && m.revGrowth < 10) {
    return { color: "red", title: "Κόκκινο — Απόρριψη", reason: "Αρνητικό Operating Cash Flow χωρίς ισχυρή ανάπτυξη." };
  }
  if (m.revGrowth < 5 && (m.netDebtEbitda > 2.5 || m.opMargin < 10)) {
    return { color: "red", title: "Κόκκινο — Απόρριψη", reason: "Χαμηλή ανάπτυξη (<5%) σε συνδυασμό με χρέος ή αδύναμα περιθώρια." };
  }

  // Πράσινο: Ώριμος Πυλώνας (Core Candidate)
  const isGreen =
    m.revGrowth >= 5 &&
    m.grossMargin >= 30 &&
    m.opMargin >= 15 &&
    m.roic >= 12 &&
    m.fcf > 0 &&
    m.capexOcfRatio <= 70 &&
    m.netDebtEbitda <= 2.0 &&
    m.dilution <= 2.5 &&
    (m.forwardPe <= 26 || (m.roic >= 20 && m.forwardPe <= 32));

  if (isGreen) {
    return { color: "green", title: "Πράσινο — Core Candidate", reason: "Ισχυρό FCF, πειθαρχία CapEx, υψηλό ROIC και υγιής ισολογισμός." };
  }

  // Κίτρινο: Καθαρή Ανάπτυξη (Growth Watchlist)
  const isYellow =
    m.revGrowth >= 15 &&
    m.grossMargin >= 35 &&
    m.netDebtEbitda <= 1.5 &&
    m.dilution <= 5;

  if (isYellow) {
    return { color: "yellow", title: "Κίτρινο — Growth Watchlist", reason: "Ταχεία ανάπτυξη (>15%) με καθαρό ισολογισμό χωρίς επικίνδυνη μόχλευση." };
  }

  // Πορτοκαλί: Radar (Ανάπτυξη με μόχλευση ή cash burn)
  const isOrange =
    m.revGrowth >= 12 &&
    m.grossMargin >= 30 &&
    (m.fcf <= 0 || m.capexOcfRatio > 85 || m.netDebtEbitda > 2.5);

  if (isOrange) {
    return { color: "orange", title: "Πορτοκαλί — Radar (Υπό Παρακολούθηση)", reason: "Ισχυρή προοπτική ανόδου (>12%), αλλά απαιτεί παρακολούθηση σε CapEx/FCF ή μόχλευση." };
  }

  return { color: "red", title: "Κόκκινο — Εκτός Κριτηρίων", reason: "Δεν καλύπτει τα όρια αποτίμησης, κερδοφορίας ή ισολογισμού." };
}

async function analyzeTickerWithGemini(ticker, apiKey) {
  const cacheKey = `scr_cache_${ticker}`;
  const cached = localStorage.getItem(cacheKey);
  if (cached) {
    const parsed = JSON.parse(cached);
    if (Date.now() - parsed.ts < 86400000) return parsed.data;
  }

  const prompt = `Αναζήτησε τα πιο πρόσφατα TTM χρηματοοικονομικά στοιχεία για την εισηγμένη εταιρεία "${ticker}".
Επίστρεψε ΑΠΟΚΛΕΙΣΤΙΚΑ ένα JSON block σε μορφή \`\`\`json ... \`\`\` με ακριβώς αυτά τα κλειδιά (αριθμοί μόνο, χωρίς σύμβολα):
{
  "name": "Πλήρες όνομα εταιρείας",
  "currency": "USD ή EUR ή GBP ή CHF",
  "price": 0,
  "revGrowth": 0,
  "grossMargin": 0,
  "opMargin": 0,
  "roic": 0,
  "ocf": 0,
  "capex": 0,
  "fcf": 0,
  "capexOcfRatio": 0,
  "netDebtEbitda": 0,
  "currentRatio": 0,
  "interestCov": 0,
  "dilution": 0,
  "forwardPe": 0,
  "psgRatio": 0,
  "cashRunway": 24,
  "aiComment": "Αυστηρή, αντικειμενική επενδυτική κριτική 4-5 προτάσεων στα Ελληνικά. Εστίασε στη μετατροπή κερδών σε FCF, την πειθαρχία CapEx, το χρέος και τυχόν αντιφάσεις."
}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        thinkingConfig: { thinkingBudget: 4096 }
      }
    })
  });

  if (!res.ok) throw new Error("Σφάλμα επικοινωνίας με Gemini API. Έλεγξε το API Key.");
  const json = await res.json();
  const rawText = json.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "";
  const match = rawText.match(/```json\s*([\s\S]*?)```/);
  if (!match) throw new Error("Δεν βρέθηκαν δομημένα οικονομικά στοιχεία για το ticker.");

  const data = JSON.parse(match[1]);
  localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data }));
  return data;
}

async function compareStocksWithGemini(tickerA, metricsA, tickerB, apiKey) {
  const prompt = `Σύγκρινε 1-προς-1 την εταιρεία ${tickerA} (δεδομένα: ${JSON.stringify(metricsA)}) με την ${tickerB}.
Γράψε 4 σύντομες, περιεκτικές προτάσεις στα Ελληνικά συγκρίνοντας ROIC, FCF conversion (CapEx/OCF), ισολογισμό και αποτίμηση, καταλήγοντας ποια υπερτερεί ποιοτικά.`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { thinkingConfig: { thinkingBudget: 2048 } }
    })
  });
  const json = await res.json();
  return json.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "Αδυναμία σύγκρισης.";
}
