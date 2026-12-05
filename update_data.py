import json
import math
import os
import time
from datetime import datetime, timezone
import numpy as np
import pandas as pd
import yfinance as yf

DEFAULT_TICKERS = ["NVDA", "GOOGL", "BRK.B", "RR.L", "NEE", "ABBN.SW", "JNJ", "RKLB"]

# Οι 15 δείκτες του Screener (ίδια κλειδιά με το screener.js)
FUND_KEYS = [
    "revGrowth", "grossMargin", "opMargin", "roic", "ocf", "capex", "fcf",
    "capexOcfRatio", "netDebtEbitda", "currentRatio", "interestCov",
    "dilution", "forwardPe", "psgRatio", "cashRunway",
]


def to_yf_symbol(ticker: str) -> str:
    # Μετατροπή μόνο αμερικανικών share classes (.A, .B, .C -> -A, -B, -C),
    # ώστε να μην αλλοιώνονται χρηματιστήρια 1 γράμματος όπως το Λονδίνο (RR.L)
    parts = ticker.split(".")
    if len(parts) == 2 and parts[1] in ("A", "B", "C"):
        return f"{parts[0]}-{parts[1]}"
    return ticker

def load_json(path: str, fallback: dict) -> dict:
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return fallback

def get_tracked_tickers(existing_data: dict) -> list:
    tickers = set(DEFAULT_TICKERS)
    tickers.update(existing_data.get("stocks", {}).keys())
    portfolio = load_json("portfolio.json", {})
    for pos in portfolio.get("positions", []):
        if pos.get("ticker"):
            tickers.add(pos["ticker"].upper())
    for w in portfolio.get("watchlists", []):
        if w.get("ticker"):
            tickers.add(w["ticker"].upper())
    return sorted(tickers)

def fetch_fx_rates() -> dict:
    rates = {"EUR": 1.0, "USD": 1.08, "GBP": 0.85, "CHF": 0.94}
    pairs = {"USD": "EURUSD=X", "GBP": "EURGBP=X", "CHF": "EURCHF=X"}
    for curr, sym in pairs.items():
        try:
            hist = yf.Ticker(sym).history(period="5d")
            if not hist.empty:
                rates[curr] = round(float(hist["Close"].dropna().iloc[-1]), 5)
        except Exception:
            pass
    return rates

def calc_period_return(series: pd.Series, days: int) -> float:
    if len(series) < 2:
        return 0.0
    idx = max(0, len(series) - 1 - days)
    start_val = float(series.iloc[idx])
    end_val = float(series.iloc[-1])
    return round(((end_val / start_val) - 1.0) * 100.0, 2) if start_val else 0.0

def calc_ytd_return(series: pd.Series) -> float:
    if len(series) < 2:
        return 0.0
    current_year = series.index[-1].year
    ytd_series = series[series.index.year == current_year]
    if len(ytd_series) < 2:
        return 0.0
    start_val = float(ytd_series.iloc[0])
    end_val = float(ytd_series.iloc[-1])
    return round(((end_val / start_val) - 1.0) * 100.0, 2) if start_val else 0.0


# ---------------------------------------------------------------------------
# FUNDAMENTALS (15 TTM δείκτες από τις οικονομικές καταστάσεις του yfinance)
# ---------------------------------------------------------------------------

