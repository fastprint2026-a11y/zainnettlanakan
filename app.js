
// ================== CONFIG & HELPERS ==================
const ENDPOINTS = [
  "https://data-api.binance.vision/api/v3", // CORS-enabled mirror
  "https://api.binance.com/api/v3"          // fallback
];

const state = {
  running: false,
  timer: null,
  lastResults: [],
  chart: null,
  history: JSON.parse(localStorage.getItem("zain_scans") || "[]"),
};

const el = (id) => document.getElementById(id);
function log(msg){
  const box = el("logs");
  const t = new Date().toLocaleTimeString();
  box.textContent += `[${t}] ${msg}\n`;
  box.scrollTop = box.scrollHeight;
}
function setStatus(ok, text){
  el("statusDot").className = `dot ${ok ? "green":"red"}`;
  el("statusText").textContent = text;
}

// Math helpers
const SMA = (arr, len) => arr.length>=len ? arr.slice(-len).reduce((a,b)=>a+b,0)/len : null;
function EMA(values, period){
  if(values.length < period) return null;
  const k = 2/(period+1);
  let ema = values.slice(0, period).reduce((a,b)=>a+b,0)/period;
  for(let i=period;i<values.length;i++){ ema = values[i]*k + ema*(1-k); }
  return ema;
}
function RSI(values, period=14){
  if(values.length < period+1) return null;
  let gains=0, losses=0;
  for(let i=1;i<=period;i++){
    const diff = values[i]-values[i-1];
    if(diff>=0) gains += diff; else losses += -diff;
  }
  gains/=period; losses/=period;
  let rs = losses===0 ? 100 : gains/losses;
  let rsi = 100 - (100/(1+rs));
  for(let i=period+1;i<values.length;i++){
    const diff = values[i]-values[i-1];
    const gain = diff>0?diff:0;
    const loss = diff<0?-diff:0;
    gains = (gains*(period-1)+gain)/period;
    losses = (losses*(period-1)+loss)/period;
    rs = losses===0 ? 100 : gains/losses;
    rsi = 100 - (100/(1+rs));
  }
  return rsi;
}
function STD(values){
  const m = values.reduce((a,b)=>a+b,0)/values.length;
  const v = values.reduce((a,b)=>a+(b-m)*(b-m),0)/values.length;
  return Math.sqrt(v);
}
function ATR(highs, lows, closes, period=14){
  if(closes.length < period+1) return null;
  const trs = [];
  for(let i=1;i<closes.length;i++){
    const tr = Math.max(
      highs[i]-lows[i],
      Math.abs(highs[i]-closes[i-1]),
      Math.abs(lows[i]-closes[i-1])
    );
    trs.push(tr);
  }
  return SMA(trs, period-1);
}

// Robust fetch with anti-HTML guard
async function apiGet(path, params={}){
  const search = new URLSearchParams(params).toString();
  const qs = search ? `${path}?${search}` : path;
  for(const base of ENDPOINTS){
    try{
      const res = await fetch(`${base}${qs}`, {cache:"no-store"});
      if(!res.ok) continue;
      const text = await res.text();
      if(text.trim().startsWith("<")) continue; // guard against HTML error pages
      return JSON.parse(text);
    }catch(e){ continue; }
  }
  throw new Error("Semua endpoint Binance gagal diakses dari browser ini.");
}

// ================== DATA FETCHERS ==================
async function getTopUSDT(n){
  const data = await apiGet("/ticker/24hr");
  return data
    .filter(d => d.symbol.endsWith("USDT"))
    .sort((a,b)=> +b.quoteVolume - +a.quoteVolume)
    .slice(0,n)
    .map(d => ({ symbol:d.symbol, volume:+d.quoteVolume }));
}

async function getKlines(symbol, interval, limit=300){
  return await apiGet("/klines", {symbol, interval, limit});
}

