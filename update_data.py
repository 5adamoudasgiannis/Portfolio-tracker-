import json
import os
from datetime import datetime, timezone
import numpy as np
import pandas as pd
import yfinance as yf

DEFAULT_TICKERS = ["NVDA", "GOOGL", "BRK.B", "RR.L", "NEE", "ABBN.SW", "JNJ", "RKLB"]

def to_yf_symbol(ticker: str) -> str:
    parts = ticker.split(".")
    if len(parts) == 2 and len(parts[1]) == 1:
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

    for raw_ticker in tickers:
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