def _num(x):
    """float ή None (NaN / inf / μη αριθμητικό -> None)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None

def _rnd(x, nd=2):
    v = _num(x)
    return None if v is None else round(v, nd)

def _div(a, b):
    if a is None or b is None or b == 0:
        return None
    return a / b

def _series(df, *labels):
    """Γραμμή του statement ως Series, νεότερο -> παλαιότερο (NaN διατηρούνται)."""
    if df is None or getattr(df, "empty", True):
        return None
    for lab in labels:
        if lab in df.index:
            row = df.loc[lab]
            if isinstance(row, pd.DataFrame):
                row = row.iloc[0]
            s = pd.to_numeric(row, errors="coerce")
            try:
                s = s.sort_index(ascending=False)
            except Exception:
                pass
            return s
    return None

def _ttm(s):
    """Άθροισμα των 4 πιο πρόσφατων τριμήνων (None αν λείπει έστω ένα)."""
    if s is None or len(s) < 4:
        return None
    last4 = s.iloc[:4]
    if last4.isna().any():
        return None
    return float(last4.sum())

def _latest(s):
    if s is None:
        return None
    s = s.dropna()
    return float(s.iloc[0]) if len(s) else None

def _yoy(s, lag):
    """Μεταβολή % της πιο πρόσφατης τιμής έναντι της τιμής `lag` περιόδους πριν."""
    if s is None or len(s) <= lag:
        return None
    a, b = _num(s.iloc[0]), _num(s.iloc[lag])
    if a is None or b is None or b == 0:
        return None
    return (a / b - 1.0) * 100.0


def _fmt_date(idx):
    return idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)


def extract_fundamentals(tk, info: dict):
    """Επιστρέφει (fundamentals, meta).
    - ποσοστά σε κλίμακα 0-100
    - ocf / capex / fcf / cashRunway σε ΕΚΑΤΟΜΜΥΡΙΑ (GBp -> GBP διορθώνεται)
    - ό,τι δεν υπολογίζεται -> None (ΠΟΤΕ 0), και καταγράφεται στο meta["missing"]
    """

    def load(attr):
        try:
            df = getattr(tk, attr)
            return df if isinstance(df, pd.DataFrame) and not df.empty else None
        except Exception as e:
            print(f"  ! {attr}: {e}")
            return None

    q_inc = load("quarterly_income_stmt")
    q_cf = load("quarterly_cashflow")
    q_bs = load("quarterly_balance_sheet")
    a_inc = load("income_stmt")
    a_cf = load("cashflow")
    a_bs = load("balance_sheet")

    fin_cur = info.get("financialCurrency") or info.get("currency") or "USD"
    pence = fin_cur in ("GBp", "GBX")
    to_m = 1e-6 * (0.01 if pence else 1.0)   # μονάδες -> εκατομμύρια (GBp -> GBP)
    if pence:
        fin_cur = "GBP"

    used_annual = set()

    def ttm(q_df, a_df, *labels):
        v = _ttm(_series(q_df, *labels))
        if v is not None:
            return v
        v = _latest(_series(a_df, *labels))   # π.χ. εταιρείες με εξαμηνιαία αποτελέσματα
        if v is not None:
            used_annual.add(labels[0])
        return v

    def last(q_df, a_df, *labels):
        v = _latest(_series(q_df, *labels))
        return v if v is not None else _latest(_series(a_df, *labels))

    rev = ttm(q_inc, a_inc, "Total Revenue", "Operating Revenue")
    gp = ttm(q_inc, a_inc, "Gross Profit")
    opi = ttm(q_inc, a_inc, "Operating Income", "EBIT")
    ebitda = ttm(q_inc, a_inc, "EBITDA", "Normalized EBITDA")
    da = ttm(q_inc, a_inc, "Reconciled Depreciation")
    intexp = ttm(q_inc, a_inc, "Interest Expense", "Interest Expense Non Operating")
    tax = ttm(q_inc, a_inc, "Tax Provision")
    pti = ttm(q_inc, a_inc, "Pretax Income")

    ocf_v = ttm(q_cf, a_cf, "Operating Cash Flow", "Cash Flow From Continuing Operating Activities")
    capex_v = ttm(q_cf, a_cf, "Capital Expenditure", "Purchase Of PPE")
    fcf_row = ttm(q_cf, a_cf, "Free Cash Flow")
    if capex_v is not None:
        capex_v = abs(capex_v)
    elif ocf_v is not None and fcf_row is not None:
        capex_v = abs(ocf_v - fcf_row)
    fcf_v = (ocf_v - capex_v) if (ocf_v is not None and capex_v is not None) else fcf_row

    debt = last(q_bs, a_bs, "Total Debt")
    cash = last(q_bs, a_bs, "Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents")
    net_debt_row = last(q_bs, a_bs, "Net Debt")
    cur_assets = last(q_bs, a_bs, "Current Assets")
    cur_liab = last(q_bs, a_bs, "Current Liabilities")
    equity = last(q_bs, a_bs, "Stockholders Equity", "Common Stock Equity")
    invested = last(q_bs, a_bs, "Invested Capital")

    f = {k: None for k in FUND_KEYS}
    basis = {}

    def calc(key, fn, nd=2):
        try:
            f[key] = _rnd(fn(), nd)
        except Exception as e:
            print(f"  ! {key}: {e}")

    # --- Ανάπτυξη εσόδων (%) ---
    def rev_growth():
        s = _series(q_inc, "Total Revenue", "Operating Revenue")
        # 1) TTM έναντι προηγούμενου TTM (όταν υπάρχουν 8 τρίμηνα — σπάνιο στο yfinance)
        if s is not None and len(s) >= 8 and not s.iloc[:8].isna().any():
            basis["revGrowth"] = "ttm_yoy"
            basis["revGrowthDate"] = _fmt_date(s.index[0])
            return (float(s.iloc[:4].sum()) / float(s.iloc[4:8].sum()) - 1.0) * 100.0
        # 2) Πλήρης οικονομική χρήση (FY) έναντι της προηγούμενης — όχι ένα μεμονωμένο τρίμηνο
        a = _series(a_inc, "Total Revenue", "Operating Revenue")
        if a is not None:
            a = a.dropna()
            g = _yoy(a, 1)
            if g is not None:
                basis["revGrowth"] = "annual_yoy"
                basis["revGrowthDate"] = _fmt_date(a.index[0])
                return g
        # 3) Έσχατη λύση: τελευταίο τρίμηνο (χαμηλή αξιοπιστία — σημαίνεται στο UI)
        g = _yoy(s, 4)
        if g is not None:
            basis["revGrowth"] = "latest_quarter_yoy"
            basis["revGrowthDate"] = _fmt_date(s.index[0])
            return g
        v = _num(info.get("revenueGrowth"))
        if v is not None:
            basis["revGrowth"] = "yahoo_info"
            return v * 100.0
        return None

    calc("revGrowth", rev_growth)
    calc("grossMargin", lambda: _div(gp, rev) * 100.0 if _div(gp, rev) is not None else None)
    calc("opMargin", lambda: _div(opi, rev) * 100.0 if _div(opi, rev) is not None else None)

    # --- ROIC = NOPAT (TTM) / Invested Capital (Yahoo: Debt + Equity) ---
    def roic():
        if opi is None:
            return None
        t = _div(tax, pti)
        if t is None or not (0.0 <= t <= 0.40):
            t = 0.21
        ic = invested
        if ic is None or ic <= 0:
            ic = (debt + equity) if (debt is not None and equity is not None) else None
        if ic is None or ic <= 0:
            return None
        return opi * (1.0 - t) / ic * 100.0

    calc("roic", roic)

    # --- Ταμειακές ροές (εκατομμύρια) ---
    calc("ocf", lambda: ocf_v * to_m if ocf_v is not None else None, 1)
    calc("capex", lambda: capex_v * to_m if capex_v is not None else None, 1)
    calc("fcf", lambda: fcf_v * to_m if fcf_v is not None else None, 1)

    def capex_ocf():
        if ocf_v is None or capex_v is None:
            return None
        if ocf_v <= 0:
            return 999.0 if capex_v > 0 else None
        return capex_v / ocf_v * 100.0

    calc("capexOcfRatio", capex_ocf, 1)

    # --- Μόχλευση / ρευστότητα ---
    def nd_ebitda():
        nd = (debt - cash) if (debt is not None and cash is not None) else net_debt_row
        if nd is None:
            return None
        e = ebitda
        if e is None and opi is not None and da is not None:
            e = opi + da
        if e is None:
            return None
        if e > 0:
            return nd / e
        return 0.0 if nd <= 0 else 99.0

    calc("netDebtEbitda", nd_ebitda)
    calc("currentRatio", lambda: _div(cur_assets, cur_liab))

    def int_cov():
        if opi is None or intexp is None or intexp == 0:
            return None
        return opi / abs(intexp)

    calc("interestCov", int_cov, 1)

    # --- Dilution (% YoY στον αριθμό μετοχών) ---
    def dilution():
        d = _yoy(_series(q_inc, "Diluted Average Shares", "Basic Average Shares"), 4)
        if d is None:
            d = _yoy(_series(a_inc, "Diluted Average Shares", "Basic Average Shares"), 1)
        if d is None:
            d = _yoy(_series(q_bs, "Ordinary Shares Number", "Share Issued"), 4)
        if d is not None and abs(d) > 40:
            print(f"  ! dilution {d:.1f}% αγνοείται (πιθανό split)")
            return None
        return d

    calc("dilution", dilution)

    # --- Αποτίμηση ---
    def fwd_pe():
        v = _num(info.get("forwardPE"))
        return v if (v is not None and v > 0) else None

    calc("forwardPe", fwd_pe, 1)

    def psg():
        ps = _num(info.get("priceToSalesTrailing12Months"))
        g = f["revGrowth"]
        if ps is None or g is None or g <= 0:
            return None
        return ps / g

    calc("psgRatio", psg)

    # --- Cash runway (μήνες) — μόνο όταν υπάρχει καύση μετρητών ---
    def runway():
        fcf_m = f["fcf"]
        if fcf_m is None or fcf_m >= 0 or cash is None:
            return None
        return (cash * to_m) / (-fcf_m / 12.0)

    calc("cashRunway", runway, 1)

    ref = _series(q_inc, "Total Revenue", "Operating Revenue")
    if ref is None:
        ref = _series(a_inc, "Total Revenue", "Operating Revenue")
    as_of = None
    if ref is not None:
        d = ref.dropna()
        if len(d):
            idx = d.index[0]
            as_of = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)

    meta = {
        "as_of": as_of,
        "financial_currency": fin_cur,
        "rev_growth_basis": basis.get("revGrowth"),
        "rev_growth_period_end": basis.get("revGrowthDate"),
        "annual_fallback": sorted(used_annual),
        "missing": [k for k in FUND_KEYS if f[k] is None],
    }
    return f, meta


def main():
    existing = load_json("data.json", {"stocks": {}, "snapshots": []})
    fx = fetch_fx_rates()
    tickers = get_tracked_tickers(existing)

    sp_hist = yf.Ticker("^GSPC").history(period="1y")["Close"].dropna()
    sp_returns = sp_hist.pct_change().dropna()
    sp_perf = {
        "1M": calc_period_return(sp_hist, 21),
        "3M": calc_period_return(sp_hist, 63),
        "YTD": calc_ytd_return(sp_hist),
        "1Y": calc_period_return(sp_hist, 250),
    }

    stocks_out = {}
    today_prices_eur = {}

    for i, raw_ticker in enumerate(tickers):
        if i:
            time.sleep(1.0)  # ηπιότερο rate-limit στο Yahoo
        yf_sym = to_yf_symbol(raw_ticker)
        try:
            tk = yf.Ticker(yf_sym)
            hist = tk.history(period="1y")
            if hist.empty:
                continue

            close = hist["Close"].dropna()
            info = tk.info or {}
            currency = info.get("currency", "USD")
            price = float(close.iloc[-1])
            prev_price = float(close.iloc[-2]) if len(close) > 1 else price

            # Κανονικοποίηση υποδιαιρέσεων Λονδίνου (GBp -> GBP)
            if currency in ("GBp", "GBX"):
                price /= 100.0
                prev_price /= 100.0
                currency = "GBP"

            day_chg = round(((price / prev_price) - 1.0) * 100.0, 2) if prev_price else 0.0
            stk_ret = close.pct_change().dropna()
            volatility = round(float(stk_ret.std() * np.sqrt(252) * 100.0), 2) if len(stk_ret) > 10 else 15.0

            # Υπολογισμός Beta έναντι S&P 500
            aligned = pd.concat([stk_ret, sp_returns], axis=1).dropna()
            if len(aligned) > 20 and aligned.iloc[:, 1].var() > 0:
                beta = round(float(aligned.cov().iloc[0, 1] / aligned.iloc[:, 1].var()), 2)
            else:
                beta = round(float(info.get("beta") or 1.0), 2)

            # Επόμενα Earnings
            earnings_days = None
            try:
                cal = tk.calendar
                if isinstance(cal, dict) and cal.get("Earnings Date"):
                    ed = pd.to_datetime(cal["Earnings Date"][0]).tz_localize(None)
                    diff = (ed - datetime.now()).days
                    if 0 <= diff <= 30:
                        earnings_days = int(diff)
            except Exception:
                pass

            # Τίτλος είδησης μόνο αν η κίνηση ξεπερνά το ±4%
            alert_news = ""
            if abs(day_chg) >= 4.0:
                try:
                    news_list = tk.news or []
                    if news_list:
                        content = news_list[0].get("content") or news_list[0]
                        alert_news = content.get("title", "")
                except Exception:
                    pass

            # Θεμελιώδη (15 TTM δείκτες)
            fundamentals, fmeta = None, None
            try:
                fundamentals, fmeta = extract_fundamentals(tk, info)
            except Exception as e:
                print(f"  ! extract_fundamentals {raw_ticker}: {e}")
            ok = sum(v is not None for v in (fundamentals or {}).values())
            miss = ", ".join(fmeta["missing"]) if fmeta else "όλα"
            print(f"{raw_ticker}: fundamentals {ok}/{len(FUND_KEYS)}" + (f" — λείπουν: {miss}" if ok < len(FUND_KEYS) else ""))

            old = existing.get("stocks", {}).get(raw_ticker, {})
            if ok < 6:
                # Αποτυχημένος υπολογισμός: κράτα τα προηγούμενα (σημαίνονται ως stale)
                if old.get("fundamentals"):
                    fundamentals = old["fundamentals"]
                    fmeta = {**(old.get("fundamentals_meta") or {}), "stale": True}
                else:
                    fundamentals, fmeta = None, None

            rate = fx.get(currency, 1.0)
            price_eur = round(price / rate, 4)
            today_prices_eur[raw_ticker] = price_eur

            stocks_out[raw_ticker] = {
                "name": info.get("shortName") or raw_ticker,
                "currency": currency,
                "price": round(price, 2),
                "price_eur": price_eur,
                "day_chg": day_chg,
                "beta": beta,
                "volatility": volatility,
                "earnings_days": earnings_days,
                "alert_news": alert_news,
                "returns": {
                    "1M": calc_period_return(close, 21),
                    "3M": calc_period_return(close, 63),
                    "YTD": calc_ytd_return(close),
                    "1Y": calc_period_return(close, 250),
                },
                "fundamentals": fundamentals,
                "fundamentals_meta": fmeta,
            }
        except Exception as e:
            if raw_ticker in existing.get("stocks", {}):
                stocks_out[raw_ticker] = existing["stocks"][raw_ticker]
            print(f"Skip {raw_ticker}: {e}")

    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    snapshots = [s for s in existing.get("snapshots", []) if s.get("date") != today_str]
    snapshots.append({
        "date": today_str,
        "prices_eur": today_prices_eur,
        "sp500": float(sp_hist.iloc[-1]) if not sp_hist.empty else 0.0
    })
    snapshots = snapshots[-400:]

    output = {
        "updated_at": datetime.now(timezone.utc).strftime("%d/%m %H:%M UTC"),
        "fx": fx,
        "sp500": sp_perf,
        "stocks": stocks_out,
        "snapshots": snapshots
    }

    with open("data.json", "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

if __name__ == "__main__":
    main()
