# 台股當沖監控

給台股當沖用的即時看板。觀察清單可以加任何上市、上櫃股票或 ETF（例如 2330、6488、00878），預設是欣興（3037）與國巨（2327），並帶上加權與櫃買。畫面全部是繁體中文，漲為紅、跌為綠。

瀏覽器只負責看盤，不下單。公開報價由 Cloudflare Worker 代理證交所 MIS；部位、建議、警示與逐筆是你自己的監控程式寫進 KV 的 JSON。

網站：<https://jinweihuang20.github.io/twstock-daytrade-monitor/>

## 畫面

- 觀察清單：輸入 4 到 6 碼代號後按加入。每張卡片可以上移、下移或移除。清單存在這台裝置的 localStorage，預設 `[3037, 2327]`。
- 個股卡片：最新價、漲跌幅、五檔與委買委賣力道、VWAP、開高低區間、成交量、當日走勢。名稱來自證交所欄位 `n`。
- 走勢會把狀態裡的 `ticks`、這次瀏覽累積的報價，和最新一筆接在一起，並畫進場、停損、目標、VWAP。沒有 `ticks` 的股票仍會用本次開啟後的報價畫出當日走勢（存在 sessionStorage，跨日會清掉）。
- 狀態 JSON 的 `stocks` 或 `positions` 裡有、但觀察清單沒有的代號仍會顯示，並標「AI追蹤中」，分析不會被清單藏起來。不在 `stocks` 裡的卡片只顯示行情，沒有操作建議徽章。
- 未平倉：每股與每張（1 張 = 1000 股）的未實現損益、離停損與目標的距離。價格離停損 1.5 點以內會閃警示。
- 加權、櫃買、NQ、美元、費半、台積 ADR。
- 警示（新到舊）、今日已平倉與合計損益。
- 台北時間的時段倒數。13:25 是當沖強制回補，五分鐘內與 13:25–13:30 會特別標出來。
- 可選的瀏覽器通知與提示音，預設關閉。

沒有檢視金鑰時，只顯示公開報價，部位與操作建議會隱藏。

交易時段（週一到週五 09:00–13:30，台北時間）每 5 秒抓報價，其餘每 60 秒。狀態每 10 秒。狀態時間超過 2 分鐘會顯示「狀態過期」。國定假日沒有另外排除。

頁尾固定一句：**僅供參考，非投資建議。**

## 本地預覽

```bash
npm install
npm run dev
```

打開 <http://localhost:5173/twstock-daytrade-monitor/?mock=1>

`?mock=1` 不連 Worker，用內建範例畫出完整盤面，方便先看介面。還沒存過清單時，模擬畫面是 3037、2327、2330、00878，再加上狀態裡的 6488（標成 AI追蹤中），一共五檔。加上 `?near=1` 會把欣興現價拉到離停損 1 點，用來確認警示。模擬模式只認得這五個代號。

```bash
npm test
npm run typecheck
npm run build
```

## 部署前端（GitHub Pages）

Pages 已設成 GitHub Actions。推上 `main` 會跑 [`.github/workflows/pages.yml`](.github/workflows/pages.yml)，用 `actions/upload-pages-artifact` 與 `actions/deploy-pages` 發布 `dist/`。Vite 的 base 是 `/twstock-daytrade-monitor/`。

建置時的 Worker 位址來自 repository variable，不是 secret（它會被打進公開網頁）：

1. 打開 GitHub repo → Settings → Secrets and variables → Actions → Variables。
2. 新增 `VITE_API_BASE`，值例：`https://twstock-daytrade-monitor.<帳號>.workers.dev`
3. 不要加結尾斜線，也不要把 `WRITE_KEY` 或 `VIEW_KEY` 放在這裡。
4. 推上 `main`，或在 Actions 手動跑 Deploy GitHub Pages。

變數沒設也沒關係，開站後可以在設定裡貼 API，或用網址帶：

```text
https://jinweihuang20.github.io/twstock-daytrade-monitor/?api=https://你的-worker.workers.dev#k=你的VIEW_KEY
```

API 位址的優先順序是 `?api=`、這台裝置的 localStorage、最後才是 `VITE_API_BASE`。

## 打開看盤頁

```text
https://jinweihuang20.github.io/twstock-daytrade-monitor/#k=你的VIEW_KEY
```

`#k=` 會存進這台裝置，之後同一個瀏覽器不用再帶。也可以在「設定」貼上。金鑰只放在網址 hash 與 localStorage，不會進 git。

`VIEW_KEY` 只用於讀取。寫入用的 `WRITE_KEY` 不可以出現在網頁、網址或這個 repo。

## 部署 Worker

在另一台已登入 Cloudflare 的機器上：

```bash
cd worker
npx wrangler kv namespace create STATUS
```

把印出的 namespace id 換進 [`worker/wrangler.toml`](worker/wrangler.toml) 的 `REPLACE_WITH_KV_NAMESPACE_ID`。

```bash
npx wrangler secret put WRITE_KEY
npx wrangler secret put VIEW_KEY
npx wrangler deploy
```