// ================== ANALYTICS ==================
function analyze(symbol, klines, modal, riskPct){
  const closes = klines.map(k => +k[4]);
  const highs = klines.map(k => +k[2]);
  const lows  = klines.map(k => +k[3]);
  const last = closes[closes.length-1];
  const h = Math.max(...closes);
  const l = Math.min(...closes);

  const ma50  = SMA(closes, 50);
  const ma200 = SMA(closes, 200);
  const ema12 = EMA(closes, 12);
  const ema26 = EMA(closes, 26);
  const macdLine = (ema12 && ema26) ? ema12 - ema26 : null;
  const macdSignal = macdLine!==null ? EMA(closes.map((_,i)=>{
    const e12 = EMA(closes.slice(0,i+1), 12);
    const e26 = EMA(closes.slice(0,i+1), 26);
    return (e12&&e26)? e12 - e26 : 0;
  }).filter(x=>x!==undefined), 9) : null;

  const rsi = RSI(closes, 14);
  const mid = SMA(closes, 20);
  const sd = closes.length>=20 ? STD(closes.slice(-20)) : null;
  const bbUpper = mid && sd ? mid + 2*sd : null;
  const bbLower = mid && sd ? mid - 2*sd : null;

  // Fibonacci swing (based on closes range)
  const range = h - l;
  const fib236 = h - 0.236*range;
  const fib382 = h - 0.382*range;
  const fib618 = h - 0.618*range;

  let scoreLong=0, scoreShort=0; const whyLong=[], whyShort=[];
  if(ma50 && ma200){
    if(ma50>ma200){ scoreLong+=2; whyLong.push("MA50 > MA200 (Golden Cross)"); }
    if(ma50<ma200){ scoreShort+=2; whyShort.push("MA50 < MA200 (Death Cross)"); }
  }
  if(ma50 && last>ma50){ scoreLong+=1; whyLong.push("Harga > MA50"); }
  if(ma50 && last<ma50){ scoreShort+=1; whyShort.push("Harga < MA50"); }

  if(rsi!==null){
    if(rsi>55 && rsi<75){ scoreLong+=1; whyLong.push(`RSI ${rsi.toFixed(1)} bullish`); }
    if(rsi<45 && rsi>25){ scoreShort+=1; whyShort.push(`RSI ${rsi.toFixed(1)} bearish`); }
    if(rsi>=75){ whyShort.push("RSI overbought"); }
    if(rsi<=25){ whyLong.push("RSI oversold"); }
  }

  if(macdLine!==null && macdSignal!==null){
    if(macdLine>macdSignal){ scoreLong+=1; whyLong.push("MACD di atas signal"); }
    if(macdLine<macdSignal){ scoreShort+=1; whyShort.push("MACD di bawah signal"); }
  }

  if(bbUpper && bbLower && mid){
    if(last>mid){ scoreLong+=0.5; whyLong.push("Harga > middle BB"); }
    if(last<mid){ scoreShort+=0.5; whyShort.push("Harga < middle BB"); }
  }

  if(last>fib236){ scoreLong+=0.5; whyLong.push(`> Fib 0.236 (${fib236.toFixed(4)})`); }
  if(last<fib618){ scoreShort+=0.5; whyShort.push(`< Fib 0.618 (${fib618.toFixed(4)})`); }

  let signal="NETRAL", reasons=[], score=0;
  if(scoreLong - scoreShort >= 1){ signal="LONG"; reasons=whyLong; score=scoreLong; }
  else if(scoreShort - scoreLong >= 1){ signal="SHORT"; reasons=whyShort; score=scoreShort; }
  else { reasons=["Kondisi mixed / sideways"]; score=Math.max(scoreLong, scoreShort); }

  const atr = ATR(highs, lows, closes, 14) || (last*0.01);
  const sl = signal==="LONG" ? (last-atr) : (signal==="SHORT" ? (last+atr) : last-atr);
  const tp = signal==="LONG" ? (last+3*atr) : (signal==="SHORT" ? (last-3*atr) : last+3*atr);

  const riskAmt = modal * (riskPct/100);
  const stopDistance = Math.abs(last - sl);
  const positionSize = stopDistance>0 ? (riskAmt/stopDistance) : 0;

  const confidence = Math.min(10, Math.round(score*1.6));

  return {
    symbol, last, ma50, ma200, rsi, macdLine, macdSignal,
    bbUpper, bbLower, mid, fib236, fib382, fib618,
    signal, reasons, score:+score.toFixed(2), confidence,
    money: {
      entry:last, sl:+sl.toFixed(6), tp:+tp.toFixed(6),
      rr:"1:3", riskAmt:+riskAmt.toFixed(2), size:+positionSize.toFixed(4)
    }
  };
}

