#!/usr/bin/env python3
"""把一份範例狀態 POST 到 Cloudflare Worker。

環境變數：
  API_BASE   Worker 網址，例如 https://twstock-daytrade-monitor.<account>.workers.dev
  WRITE_KEY  與 `wrangler secret put WRITE_KEY` 相同的寫入金鑰

用法：
  API_BASE=https://xxx.workers.dev WRITE_KEY=your-key python scripts/push_status_example.py
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=8))

EXAMPLE = {
    "ts": "2026-12-15T12:30:00+08:00",
    "macro": {
        "SOX": -3.07,
        "TSM_ADR": -2.35,
        "NQ": 26367.25,
        "NQ_chg_pct": 0.4,
        "TWD": 33.11,
        "TAIEX": 36001.04,
        "TAIEX_chg_pct": -2.78,
        "OTC": 279.16,
    },
    "stocks": {
        "3037": {
            "name": "欣興",
            "price": 555.5,
            "vwap": 572.8,
            "open": 599,
            "high": 605,
            "low": 545,
            "prev_close": 605,
            "volume": 22653,
            "bid5_total": 258,
            "ask5_total": 277,
            "advice": "空單@571續抱，停損561，破555移558看550",
            "action": "hold_short",
        },
        "2327": {
            "name": "國巨",
            "price": 323.5,
            "vwap": 326.7,
            "advice": "不進場",
            "action": "no_entry",
        },
    },
    "positions": [
        {
            "code": "3037",
            "side": "short",
            "entry": 571,
            "qty_lots": 1,
            "stop": 561,
            "target": 550,
            "levels": [550, 555, 561],
            "note": "跌破 555 後續抱，反彈站上 561 就停損。",
        }
    ],
    "closed_trades": [
        {"code": "3037", "side": "short", "entry": 595, "exit": 582, "pnl_per_share": 13}
    ],
    "alerts": [
        {
            "ts": "12:22",
            "code": "3037",
            "text": "跌破 555，空單續抱，停損 561，破 555 移 558 看 550",
        },
        {"ts": "10:02", "code": "3037", "text": "跌破 561.5 後續弱，不摸多。"},
    ],
    "ticks": {
        "3037": [["09:58:01", 561.5, 11790], ["10:01:56", 554.5, 12997]],
        "2327": [["09:30:00", 332, 4200], ["11:05:00", 324, 12100]],
    },
}


def main() -> int:
    api = os.environ.get("API_BASE", "").strip().rstrip("/")
    key = os.environ.get("WRITE_KEY", "").strip()
    if not api or not key:
        print("請設定環境變數 API_BASE 與 WRITE_KEY", file=sys.stderr)
        return 1
    payload = dict(EXAMPLE)
    payload["ts"] = datetime.now(TZ).replace(microsecond=0).isoformat()
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(body) > 64 * 1024:
        print("本文超過 64KB", file=sys.stderr)
        return 1
    req = urllib.request.Request(
        api + "/status",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json; charset=utf-8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            print(resp.status, resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        print(err.code, err.read().decode("utf-8", "replace"), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