兩個金鑰請用長隨機字串，不要寫進 `wrangler.toml`、前端或 git。`worker/.dev.vars` 已在 `.gitignore`。

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

### 路由

`GET /quote?ex_ch=tse_2330.tw|otc_6488.tw|tse_t00.tw|otc_o00.tw`

代理 `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=...&json=1&delay=0`。會帶瀏覽器 User-Agent，以及 Referer `https://mis.twse.com.tw/stock/index.jsp`。只接受 `tse_` / `otc_` 後面 4 到 6 碼英數（指數通道 `t00`、`o00` 另外放行）。一次最多約 20 個代號；觀察清單更長時，前端會拆成多批。回應加上 CORS，並在邊緣快取約 3 秒。證交所若回空內容或非 JSON，最多再試 2 次；仍失敗就回乾淨的錯誤 JSON。

加入代號時，前端會各問一次 `tse_<代號>.tw` 和 `otc_<代號>.tw`，留下有名稱或有報價的那邊，並把市場別與名稱記在這台裝置。兩邊都沒有資料時，畫面顯示找不到這檔股票。之後輪詢只打記下來的那個市場，並一律帶上加權 `tse_t00.tw` 與櫃買 `otc_o00.tw`。

`POST /status`

Header 必須是 `Authorization: Bearer <WRITE_KEY>`。JSON 物件存在 KV 的 `status`，並加上伺服器時間 `server_ts`。超過 64KB 會拒絕。

`GET /status?k=<VIEW_KEY>`

金鑰不對回 401。還沒寫入過回 404 與 `{ "ok": false, "error": "not_found" }`。

## 寫入狀態

[`scripts/push_status_example.py`](scripts/push_status_example.py) 用標準庫 `urllib` 送出下面這份範例，並把 `ts` 改成送出當下的台北時間。

```bash
API_BASE=https://你的-worker.workers.dev WRITE_KEY=你的WRITE_KEY python scripts/push_status_example.py
```

## 狀態 JSON

`action` 對應的徽章：

| action | 徽章 |
| --- | --- |
| `long`、`open_long`、`buy` | 做多 |
| `short`、`open_short`、`sell` | 做空 |
| `hold_short` | 續抱空單 |
| `hold_long` | 續抱多單 |
| `no_entry`、`wait` | 不進場 |

`side` 用 `long`（多單）或 `short`（空單）。`qty_lots` 是張數。未實現損益：多單為現價減進場，空單為進場減現價。正數是獲利（紅色）。`ticks` 每一筆是 `[時間, 價格, 累計張數]`，時間用 `HH:MM:SS`。

`macro` 裡 `SOX`、`TSM_ADR` 是漲跌幅（百分比點），`NQ`、`TWD`、`TAIEX`、`OTC` 是價位。`*_chg_pct` 是漲跌幅。

Worker 寫入後會多一個 `server_ts`（UTC）。畫面的資料年齡先看 `ts`，沒有才看 `server_ts`。

```json
{
  "ts": "2026-12-15T12:30:00+08:00",
  "macro": {
    "SOX": -3.07,
    "TSM_ADR": -2.35,
    "NQ": 26367.25,
    "NQ_chg_pct": 0.4,
    "TWD": 33.11,
    "TAIEX": 36001.04,
    "TAIEX_chg_pct": -2.78,
    "OTC": 279.16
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
      "action": "hold_short"
    },
    "2327": {
      "name": "國巨",
      "price": 323.5,
      "vwap": 326.7,
      "advice": "不進場",
      "action": "no_entry"
    }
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
      "note": "跌破 555 後續抱，反彈站上 561 就停損。"
    }
  ],
  "closed_trades": [
    { "code": "3037", "side": "short", "entry": 595, "exit": 582, "pnl_per_share": 13 }
  ],
  "alerts": [
    { "ts": "12:22", "code": "3037", "text": "跌破 555，空單續抱，停損 561，破 555 移 558 看 550" }
  ],
  "ticks": {
    "3037": [["09:58:01", 561.5, 11790], ["10:01:56", 554.5, 12997]]
  }
}
```

個股物件裡除了 `name`、`advice`、`action` 以外都可以省略，畫面會改用公開報價。`2327` 那筆就是這樣。

## 證交所報價欄位

Worker 原樣轉送 `msgArray`。前端用到：

| 欄位 | 意思 |
| --- | --- |
| `c` / `n` | 代號、名稱 |
| `y` | 昨收 |
| `o` / `h` / `l` | 開、高、低 |
| `z` | 成交價。常是 `"-"`，這時改用最佳買價與賣價的中間價 |
| `t` | 成交時間 |
| `v` | 累計成交量（張） |
| `a` / `f` | 賣價 / 賣量，底線分隔，由最佳賣價往外最多五檔 |
| `b` / `g` | 買價 / 買量，由最佳買價往外最多五檔 |

`tse_t00.tw` 是加權指數，`otc_o00.tw` 是櫃買指數。

## 免責

僅供參考，非投資建議。報價與自建狀態都可能延遲、中斷或錯誤。