// ================== RENDERING ==================
function renderTable(rows){
  const tbody = el("tbody");
  tbody.innerHTML = "";
  rows.forEach((r,i)=>{
    const tr = document.createElement("tr");
    const badgeClass = r.signal==="LONG" ? "long" : r.signal==="SHORT" ? "short" : "neutral";
    const tvUrl = `https://www.tradingview.com/chart/?symbol=BINANCE:${r.symbol}`;
    tr.innerHTML = `
      <td>${i+1}</td>
      <td style="text-align:left;padding-left:14px;">
        ${r.symbol}
        <a class="btn small tv" href="${tvUrl}" target="_blank" rel="noopener noreferrer">TradingView</a>
      </td>
      <td>${(r.volume/1e6).toFixed(2)}M</td>
      <td>${r.last.toFixed(6)}</td>
      <td><span class="badge ${badgeClass}">${r.signal}</span></td>
      <td>${r.score}</td>
      <td>${r.money.sl}</td>
      <td>${r.money.tp}</td>
      <td><button class="btn small" data-sym="${r.symbol}">Detail</button></td>
    `;
    tbody.appendChild(tr);
  });

  // attach detail handlers
  [...tbody.querySelectorAll("button[data-sym]")].forEach(btn=>{
    btn.addEventListener("click", async (e)=>{
      const sym = e.currentTarget.dataset.sym;
      const row = rows.find(x=>x.symbol===sym);
      showDetails(row);
      await drawChart(sym);
    });
  });
}

function showDetails(r){
  const m = el("detailModal");
  el("modalTitle").textContent = `Detail Analisa — ${r.symbol}`;
  el("modalContent").innerHTML = `
    <div class="kvs">
      <div>
        <b>Sinyal:</b> ${r.signal} &nbsp; <b>Skor:</b> ${r.score} &nbsp; <b>Confidence:</b> ${r.confidence}/10
        <br><b>Harga:</b> ${r.last.toFixed(6)} &nbsp; <b>MA50:</b> ${r.ma50?.toFixed(6) ?? "-"} &nbsp; <b>MA200:</b> ${r.ma200?.toFixed(6) ?? "-"}
        <br><b>RSI(14):</b> ${r.rsi?.toFixed(1) ?? "-"} &nbsp; <b>MACD:</b> ${r.macdLine?.toFixed(6) ?? "-"} / ${r.macdSignal?.toFixed(6) ?? "-"}
        <br><b>BB:</b> L ${r.bbLower?.toFixed(6) ?? "-"} • M ${r.mid?.toFixed(6) ?? "-"} • U ${r.bbUpper?.toFixed(6) ?? "-"}
        <br><b>Fibo:</b> 0.236 ${r.fib236.toFixed(6)} • 0.382 ${r.fib382.toFixed(6)} • 0.618 ${r.fib618.toFixed(6)}
      </div>
      <div>
        <b>Money Management</b><br>
        Entry: ${r.money.entry.toFixed(6)}<br>
        SL: ${r.money.sl} • TP: ${r.money.tp} • RR: ${r.money.rr}<br>
        Risk per trade: ${r.money.riskAmt} USDT<br>
        Perkiraan size: ${r.money.size} unit ${r.symbol.replace("USDT","")}
      </div>
    </div>
    <div style="margin-top:10px">
      <b>Alasan sinyal:</b>
      <ul>${r.reasons.map(s=>`<li>${s}</li>`).join("")}</ul>
    </div>
  `;
  el("closeModal").onclick = ()=> m.close();
  m.showModal();
}

async function drawChart(symbol){
  const tf = el("timeframe").value;
  const kl = await getKlines(symbol, tf, 200);
  const ohlc = kl.map(k=>({x:new Date(k[0]), o:+k[1], h:+k[2], l:+k[3], c:+k[4]}));

  const ctx = el("chart").getContext("2d");
  if(state.chart) state.chart.destroy();

  // MAs for overlay
  const closes = kl.map(k=>+k[4]);
  const ma50series = kl.map((k,i)=>({x:new Date(k[0]), y: i<49? null : (closes.slice(i-49,i+1).reduce((a,b)=>a+b,0)/50)}));
  const ma200series = kl.map((k,i)=>({x:new Date(k[0]), y: i<199? null : (closes.slice(i-199,i+1).reduce((a,b)=>a+b,0)/200)}));

  state.chart = new Chart(ctx, {
    type: 'candlestick',
    data: {
      datasets: [
        {label: symbol, data: ohlc},
        {label: 'MA50', type:'line', parsing:{xAxisKey:'x',yAxisKey:'y'}, data: ma50series, borderColor:'#3fb950', borderWidth:1, pointRadius:0},
        {label: 'MA200', type:'line', parsing:{xAxisKey:'x',yAxisKey:'y'}, data: ma200series, borderColor:'#f85149', borderWidth:1, pointRadius:0},
      ]
    },
    options: {
      responsive:true,
      plugins:{ legend:{labels:{color:"#c9d1d9"}}},
      scales:{
        x:{ ticks:{color:"#8b949e"}},
        y:{ ticks:{color:"#8b949e"}}
      }
    }
  });
  el("chartNote").textContent = "";
}

// ================== MAIN SCAN LOOP ==================
async function scanOnce(){
  setStatus(true, "Scanning...");
  const tf = el("timeframe").value;
  const topN = +el("topN").value;
  const modal = +el("modal").value;
  const riskPct = +el("risk").value;
  const sortBy = el("sortBy").value;

  try{
    log("Ambil top USDT by volume...");
    const pairs = await getTopUSDT(topN);
    log(`Dapat ${pairs.length} pair.`);

    // fetch klines with simple concurrency
    const batchSize = 6;
    let results = [];
    for(let i=0;i<pairs.length;i+=batchSize){
      const batch = pairs.slice(i, i+batchSize);
      const datas = await Promise.all(batch.map(p => getKlines(p.symbol, tf, 300).catch(()=>null)));
      datas.forEach((kl, idx)=>{
        const p = batch[idx];
        if(!kl || !Array.isArray(kl) || kl.length<210){ log(`Skip ${p.symbol} (data kurang)`); return; }
        const res = analyze(p.symbol, kl, modal, riskPct);
        res.volume = p.volume;
        results.push(res);
        log(`Analisa ${p.symbol} → ${res.signal} (score ${res.score})`);
      });
    }

    // sorting
    const sorters = {
      score: (a,b)=> b.score - a.score,
      price: (a,b)=> b.last - a.last,
      volume:(a,b)=> b.volume - a.volume
    };
    results.sort(sorters[sortBy] || sorters.volume);

    // ensure BTCUSDT at top
    const btcIdx = results.findIndex(r=>r.symbol==="BTCUSDT");
    if(btcIdx>0){
      const btc = results.splice(btcIdx,1)[0];
      results.unshift(btc);
    }

    state.lastResults = results;
    renderTable(results);

    // save history
    const item = {time:new Date().toLocaleString(), tf, topN, results: results.slice(0,50)};
    state.history.unshift(item);
    state.history = state.history.slice(0,20);
    localStorage.setItem("zain_scans", JSON.stringify(state.history));
    renderHistory();

    setStatus(true, `Selesai (${results.length} pair)`);
  }catch(err){
    setStatus(false, "Gagal scan");
    log("ERROR: "+err.message);
  }
}

function renderHistory(){
  const ul = el("historyList");
  ul.innerHTML = state.history.map((h,i)=>`<li>#${state.history.length-i} • ${h.time} • TF ${h.tf} • Pair: ${h.results.length}</li>`).join("");
}

// ================== EXPORTS ==================
function exportJSON(){
  const blob = new Blob([JSON.stringify(state.lastResults,null,2)], {type:"application/json"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `scan_${Date.now()}.json`; a.click();
}
function exportCSV(){
  const rows = [["symbol","volume","price","signal","score","confidence","entry","sl","tp","rr"]];
  state.lastResults.forEach(r=>{
    rows.push([r.symbol,r.volume,r.last,r.signal,r.score,r.confidence,r.money.entry,r.money.sl,r.money.tp,r.money.rr]);
  });
  const csv = rows.map(r=>r.join(",")).join("\n");
  const blob = new Blob([csv], {type:"text/csv"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `scan_${Date.now()}.csv`; a.click();
}

// ================== BOOT ==================
document.addEventListener("DOMContentLoaded", ()=>{
  el("year").textContent = new Date().getFullYear();

  el("startBtn").onclick = async ()=>{
    if(state.running) return;
    state.running = true; setStatus(true, "Start");
    log("Mulai scan...");
    await scanOnce();
    const sec = Math.max(10, +el("interval").value);
    state.timer = setInterval(scanOnce, sec*1000);
  };

  el("stopBtn").onclick = ()=>{
    if(state.timer) clearInterval(state.timer);
    state.running = false;
    setStatus(false, "Stopped");
    log("Berhenti.");
  };

  el("exportJsonBtn").onclick = exportJSON;
  el("exportCsvBtn").onclick = exportCSV;
  el("clearHistoryBtn").onclick = ()=>{ state.history=[]; localStorage.removeItem("zain_scans"); renderHistory(); };
  el("downloadHistoryBtn").onclick = ()=>{
    const blob = new Blob([JSON.stringify(state.history,null,2)], {type:"application/json"});
    const a=document.createElement("a"); a.href=URL.createObjectURL(blob);
    a.download="history_scans.json"; a.click();
  };
  el("closeModal").onclick = ()=> el("detailModal").close();
});
