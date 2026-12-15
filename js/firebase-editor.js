/**
 * firebase-editor.js — 美食／交通／飯店／景點／小筆記／航班 編輯器（所有行程頁共用）
 *
 * ┌─────────────────────────────────────────────────────────────┐
 * │  每個行程頁需在載入本檔案「之前」先定義 TRIP_CONFIG：          │
 * │                                                             │
 * │  TRIP_CONFIG.storageKey  → localStorage key 前綴            │
 * │  TRIP_CONFIG.firebase    → { collection: 'trip_xxx' }       │
 * │  TRIP_CONFIG.editorOptions → {                              │
 * │    days:  ['D1','D2','D3','D4','D5','—'],                  │
 * │    areas: ['京都','名古屋','—'],                             │
 * │  }                                                          │
 * │                                                             │
 * │  行程頁 HTML 還需保留：                                       │
 * │  · Firebase CDN <script> 標籤                               │
 * │  · 各頁籤的 HTML 結構（tbody, thead, toolbar 等）            │
 * └─────────────────────────────────────────────────────────────┘
 *
 * 依賴載入順序：
 *   1. Firebase CDN (firebase-app-compat.js + firebase-firestore-compat.js)
 *   2. 行程 HTML 內的 TRIP_CONFIG 定義（含 firebase.collection）
 *   3. 本檔案 firebase-editor.js
 *   4. tracker.js、export.js、tabs.js
 */

/* ══════════════════════════════════════════════════════════════
   OCR Proxy 設定
   ──────────────────────────────────────────────────────────────
   小筆記「上傳圖片由 AI 辨識」功能，改由 Cloudflare Worker 代理呼叫
   Gemini API，Gemini API key 存在 Worker 的環境變數裡，不會出現在
   這份前端程式碼或瀏覽器原始碼中。

   請把下面這個網址換成你自己部署的 Cloudflare Worker 網址
   （部署步驟見 worker.js 檔案開頭的說明註解）。
   ══════════════════════════════════════════════════════════════ */
const OCR_PROXY_URL = 'https://travel-notes-ocr.jiajie8259.workers.dev';

/* ══════════════════════════════════════════════════════════════
   0. Firebase 初始化（共用，只初始化一次）
   ══════════════════════════════════════════════════════════════ */
// firebase-editor.js 不自行初始化 Firebase
// db 由行程 HTML 的 Firebase init script 提供（在本檔案載入之前執行）
// 行程 HTML 需在本檔案前載入 Firebase CDN + 執行 firebase.initializeApp()
// 並宣告 const db = firebase.firestore();

/* ══════════════════════════════════════════════════════════════
   0b. 從 TRIP_CONFIG 取得 editor 設定
   ══════════════════════════════════════════════════════════════ */
function EC() {
  const tc = window.TRIP_CONFIG || {};
  const col = tc.firebase?.collection || tc.storageKey || 'unknown';
  const sk  = tc.storageKey || col;
  const opt = tc.editorOptions || {};
  return {
    col,
    sk,
    days:  opt.days  || ['D1','D2','D3','D4','D5','—'],
    areas: opt.areas || ['—'],
    doc: (name) => (window.db && col) ? window.db.collection(col).doc(name) : null,
    lsKey: (name) => sk + '_' + name,
  };
}

/* ══════════════════════════════════════════════════════════════
   共用工具
   ══════════════════════════════════════════════════════════════ */
function formatTimeRange(val) {
  const digits = val.replace(/\D/g, '');
  if (!digits.length) return val;
  const fmt = s => s.slice(0,2) + ':' + s.slice(2,4);
  if (digits.length === 8) return fmt(digits.slice(0,4)) + '-' + fmt(digits.slice(4,8));
  if (digits.length === 7) return fmt(digits.slice(0,3).padStart(4,'0')) + '-' + fmt(digits.slice(3,7));
  if (digits.length === 6) return fmt((digits.slice(0,2)+'00').slice(0,4)) + '-' + fmt(digits.slice(2,6));
  if (digits.length === 5) return fmt(('0'+digits[0]+'00').slice(0,4)) + '-' + fmt(digits.slice(1,5));
  return fmt(digits.padStart(4,'0'));
}

function setStatus(elId, msg, color) {
  const el = document.getElementById(elId);
  if (el) { el.textContent = msg; el.style.color = color || 'var(--muted)'; }
}

async function pushToFirebase(docRef, data, statusId, lsKey) {
  setStatus(statusId, '💾 儲存中…', '#b8860b');
  try {
    await docRef.set({ ...data, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    try { localStorage.setItem(lsKey, JSON.stringify(data[Object.keys(data)[0]])); } catch(_) {}
    setStatus(statusId, '✓ 已儲存並同步', '#27ae60');
    return true;
  } catch(e) {
    try { localStorage.setItem(lsKey, JSON.stringify(data[Object.keys(data)[0]])); } catch(_) {}
    setStatus(statusId, '⚠ 雲端失敗，已存本機', '#c0392b');
    return false;
  }
}

function savedBtnFeedback(btnId) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  const prev = { text: btn.textContent, color: btn.style.color,
                 bg: btn.style.background, border: btn.style.borderColor };
  btn.textContent = '✓ 已儲存'; btn.style.color = '#27ae60'; btn.style.borderColor = '#27ae60';
  setTimeout(() => {
    btn.textContent = prev.text; btn.style.color = prev.color;
    btn.style.background = prev.bg; btn.style.borderColor = prev.border;
  }, 2000);
}

function dayOrderSort(rows, dayArr) {
  return rows
    .map((r, i) => ({ ...r, _orig: i }))
    .sort((a, b) => {
      if (a._new && !b._new) return 1;
      if (!a._new && b._new) return -1;
      const ai = dayArr.indexOf(a.day) === -1 ? 99 : dayArr.indexOf(a.day);
      const bi = dayArr.indexOf(b.day) === -1 ? 99 : dayArr.indexOf(b.day);
      return ai - bi;
    });
}

/* ══════════════════════════════════════════════════════════════
   1. 美食清單
   ══════════════════════════════════════════════════════════════ */
var foodRows = [];
var foodEditMode = false;
var _foodDragSrcIdx = null, _foodDragSrcDay = null, _foodDragTargetTr = null;
var foodSyncing = false;

const PAY_OPTIONS = ['信用卡','行動支付','只收現金','Suica/ICOCA','不限'];

async function foodLoad() {
  const e = EC();
  const doc = e.doc('food');
  if (!doc) return;
  setStatus('food-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    foodRows = (snap.exists && Array.isArray(snap.data().rows)) ? snap.data().rows : [];
    console.log('[firebase-editor] foodLoad: snap.exists=', snap.exists, 'rows=', foodRows.length);
    setStatus('food-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('food-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('food_rows')); if (s) foodRows = JSON.parse(s); } catch(_) {}
  }
  foodRows.forEach(r => {
    if (r.booked === '□' || !r.booked) r.booked = '不可訂位';
    else if (r.booked === '✅') r.booked = '已訂位';
  });
  foodRender();
}

async function foodPushToFirebase() {
  if (foodSyncing) return; foodSyncing = true;
  const e = EC();
  const doc = e.doc('food');
  if (!doc) { foodSyncing = false; return; }
  await pushToFirebase(doc, { rows: foodRows }, 'food-sync-status', e.lsKey('food_rows'));
  foodSyncing = false;
}

function foodCalcTotal() {
  const sum = foodRows.reduce((s,r) => s+(parseInt(r.priceA)||0)+(parseInt(r.priceB)||0)+(parseInt(r.priceC)||0), 0);
  const el = document.getElementById('food-total');
  if (el) el.textContent = sum > 0 ? sum.toLocaleString() : '—';
}

function foodRender() {
  console.log('[firebase-editor] foodRender called, foodRows.length=', foodRows.length);
  const tbody = document.getElementById('food-tbody');
  if (!tbody) return;
  const e = EC();
  const delCol      = document.getElementById('food-del-col');
  const delColFoot  = document.getElementById('food-del-col-foot');
  const dragCol     = document.getElementById('food-drag-col');
  if (delCol)     delCol.style.display     = foodEditMode ? '' : 'none';
  if (delColFoot) delColFoot.style.display = foodEditMode ? '' : 'none';
  if (dragCol)    dragCol.style.display    = foodEditMode ? '' : 'none';

  if (!foodRows.length) {
    tbody.innerHTML = `<tr><td colspan="15" style="color:var(--muted);font-style:italic;text-align:center;padding:1.5rem;">— 美食清單待補充 —<br><span style="font-size:0.75rem;">點擊右上角「✏ 編輯」按鈕開始新增</span></td></tr>`;
    foodCalcTotal(); return;
  }

  const sorted = dayOrderSort(foodRows, e.days);

  function bookedTag(state) {
    if (state === '已訂位') return `<span style="display:inline-block;background:#d4edda;color:#1a6632;font-size:0.68rem;font-family:'DM Mono',monospace;padding:0.18em 0.55em;border-radius:3px;font-weight:700;white-space:nowrap;">✅ 已訂位</span>`;
    if (state === '可訂位') return `<span style="display:inline-block;background:#fff3cd;color:#856404;font-size:0.68rem;font-family:'DM Mono',monospace;padding:0.18em 0.55em;border-radius:3px;font-weight:700;white-space:nowrap;">📋 可訂位</span>`;
    return `<span style="display:inline-block;background:#f0f0f0;color:#aaa;font-size:0.68rem;font-family:'DM Mono',monospace;padding:0.18em 0.55em;border-radius:3px;white-space:nowrap;">— 不可訂</span>`;
  }

  tbody.innerHTML = sorted.map(r => {
    const i = r._orig;
    const delBtn = foodEditMode
      ? `<td style="text-align:center;padding:0.3rem;"><button onclick="foodDeleteRow(${i})" style="background:none;border:none;cursor:pointer;font-size:1rem;color:#c0392b;padding:0.2rem 0.4rem;" title="刪除">✕</button></td>`
      : '<td style="display:none"></td>';

    if (foodEditMode) {
      const dayOpts = e.days.map(d => `<option value="${d}" ${r.day===d?'selected':''}>${d}</option>`).join('');
      const payOpts = PAY_OPTIONS.map(p => `<option value="${p}" ${r.pay===p?'selected':''}>${p}</option>`).join('');
      const bkOpts  = ['不可訂位','可訂位','已訂位'].map(b => `<option value="${b}" ${r.booked===b?'selected':''}>${b}</option>`).join('');
      const inp = (f, v, ph) => `<input value="${(v||'').replace(/"/g,'&quot;')}" onchange="foodEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="${ph}" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;">`;
      const num = (f, v) => `<input type="number" value="${v||''}" onchange="foodEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="0" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;text-align:right;font-family:'DM Mono',monospace;box-sizing:border-box;">`;
      const sel = (f, opts) => `<select onchange="foodEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" style="width:100%;font-size:0.75rem;border:1px solid #ddd;border-radius:3px;padding:0.15rem;box-sizing:border-box;">${opts}</select>`;
      return `<tr class="${r.booked==='已訂位'?'booked-row':''}" data-idx="${i}" draggable="true" data-day="${r.day||'—'}"
          style="border-bottom:1px solid #f0e8dc;cursor:grab;"
          ondragstart="foodDragStart(event,${i})"
          ondragover="foodDragOver(event)"
          ondrop="foodDrop(event,${i})"
          ondragend="foodDragEnd(event)">
        <td style="padding:0.35rem 0.3rem;text-align:center;color:#bbb;font-size:1rem;cursor:grab;user-select:none;" title="拖拉調整同天內順序">⠿</td>
        <td>${sel('day',dayOpts)}</td>
        <td class="food-name">${inp('name',r.name,'店名')}</td>
        <td class="food-hours">${inp('hours',r.hours,'輸入8碼數字')}</td>
        <td>${sel('pay',payOpts)}</td>
        <td>${sel('booked',bkOpts)}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('menu',r.menu,'https://')}</td>
        <td style="padding:0.35rem 0.4rem;border-left:2px solid #e8d5a0;">${inp('itemA',r.itemA,'餐點名稱')}</td>
        <td class="col-price" style="padding:0.35rem 0.4rem;">${num('priceA',r.priceA)}</td>
        <td style="padding:0.35rem 0.4rem;border-left:2px solid #e8d5a0;">${inp('itemB',r.itemB,'餐點名稱')}</td>
        <td class="col-price" style="padding:0.35rem 0.4rem;">${num('priceB',r.priceB)}</td>
        <td style="padding:0.35rem 0.4rem;border-left:2px solid #e8d5a0;">${inp('itemC',r.itemC,'餐點名稱')}</td>
        <td class="col-price" style="padding:0.35rem 0.4rem;">${num('priceC',r.priceC)}</td>
        <td style="padding:0.35rem 0.4rem;border-left:2px solid #e8d5a0;">${inp('note',r.note,'備註')}</td>
        <td class="col-price total-price" style="font-family:'DM Mono',monospace;">${((parseInt(r.priceA)||0)+(parseInt(r.priceB)||0)+(parseInt(r.priceC)||0))||'—'}</td>
        ${delBtn}</tr>`;
    } else {
      const payTag = {'信用卡':`<span class="pay-tag pay-card">信用卡</span>`,'行動支付':`<span class="pay-tag pay-mobile">行動支付</span>`,'只收現金':`<span class="pay-tag pay-cash" style="color:var(--red);font-weight:700;">🔴 現金</span>`,'Suica/ICOCA':`<span class="pay-tag pay-suica">🃏 ICOCA</span>`}[r.pay] || `<span style="color:var(--muted);font-size:0.75rem;">${r.pay||'—'}</span>`;
      const menuIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>`;
      return `<tr class="${r.booked==='已訂位'?'booked-row':''}">
        <td style="display:none"></td>
        <td style="font-family:'DM Mono',monospace;font-size:0.72rem;color:var(--muted);text-align:center;">${r.day||'—'}</td>
        <td class="food-name">${r.name||''}</td>
        <td class="food-hours">${r.hours||'—'}</td>
        <td>${payTag}</td>
        <td style="text-align:center;">${bookedTag(r.booked)}</td>
        <td style="padding:0.6rem 0.5rem;text-align:center;">${r.menu?`<a href="${r.menu.startsWith('http')?r.menu:'https://'+r.menu}" target="_blank" style="display:inline-flex;align-items:center;color:#c0392b;text-decoration:none;">${menuIconSvg}</a>`:'<span style="color:#ddd;">—</span>'}</td>
        <td>${r.itemA||'—'}</td>
        <td class="col-price" style="padding-right:1rem;">${r.priceA?parseInt(r.priceA).toLocaleString():'—'}</td>
        <td style="border-left:2px solid #f0e8dc;">${r.itemB||'—'}</td>
        <td class="col-price" style="padding-right:1rem;">${r.priceB?parseInt(r.priceB).toLocaleString():'—'}</td>
        <td style="border-left:2px solid #f0e8dc;">${r.itemC||'—'}</td>
        <td class="col-price" style="padding-right:1rem;">${r.priceC?parseInt(r.priceC).toLocaleString():'—'}</td>
        <td style="font-size:0.75rem;color:var(--muted);border-left:2px solid #f0e8dc;">${r.note||''}</td>
        <td class="col-price total-price">${((parseInt(r.priceA)||0)+(parseInt(r.priceB)||0)+(parseInt(r.priceC)||0))>0?((parseInt(r.priceA)||0)+(parseInt(r.priceB)||0)+(parseInt(r.priceC)||0)).toLocaleString():'—'}</td>
        <td style="display:none"></td></tr>`;
    }
  }).join('');
  foodCalcTotal();
}

// 點擊欄位內的 input/select 時，暫時關閉該列的 draggable，避免選字被誤判為拖曳
function foodFieldGuard(e) {
  const tr = e.currentTarget.closest('tr');
  if (!tr) return;
  tr.draggable = false;
  const restore = () => { tr.draggable = true; document.removeEventListener('mouseup', restore); };
  document.addEventListener('mouseup', restore);
}

// 美食拖拉排序
function foodDragStart(e, idx) {
  _foodDragSrcIdx = idx; _foodDragSrcDay = foodRows[idx]?.day || null;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(idx));
  e.currentTarget.style.opacity = '0.45';
}
function foodDragOver(e) {
  e.preventDefault();
  const tr = e.currentTarget;
  const targetIdx = parseInt(tr.dataset.idx);
  const targetDay = foodRows[targetIdx]?.day || null;
  if (targetDay !== _foodDragSrcDay) { e.dataTransfer.dropEffect = 'none'; tr.style.borderTop = ''; return; }
  e.dataTransfer.dropEffect = 'move';
  if (_foodDragTargetTr && _foodDragTargetTr !== tr) _foodDragTargetTr.style.borderTop = '';
  _foodDragTargetTr = tr; tr.style.borderTop = '2.5px solid var(--gold)';
}
function foodDrop(e, targetIdx) {
  e.preventDefault();
  if (_foodDragTargetTr) _foodDragTargetTr.style.borderTop = '';
  if (_foodDragSrcIdx === null || _foodDragSrcIdx === targetIdx) return;
  if ((foodRows[targetIdx]?.day||null) !== _foodDragSrcDay) return;
  const moved = foodRows.splice(_foodDragSrcIdx, 1)[0];
  const newTarget = _foodDragSrcIdx < targetIdx ? targetIdx - 1 : targetIdx;
  foodRows.splice(newTarget, 0, moved);
  _foodDragSrcIdx = null; _foodDragSrcDay = null;
  foodRender(); foodPushToFirebase();
}
function foodDragEnd(e) {
  e.currentTarget.style.opacity = '';
  if (_foodDragTargetTr) { _foodDragTargetTr.style.borderTop = ''; _foodDragTargetTr = null; }
  _foodDragSrcIdx = null; _foodDragSrcDay = null;
}

function foodEdit(idx, field, value) {
  if (!foodRows[idx]) return;
  if (field === 'hours') {
    value = formatTimeRange(value);
    const row = document.querySelector(`#food-tbody tr[data-idx="${idx}"]`);
    if (row) { const hi = row.querySelector('td.food-hours input'); if (hi && hi.value !== value) hi.value = value; }
  }
  foodRows[idx][field] = value;
  const total = (parseInt(foodRows[idx].priceA)||0)+(parseInt(foodRows[idx].priceB)||0)+(parseInt(foodRows[idx].priceC)||0);
  document.querySelectorAll(`#food-tbody tr[data-idx="${idx}"] .total-price`).forEach(c => c.textContent = total > 0 ? total.toLocaleString() : '—');
  foodCalcTotal();
}

function foodAddRow() {
  const e = EC();
  foodRows.push({ day: e.days[0]||'D1', name:'', hours:'', pay:'信用卡', booked:'不可訂位', itemA:'', priceA:'', itemB:'', priceB:'', itemC:'', priceC:'', note:'', menu:'' });
  foodRender();
  document.getElementById('food-tbody')?.lastElementChild?.scrollIntoView({ behavior:'smooth', block:'center' });
}

function foodDeleteRow(idx) {
  if (!confirm(`確定刪除「${foodRows[idx].name||'此列'}」？`)) return;
  foodRows.splice(idx, 1); foodRender();
}

async function foodSave() {
  await foodPushToFirebase();
  savedBtnFeedback('food-edit-btn');
}

async function foodToggleEdit() {
  foodEditMode = !foodEditMode;
  const btn = document.getElementById('food-edit-btn');
  const toolbar = document.getElementById('food-edit-toolbar');
  if (foodEditMode) {
    if (btn) { btn.textContent = '✓ 完成'; btn.style.background = 'var(--ink)'; btn.style.color = '#f0c040'; }
    if (toolbar) toolbar.style.display = 'flex';
  } else {
    await foodPushToFirebase();
    if (btn) { btn.textContent = '✏ 編輯'; btn.style.background = 'transparent'; btn.style.color = 'var(--ink)'; }
    if (toolbar) toolbar.style.display = 'none';
  }
  foodRender();
}

/* ══════════════════════════════════════════════════════════════
   2. 交通清單
   ══════════════════════════════════════════════════════════════ */
var transRows = [];
var transEditMode = false;
var transSyncing = false;
var _transDragSrcIdx = null, _transDragSrcDay = null, _transDragTargetTr = null;

async function transLoad() {
  const e = EC();
  const doc = e.doc('transport');
  if (!doc) return;
  setStatus('trans-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    transRows = (snap.exists && Array.isArray(snap.data().rows)) ? snap.data().rows : [];
    setStatus('trans-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('trans-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('trans_rows')); if (s) transRows = JSON.parse(s); } catch(_) {}
  }
  transRender();
}

async function transPushToFirebase() {
  if (transSyncing) return; transSyncing = true;
  const e = EC();
  const doc = e.doc('transport');
  if (!doc) { transSyncing = false; return; }
  await pushToFirebase(doc, { rows: transRows }, 'trans-sync-status', e.lsKey('trans_rows'));
  transSyncing = false;
}

function transCalcTotal() {
  const sum = transRows.reduce((s,r) => s+(parseInt(r.fare)||0), 0);
  const el = document.getElementById('trans-total');
  if (el) el.textContent = sum > 0 ? sum.toLocaleString() : '—';
}

function transRender() {
  const tbody = document.getElementById('trans-tbody');
  if (!tbody) return;
  const e = EC();
  const delCol      = document.getElementById('trans-del-col');
  const delColFoot  = document.getElementById('trans-del-col-foot');
  const dragCol     = document.getElementById('trans-drag-col');
  if (delCol)     delCol.style.display     = transEditMode ? '' : 'none';
  if (delColFoot) delColFoot.style.display = transEditMode ? '' : 'none';
  if (dragCol)    dragCol.style.display    = transEditMode ? '' : 'none';

  if (!transRows.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="color:var(--muted);font-style:italic;text-align:center;padding:1.5rem;">— 交通資訊待補充 —<br><span style="font-size:0.75rem;">點擊右上角「✏ 編輯」按鈕開始新增</span></td></tr>`;
    transCalcTotal(); return;
  }

  const sorted = dayOrderSort(transRows, e.days);

  tbody.innerHTML = sorted.map(r => {
    const i = r._orig;
    const delBtn = transEditMode
      ? `<td style="text-align:center;padding:0.3rem;"><button onclick="transDeleteRow(${i})" style="background:none;border:none;cursor:pointer;font-size:1rem;color:#c0392b;padding:0.2rem 0.4rem;">✕</button></td>`
      : `<td style="display:none"></td>`;

    if (transEditMode) {
      const dayOpts = e.days.map(d => `<option value="${d}" ${r.day===d?'selected':''}>${d}</option>`).join('');
      const sel = (f, opts) => `<select onchange="transEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" style="width:100%;font-size:0.75rem;border:1px solid #ddd;border-radius:3px;padding:0.15rem;box-sizing:border-box;">${opts}</select>`;
      const inp = (f, v, ph) => `<input value="${(v||'').replace(/"/g,'&quot;')}" onchange="transEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="${ph}" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;">`;
      const num = (f, v) => `<input type="number" value="${v||''}" onchange="transEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="0" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;text-align:right;font-family:'DM Mono',monospace;box-sizing:border-box;">`;
      const time = (f, v) => `<input value="${v||''}" onchange="transEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="輸入4碼數字" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;text-align:center;font-family:'DM Mono',monospace;box-sizing:border-box;">`;
      return `<tr data-idx="${i}" draggable="true" data-day="${r.day||'—'}"
          style="border-bottom:1px solid #f0e8dc;cursor:grab;"
          ondragstart="transDragStart(event,${i})"
          ondragover="transDragOver(event)"
          ondrop="transDrop(event,${i})"
          ondragend="transDragEnd(event)">
        <td style="padding:0.35rem 0.3rem;text-align:center;color:#bbb;font-size:1rem;cursor:grab;user-select:none;" title="拖拉調整同天內順序">⠿</td>
        <td style="padding:0.35rem 0.4rem;">${sel('day',dayOpts)}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('dest',r.dest,'目的地')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('line',r.line,'路線名稱')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('route',r.route,'起站 → 迄站')}</td>
        <td style="padding:0.35rem 0.4rem;">${time('depart',r.depart)}</td>
        <td style="padding:0.35rem 0.4rem;">${time('arrive',r.arrive)}</td>
        <td style="padding:0.35rem 0.4rem;">${num('fare',r.fare)}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('note',r.note,'備註')}</td>
        ${delBtn}</tr>`;
    } else {
      const fmtTime = t => { if (!t) return '—'; const d = t.replace(/\D/g,''); return d.length >= 4 ? d.slice(0,2)+':'+d.slice(2,4) : t; };
      return `<tr style="border-bottom:1px solid #f0e8dc;">
        <td style="display:none"></td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.72rem;color:var(--muted);text-align:center;">${r.day||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-weight:700;">${r.dest||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;">${r.line||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;color:var(--muted);">${r.route||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.8rem;font-weight:700;text-align:center;">${fmtTime(r.depart)}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.8rem;font-weight:700;text-align:center;">${fmtTime(r.arrive)}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.78rem;text-align:center;">${(parseInt(r.fare)||0)>0?(parseInt(r.fare)).toLocaleString():'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.75rem;color:var(--muted);">${r.note||''}</td>
        <td style="display:none"></td></tr>`;
    }
  }).join('');
  transCalcTotal();
}

// 交通拖拉排序（限制同一天內）
function transDragStart(e, idx) {
  _transDragSrcIdx = idx; _transDragSrcDay = transRows[idx]?.day || null;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(idx));
  e.currentTarget.style.opacity = '0.45';
}
function transDragOver(e) {
  e.preventDefault();
  const tr = e.currentTarget;
  const targetIdx = parseInt(tr.dataset.idx);
  const targetDay = transRows[targetIdx]?.day || null;
  if (targetDay !== _transDragSrcDay) { e.dataTransfer.dropEffect = 'none'; tr.style.borderTop = ''; return; }
  e.dataTransfer.dropEffect = 'move';
  if (_transDragTargetTr && _transDragTargetTr !== tr) _transDragTargetTr.style.borderTop = '';
  _transDragTargetTr = tr; tr.style.borderTop = '2.5px solid var(--gold)';
}
function transDrop(e, targetIdx) {
  e.preventDefault();
  if (_transDragTargetTr) _transDragTargetTr.style.borderTop = '';
  if (_transDragSrcIdx === null || _transDragSrcIdx === targetIdx) return;
  if ((transRows[targetIdx]?.day||null) !== _transDragSrcDay) return;
  const moved = transRows.splice(_transDragSrcIdx, 1)[0];
  const newTarget = _transDragSrcIdx < targetIdx ? targetIdx - 1 : targetIdx;
  transRows.splice(newTarget, 0, moved);
  _transDragSrcIdx = null; _transDragSrcDay = null;
  transRender(); transPushToFirebase();
}
function transDragEnd(e) {
  e.currentTarget.style.opacity = '';
  if (_transDragTargetTr) { _transDragTargetTr.style.borderTop = ''; _transDragTargetTr = null; }
  _transDragSrcIdx = null; _transDragSrcDay = null;
}

function transEdit(idx, field, value) {
  if (!transRows[idx]) return;
  if ((field==='depart'||field==='arrive') && value) {
    value = formatTimeRange(value);
    const row = document.querySelector(`#trans-tbody tr[data-idx="${idx}"]`);
    if (row) { const col = field==='depart'?6:7; const inp = row.querySelector(`td:nth-child(${col}) input`); if (inp && inp.value !== value) inp.value = value; }
  }
  transRows[idx][field] = value; transCalcTotal();
}

function transAddRow() {
  const e = EC();
  transRows.push({ day: e.days[0]||'D1', dest:'', line:'', route:'', depart:'', arrive:'', fare:'', note:'' });
  transRender();
  document.getElementById('trans-tbody')?.lastElementChild?.scrollIntoView({ behavior:'smooth', block:'center' });
}

function transDeleteRow(idx) {
  if (!confirm('確定刪除此路線？')) return;
  transRows.splice(idx, 1); transRender();
}

async function transSave() {
  await transPushToFirebase();
  savedBtnFeedback('trans-edit-btn');
}

async function transToggleEdit() {
  transEditMode = !transEditMode;
  const btn = document.getElementById('trans-edit-btn');
  const toolbar = document.getElementById('trans-edit-toolbar');
  if (transEditMode) {
    if (btn) { btn.textContent = '✓ 完成'; btn.style.background = 'var(--ink)'; btn.style.color = '#f0c040'; }
    if (toolbar) toolbar.style.display = 'flex';
  } else {
    await transPushToFirebase();
    if (btn) { btn.textContent = '✏ 編輯'; btn.style.background = 'transparent'; btn.style.color = 'var(--ink)'; }
    if (toolbar) toolbar.style.display = 'none';
  }
  transRender();
}

/* ══════════════════════════════════════════════════════════════
   3. 飯店詢價
   ══════════════════════════════════════════════════════════════ */
var hotelRows = [];
var hotelEditMode = false;
var hotelSyncing = false;
var _jpyRate = null, _jpyRateTime = 0;

async function hotelLoad() {
  const e = EC();
  const doc = e.doc('hotel');
  if (!doc) return;
  setStatus('hotel-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    hotelRows = (snap.exists && Array.isArray(snap.data().rows)) ? snap.data().rows : [];
    setStatus('hotel-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('hotel-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('hotel_rows')); if (s) hotelRows = JSON.parse(s); } catch(_) {}
  }
  hotelRender();
}

async function hotelPushToFirebase() {
  if (hotelSyncing) return; hotelSyncing = true;
  const e = EC();
  const doc = e.doc('hotel');
  if (!doc) { hotelSyncing = false; return; }
  await pushToFirebase(doc, { rows: hotelRows }, 'hotel-sync-status', e.lsKey('hotel_rows'));
  hotelSyncing = false;
}

function hotelCalcTotal() {
  const sel = hotelRows.filter(r => r.selected);
  const sJpy = sel.reduce((s,r) => s+(parseInt(r.cost)||0), 0);
  const sTwd = sel.reduce((s,r) => s+(parseInt(r.twd)||0), 0);
  const j = document.getElementById('hotel-total');
  const t = document.getElementById('hotel-total-twd');
  if (j) j.textContent = sJpy > 0 ? sJpy.toLocaleString() : '—';
  if (t) t.textContent = sTwd > 0 ? 'NT$ ' + sTwd.toLocaleString() : '—';
}

function hotelRender() {
  const tbody = document.getElementById('hotel-tbody');
  if (!tbody) return;
  ['hotel-del-col','hotel-del-col-foot'].forEach(id => {
    const el = document.getElementById(id); if (el) el.style.display = hotelEditMode ? '' : 'none';
  });
  if (!hotelRows.length) {
    tbody.innerHTML = `<tr><td colspan="15" style="color:var(--muted);font-style:italic;text-align:center;padding:1.5rem;">— 尚無飯店詢價紀錄 —<br><span style="font-size:0.75rem;">點擊右上角「✏ 編輯」按鈕開始新增</span></td></tr>`;
    hotelCalcTotal(); return;
  }
  tbody.innerHTML = hotelRows.map((r, i) => hotelRowHtml(r, i) + hotelCompareHtml(r, i)).join('');
  hotelCalcTotal();
}

function hotelRowHtml(r, i) {
  {
    const sel = !!r.selected;
    const rowBg = sel ? 'background:#f0fff4;' : '';
    const chk = `<input type="checkbox" ${sel?'checked':''} onchange="hotelEdit(${i},'selected',this.checked)" style="width:1rem;height:1rem;cursor:pointer;accent-color:#27ae60;">`;
    const delBtn = hotelEditMode
      ? `<td style="text-align:center;padding:0.3rem;"><button onclick="hotelDeleteRow(${i})" style="background:none;border:none;cursor:pointer;font-size:1rem;color:#c0392b;padding:0.2rem 0.4rem;">✕</button></td>`
      : `<td style="display:none"></td>`;
    if (hotelEditMode) {
      const ta  = (f,v,ph) => `<textarea onchange="hotelEdit(${i},'${f}',this.value)" placeholder="${ph}" rows="2" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;resize:vertical;font-family:inherit;">${(v||'').replace(/</g,'&lt;')}</textarea>`;
      const inp = (f,v,ph) => `<input value="${(v||'').replace(/"/g,'&quot;')}" onchange="hotelEdit(${i},'${f}',this.value)" placeholder="${ph}" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;">`;
      const num = (f,v) => `<input type="number" value="${v||''}" onchange="hotelEdit(${i},'${f}',this.value)" placeholder="0" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;text-align:right;font-family:'DM Mono',monospace;box-sizing:border-box;">`;
      const dt  = (f,v) => `<input type="date" value="${v||''}" onchange="hotelEdit(${i},'${f}',this.value)" style="width:100%;font-size:0.72rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem;box-sizing:border-box;font-family:'DM Mono',monospace;">`;
      return `<tr data-idx="${i}" style="${rowBg}border-bottom:1px solid #f0e8dc;">
        <td style="padding:0.35rem 0.4rem;text-align:center;">${chk}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('area',r.area,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${ta('name',r.name,'飯店名稱')}</td>
        <td style="padding:0.35rem 0.4rem;">${ta('roomtype',r.roomtype,'房型')}</td>
        <td style="padding:0.35rem 0.4rem;">${num('sqm',r.sqm)}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('note',r.note,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${num('cost',r.cost)}</td>
        <td style="padding:0.35rem 0.4rem;"><div style="display:flex;gap:0.2rem;align-items:center;">${num('twd',r.twd)}<button onclick="hotelConvertToTwd(${i})" title="依匯率換算台幣" style="flex-shrink:0;background:#e8f4fd;color:#2c7be5;border:1px solid #bee3f8;border-radius:3px;padding:0.15rem 0.3rem;cursor:pointer;font-size:0.65rem;white-space:nowrap;line-height:1.2;">¥→$</button></div></td>
        <td style="padding:0.35rem 0.4rem;">${inp('source',r.source,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('pricedate',r.pricedate,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('payment',r.payment,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('paydate',r.paydate,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('canceldate',r.canceldate,'')}</td>
        <td style="padding:0.35rem 0.4rem;">${dt('checkin',r.checkin)}</td>
        <td style="padding:0.35rem 0.4rem;">${dt('checkout',r.checkout)}</td>
        ${delBtn}</tr>`;
    } else {
      const nl = s => (s||'').replace(/\n/g,'<br>');
      const fd = d => d ? d.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$2/$3') : '—';
      return `<tr style="${rowBg}border-bottom:1px solid #f0e8dc;">
        <td style="padding:0.6rem 0.5rem;text-align:center;">${chk}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;color:var(--muted);">${r.area||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-weight:700;line-height:1.5;">${nl(r.name)||''}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;line-height:1.5;">${nl(r.roomtype)||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.78rem;text-align:center;color:var(--muted);">${r.sqm?r.sqm+'㎡':'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.75rem;color:var(--muted);">${r.note||''}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.85rem;font-weight:700;text-align:right;color:${sel?'var(--red)':'var(--ink)'};">${(parseInt(r.cost)||0)>0?(parseInt(r.cost)).toLocaleString():'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.82rem;font-weight:${sel?'700':'400'};text-align:right;color:${sel?'#27ae60':'var(--muted)'};">${r.twd?'NT$'+parseInt(r.twd).toLocaleString():'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.75rem;color:#c0392b;">${r.source||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.75rem;text-align:center;color:var(--muted);">${r.pricedate||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;">${r.payment||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.75rem;text-align:center;color:var(--muted);">${r.paydate||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.75rem;text-align:center;color:${r.canceldate?'#c0392b':'var(--muted)'};">${r.canceldate||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.75rem;text-align:center;color:var(--muted);">${fd(r.checkin)}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.75rem;text-align:center;color:var(--muted);">${fd(r.checkout)}</td>
        <td style="display:none"></td></tr>`;
    }
  }
}

/* ── 比價：每間飯店下方的多平台報價清單 ── */
function hotelCompareHtml(r, i) {
  const list = Array.isArray(r.compare) ? r.compare : [];
  if (!list.length && !hotelEditMode) return '';
  const esc = v => String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
  // 日圓依網站匯率換算成台幣後比價
  const needRate = list.some(c => (c.cur || '¥') === '¥' && parseFloat(c.price) > 0);
  const rate = needRate ? hotelCmpRate() : null;
  const twdOf = c => { const p = parseFloat(c.price); if (!(p > 0)) return null; if ((c.cur || '¥') === 'NT$') return p; return rate ? p * rate : null; };
  const twds = list.map(twdOf).filter(v => v != null);
  const minTwd = twds.length > 1 ? Math.min(...twds) : null;
  const rateNote = needRate ? (rate ? `<span style="color:#2c7be5;margin-left:0.5rem;">¥1 ≈ NT$${rate.toFixed(4)}（網站即時匯率，日圓已換算成台幣比價）</span>` : `<span style="color:#c0392b;margin-left:0.5rem;">⚠ 匯率載入中／無法取得，日圓暫不參與比價</span>`) : '';
  const fd = d => d ? d.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$2/$3') : '—';
  let body;
  if (hotelEditMode) {
    const inS = 'font-size:0.76rem;border:1px solid #ddd;border-radius:3px;padding:0.25rem 0.35rem;box-sizing:border-box;';
    body = list.map((c, j) => `<div style="display:flex;flex-wrap:wrap;gap:0.35rem;align-items:center;margin-bottom:0.4rem;">
        <input list="hotel-platform-list" value="${esc(c.platform)}" placeholder="訂房平台（可選可填）" onchange="hotelCmpEdit(${i},${j},'platform',this.value)" style="${inS}flex:1 1 8rem;min-width:0;max-width:11rem;">
        <input value="${esc(c.name)}" placeholder="飯店名稱" onchange="hotelCmpEdit(${i},${j},'name',this.value)" style="${inS}flex:2 1 10rem;min-width:0;max-width:20rem;">
        <select onchange="hotelCmpEdit(${i},${j},'cur',this.value)" style="${inS}background:white;"><option value="¥" ${(c.cur||'¥')==='¥'?'selected':''}>¥</option><option value="NT$" ${c.cur==='NT$'?'selected':''}>NT$</option></select>
        <input type="number" value="${esc(c.price)}" placeholder="價格" onchange="hotelCmpEdit(${i},${j},'price',this.value)" style="${inS}width:6.5rem;text-align:right;font-family:'DM Mono',monospace;">
        <input type="date" value="${esc(c.date)}" onchange="hotelCmpEdit(${i},${j},'date',this.value)" style="${inS}font-size:0.72rem;font-family:'DM Mono',monospace;">
        <button onclick="hotelCmpDel(${i},${j})" title="刪除此報價" style="background:none;border:none;cursor:pointer;color:#c0392b;font-size:0.9rem;padding:0.2rem 0.35rem;">✕</button>
      </div>`).join('') +
      `<button onclick="hotelCmpAdd(${i})" style="font-family:'DM Mono',monospace;font-size:0.7rem;background:transparent;border:1px dashed #bbb;border-radius:3px;padding:0.25rem 0.7rem;cursor:pointer;color:var(--muted);">＋ 新增報價</button>`;
  } else {
    const th = 'padding:0.25rem 0.5rem;font-weight:600;font-size:0.68rem;color:var(--muted);text-align:left;';
    const td = 'padding:0.3rem 0.5rem;font-size:0.78rem;';
    body = `<table style="border-collapse:collapse;width:100%;max-width:44rem;"><thead><tr style="border-bottom:1px solid #e6dccb;">
        <th style="${th}">訂房平台</th><th style="${th}">飯店名稱</th><th style="${th}text-align:right;">價格</th><th style="${th}text-align:center;">價格日期</th></tr></thead><tbody>` +
      list.map(c => {
        const p = parseFloat(c.price), u = c.cur || '¥';
        const tw = twdOf(c);
        const low = tw != null && minTwd != null && tw === minTwd;
        const conv = (u === '¥' && tw != null) ? `<div style="font-size:0.68rem;font-weight:400;color:${low?'#27ae60':'var(--muted)'};">≈ NT$${Math.round(tw).toLocaleString()}</div>` : '';
        const price = p > 0 ? `${u}${p.toLocaleString()}` : '—';
        return `<tr style="border-bottom:1px dotted #eee;${low?'background:#f0fff4;':''}">
          <td style="${td}font-weight:600;">${esc(c.platform)||'—'}</td>
          <td style="${td}">${esc(c.name)||'—'}</td>
          <td style="${td}text-align:right;font-family:'DM Mono',monospace;font-weight:700;color:${low?'#27ae60':'var(--ink)'};">${price}${low?' ✓最低':''}${conv}</td>
          <td style="${td}text-align:center;font-family:'DM Mono',monospace;color:var(--muted);">${fd(c.date)}</td></tr>`;
      }).join('') + `</tbody></table>`;
  }
  const dl = `<datalist id="hotel-platform-list"><option value="AGODA"><option value="易遊網"><option value="官網"></datalist>`;
  return `<tr data-cmp="${i}" style="border-bottom:1px solid #f0e8dc;background:#fcfaf5;"><td></td>
    <td colspan="15" style="padding:0.4rem 0.6rem 0.7rem;">
      <div style="font-family:'DM Mono',monospace;font-size:0.68rem;color:#8b6b3d;margin-bottom:0.3rem;">💰 比價${list.length?`（${list.length}）`:''}${rateNote}</div>${body}${hotelEditMode?dl:''}
    </td></tr>`;
}
var _cmpRateLoading = false;
function hotelCmpRate() {
  if (_jpyRate) return _jpyRate;
  if (!_cmpRateLoading) {
    _cmpRateLoading = true;
    hotelGetJpyRate().then(r => {
      if (!r && typeof TRACKER_JPY_TWD_LIVE === 'number') { _jpyRate = TRACKER_JPY_TWD_LIVE; _jpyRateTime = Date.now(); }
      _cmpRateLoading = false; hotelRender();
    });
  }
  return null;
}
function hotelCmpAdd(i) {
  const r = hotelRows[i]; if (!r) return;
  if (!Array.isArray(r.compare)) r.compare = [];
  r.compare.push({ platform:'', name:(r.name||'').split('\n')[0], cur:'¥', price:'', date:(d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'))(new Date()) });
  hotelRender();
}
function hotelCmpEdit(i, j, field, value) {
  const c = hotelRows[i]?.compare?.[j]; if (c) c[field] = value;
  if (field === 'price' || field === 'cur') hotelRender();
}
function hotelCmpDel(i, j) {
  hotelRows[i]?.compare?.splice(j, 1);
  hotelRender();
}

function hotelEdit(idx, field, value) {
  if (!hotelRows[idx]) return;
  hotelRows[idx][field] = value; hotelCalcTotal();
}

async function hotelGetJpyRate() {
  if (_jpyRate && Date.now() - _jpyRateTime < 3600000) return _jpyRate;
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/JPY');
    const data = await res.json();
    _jpyRate = data.rates?.TWD || null; _jpyRateTime = Date.now(); return _jpyRate;
  } catch(_) { return null; }
}

async function hotelShowRate() {
  const el = document.getElementById('hotel-rate-display');
  if (el) el.textContent = '載入中…';
  const rate = await hotelGetJpyRate();
  if (el) el.textContent = rate ? `📊 ¥1 ≈ NT$ ${rate.toFixed(4)}（即時匯率）` : '⚠ 無法取得匯率';
}

async function hotelConvertToTwd(idx) {
  const cost = parseInt(hotelRows[idx]?.cost);
  if (!cost) { alert('請先填入小計(¥)金額！'); return; }
  const btn = document.querySelector(`#hotel-tbody tr[data-idx="${idx}"] button[title="依匯率換算台幣"]`);
  if (btn) { btn.textContent = '…'; btn.disabled = true; }
  const rate = await hotelGetJpyRate();
  if (!rate) { alert('無法取得匯率，請手動輸入。'); if (btn) { btn.textContent = '¥→$'; btn.disabled = false; } return; }
  const twd = Math.round(cost * rate);
  hotelRows[idx].twd = twd;
  const row = document.querySelector(`#hotel-tbody tr[data-idx="${idx}"]`);
  if (row) { const inp = row.querySelectorAll('td')[7]?.querySelector('input[type="number"]'); if (inp) inp.value = twd; }
  hotelCalcTotal();
  if (btn) {
    btn.textContent = '✓'; btn.style.background = '#d4edda'; btn.style.color = '#1a6632';
    setTimeout(() => { btn.textContent = '¥→$'; btn.style.background = '#e8f4fd'; btn.style.color = '#2c7be5'; btn.disabled = false; }, 1500);
  }
}

function hotelAddRow() {
  hotelRows.push({ selected:false, area:'', name:'', roomtype:'', sqm:'', note:'', cost:'', twd:'', source:'', pricedate:'', payment:'', paydate:'', canceldate:'', checkin:'', checkout:'' });
  hotelRender();
  document.getElementById('hotel-tbody')?.lastElementChild?.scrollIntoView({ behavior:'smooth', block:'center' });
}

function hotelDeleteRow(idx) {
  if (!confirm(`確定刪除「${hotelRows[idx].name||'此飯店'}」？`)) return;
  hotelRows.splice(idx, 1); hotelRender();
}

async function hotelSave() {
  await hotelPushToFirebase();
  savedBtnFeedback('hotel-edit-btn');
}

async function hotelToggleEdit() {
  hotelEditMode = !hotelEditMode;
  const btn = document.getElementById('hotel-edit-btn');
  const toolbar = document.getElementById('hotel-edit-toolbar');
  if (hotelEditMode) {
    if (btn) { btn.textContent = '✓ 完成'; btn.style.background = 'var(--ink)'; btn.style.color = '#f0c040'; }
    if (toolbar) toolbar.style.display = 'flex';
  } else {
    await hotelPushToFirebase();
    if (btn) { btn.textContent = '✏ 編輯'; btn.style.background = 'transparent'; btn.style.color = 'var(--ink)'; }
    if (toolbar) toolbar.style.display = 'none';
  }
  hotelRender();
}

/* ══════════════════════════════════════════════════════════════
   4. 小筆記
   ══════════════════════════════════════════════════════════════ */
var notesData = [];
var notesEditIdx = -1;
var notesMode = 'ocr';           // 'ocr' | 'image'
var notesPendingImgUrl = null;   // 已上傳到 Storage 的網址（存圖模式）
var notesPendingImgPath = null;  // 對應的 Storage 路徑（供刪除用）
var notesOriginalImgUrl = null;  // 編輯前，該筆記原本的圖片網址
var notesUploading = false;
var notesDragIdx = -1;

const NOTE_COLORS = {
  '行程': { bg:'#fffde7', border:'#f9a825', icon:'🗓' },
  '交通': { bg:'#e3f2fd', border:'#1e88e5', icon:'🚆' },
  '美食': { bg:'#fce4ec', border:'#e91e63', icon:'🍽' },
  '飯店': { bg:'#e8f5e9', border:'#43a047', icon:'🏨' },
  'News': { bg:'#fff3e0', border:'#fb8c00', icon:'📰' },
};
const NOTE_DEFAULT_COLOR = { bg:'#f3e5f5', border:'#9c27b0', icon:'📝' };

async function notesLoad() {
  const e = EC();
  const doc = e.doc('notes');
  if (!doc) return;
  setStatus('notes-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    notesData = (snap.exists && Array.isArray(snap.data().items)) ? snap.data().items : [];
    setStatus('notes-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('notes-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('notes')); if (s) notesData = JSON.parse(s); } catch(_) {}
  }
  notesRender();
}

async function notesPush() {
  const e = EC();
  const doc = e.doc('notes');
  if (!doc) return;
  await pushToFirebase(doc, { items: notesData }, 'notes-sync-status', e.lsKey('notes'));
}

// 小筆記：文字中的網址轉成可點擊連結（先跳脫 HTML 再轉換）
function notesLinkify(text) {
  const esc = String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  return esc.replace(/\bhttps?:\/\/[^\s<]+/gi, m => {
    let url = m, tail = '';
    const t = url.match(/[.,;:!?)）」』、。，；：！？]+$/);
    if (t) { tail = t[0]; url = url.slice(0, -tail.length); }
    return `<a href="${url}" target="_blank" rel="noopener noreferrer" style="color:#2c7be5;text-decoration:underline;word-break:break-all;">${url}</a>${tail}`;
  });
}
function notesRender() {
  const grid  = document.getElementById('notes-grid');
  const empty = document.getElementById('notes-empty');
  if (!grid) return;
  Array.from(grid.children).forEach(el => { if (el.id !== 'notes-empty') el.remove(); });
  if (!notesData.length) { if (empty) empty.style.display = ''; return; }
  if (empty) empty.style.display = 'none';
  notesData.forEach((note, idx) => {
    const c = NOTE_COLORS[note.cat] || NOTE_DEFAULT_COLOR;
    const date = note.ts ? new Date(note.ts).toLocaleDateString('zh-TW', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
    const card = document.createElement('div');
    card.style.cssText = `background:${c.bg};border:1.5px solid ${c.border};border-radius:8px;padding:1rem 1.1rem 0.85rem;position:relative;box-shadow:0 2px 8px rgba(0,0,0,0.06);transition:box-shadow 0.15s;display:flex;flex-direction:column;aspect-ratio:6/5;max-height:380px;overflow:hidden;cursor:pointer;align-self:start;`;
    card.onmouseenter = () => card.style.boxShadow = '0 6px 18px rgba(0,0,0,0.12)';
    card.onmouseleave = () => card.style.boxShadow = '0 2px 8px rgba(0,0,0,0.06)';
    card.dataset.idx = idx;
    card.onclick = ev => { if (ev.target.closest('button,a,.notes-drag-handle')) return; notesView(idx); };
    card.ondragstart = ev => { notesDragIdx = idx; ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', String(idx)); } catch(_) {} setTimeout(() => card.style.opacity = '0.4', 0); };
    card.ondragover  = ev => { if (notesDragIdx < 0) return; ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; card.style.outline = '2px dashed ' + c.border; };
    card.ondragleave = () => { card.style.outline = ''; };
    card.ondrop      = ev => { ev.preventDefault(); card.style.outline = ''; notesDrop(idx); };
    card.ondragend   = () => { notesDragIdx = -1; card.style.opacity = ''; card.draggable = false; };
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.6rem;flex-shrink:0;">
        <span class="notes-drag-handle" title="拖曳調整位置" onmousedown="this.closest('div[data-idx]').draggable=true" onmouseup="this.closest('div[data-idx]').draggable=false" ontouchstart="" style="cursor:grab;color:#bbb;font-size:0.95rem;line-height:1;padding:0 0.35rem 0 0;user-select:none;">⠿</span>
        <span style="font-size:0.68rem;font-family:'DM Mono',monospace;font-weight:700;letter-spacing:0.1em;color:${c.border};background:white;padding:0.15em 0.55em;border-radius:3px;border:1px solid ${c.border};">${c.icon} ${note.cat||'筆記'}</span>
        <div style="display:flex;align-items:center;gap:0.4rem;">
          <span style="font-size:0.65rem;color:#aaa;font-family:'DM Mono',monospace;">${date}</span>
          <button onclick="notesOpenModal(${idx})" title="編輯" style="background:none;border:none;cursor:pointer;color:#bbb;font-size:0.85rem;line-height:1;padding:0.1rem 0.3rem;border-radius:3px;transition:color 0.15s;" onmouseenter="this.style.color='#2c7be5'" onmouseleave="this.style.color='#bbb'">✏</button>
          <button onclick="notesDelete(${idx})" title="刪除" style="background:none;border:none;cursor:pointer;color:#ccc;font-size:1rem;line-height:1;padding:0.1rem 0.2rem;border-radius:3px;transition:color 0.15s;" onmouseenter="this.style.color='#c0392b'" onmouseleave="this.style.color='#ccc'">✕</button>
        </div>
      </div>
      <div class="note-body" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:0.5rem;overflow:hidden;position:relative;">
        ${note.imgUrl ? `<div style="${note.text?'flex:0 1 auto;max-height:62%;':'flex:1;'}min-height:0;display:flex;justify-content:center;align-items:flex-start;"><img src="${note.imgUrl}" loading="lazy" style="display:block;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;border-radius:6px;"></div>` : ''}
        ${note.text ? `<div class="note-text" style="flex:1;min-height:0;overflow:hidden;font-size:0.85rem;line-height:1.75;white-space:pre-wrap;word-break:break-word;color:var(--ink);">${notesLinkify(note.text)}</div>` : ''}
        <div class="note-more" style="display:none;position:absolute;left:0;right:0;bottom:0;padding:1.4rem 0 0;text-align:center;font-size:0.7rem;font-family:'DM Mono',monospace;color:#8b6b3d;background:linear-gradient(to bottom,transparent,${c.bg} 60%);">…點擊看全部</div>
      </div>`;
    grid.appendChild(card);
  });
  grid.style.alignItems = 'start';
  notesMarkOverflow();
}

// 偵測卡片內容是否被截斷，截斷時顯示「點擊看全部」
function notesMarkOverflow() {
  document.querySelectorAll('#notes-grid [data-idx]').forEach(card => {
    const t = card.querySelector('.note-text'), more = card.querySelector('.note-more');
    if (!more) return;
    const body = card.querySelector('.note-body');
    const cut = (t && t.scrollHeight > t.clientHeight + 2) || (body && body.scrollHeight > body.clientHeight + 2);
    more.style.display = cut ? 'block' : 'none';
  });
}
window.addEventListener('resize', () => { clearTimeout(window.__nmo); window.__nmo = setTimeout(notesMarkOverflow, 150); });
document.addEventListener('load', e => { if (e.target && e.target.tagName === 'IMG' && e.target.closest('#notes-grid')) notesMarkOverflow(); }, true);

// 點擊卡片：彈出完整內容（原比例圖片＋全部文字）
function notesView(idx) {
  const n = notesData[idx]; if (!n) return;
  const c = NOTE_COLORS[n.cat] || NOTE_DEFAULT_COLOR;
  let v = document.getElementById('notes-viewer');
  if (!v) {
    v = document.createElement('div');
    v.id = 'notes-viewer';
    v.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9998;display:none;align-items:center;justify-content:center;padding:1rem;';
    v.onclick = ev => { if (ev.target === v) notesViewClose(); };
    document.body.appendChild(v);
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape') notesViewClose(); });
  }
  const date = n.ts ? new Date(n.ts).toLocaleDateString('zh-TW', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  v.innerHTML = `<div style="background:${c.bg};border:1.5px solid ${c.border};border-radius:10px;width:100%;max-width:720px;max-height:92vh;display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,0.3);">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.8rem 1rem;border-bottom:1px solid ${c.border}33;flex-shrink:0;">
      <span style="font-size:0.72rem;font-family:'DM Mono',monospace;font-weight:700;color:${c.border};background:white;padding:0.15em 0.6em;border-radius:3px;border:1px solid ${c.border};">${c.icon} ${n.cat||'筆記'}</span>
      <span style="font-size:0.68rem;color:#aaa;font-family:'DM Mono',monospace;margin-right:auto;">${date}</span>
      <button onclick="notesViewClose();notesOpenModal(${idx})" style="font-family:'DM Mono',monospace;font-size:0.72rem;padding:0.35rem 0.8rem;border:1px solid #bbb;border-radius:4px;background:white;cursor:pointer;">✏ 編輯</button>
      <button onclick="notesViewClose()" style="font-family:'DM Mono',monospace;font-size:0.72rem;padding:0.35rem 0.8rem;border:none;border-radius:4px;background:var(--ink);color:#f0c040;cursor:pointer;font-weight:700;">✕ 關閉</button>
    </div>
    <div style="overflow:auto;padding:1rem 1.2rem 1.2rem;-webkit-overflow-scrolling:touch;">
      ${n.imgUrl ? `<img src="${n.imgUrl}" style="display:block;max-width:100%;height:auto;margin:0 auto ${n.text?'1rem':'0'};border-radius:6px;">` : ''}
      ${n.text ? `<div style="font-size:0.92rem;line-height:1.8;white-space:pre-wrap;word-break:break-word;color:var(--ink);">${notesLinkify(n.text)}</div>` : ''}
    </div></div>`;
  v.style.display = 'flex';
}
function notesViewClose() { const v = document.getElementById('notes-viewer'); if (v) v.style.display = 'none'; }

function notesDrop(targetIdx) {
  const from = notesDragIdx;
  notesDragIdx = -1;
  if (from < 0 || from === targetIdx) { notesRender(); return; }
  const [moved] = notesData.splice(from, 1);
  notesData.splice(targetIdx, 0, moved);
  notesRender();
  notesPush();
}

function notesOpenModal(idx) {
  const modal = document.getElementById('notes-modal');
  const ta    = document.getElementById('notes-modal-text');
  const cnt   = document.getElementById('notes-modal-count');
  const cat   = document.getElementById('notes-modal-cat');
  const title = document.getElementById('notes-modal-title');
  const btn   = document.getElementById('notes-modal-submit');
  notesEditIdx = (idx !== undefined) ? idx : -1;
  notesPendingImgUrl = null; notesPendingImgPath = null; notesOriginalImgUrl = null; notesUploading = false;
  if (notesEditIdx >= 0) {
    const n = notesData[notesEditIdx];
    if (cat) cat.value = n.cat || '行程';
    if (ta)  ta.value  = n.text || '';
    if (cnt) cnt.textContent = (n.text||'').length + ' / 1200';
    if (title) title.textContent = '✏ 編輯筆記';
    if (btn)   btn.textContent   = '更新筆記';
    notesSetMode(n.imgUrl ? 'image' : 'ocr');
    if (n.imgUrl) {
      notesPendingImgUrl = n.imgUrl;
      notesOriginalImgUrl = n.imgUrl;
      const thumb = document.getElementById('notes-img-thumb');
      const preview = document.getElementById('notes-img-preview');
      const zone = document.getElementById('notes-img-zone');
      if (thumb) thumb.src = n.imgUrl;
      if (preview) preview.style.display = 'block';
      if (zone) zone.style.display = 'none';
    }
  } else {
    if (cat) cat.value = '行程';
    if (ta)  ta.value  = '';
    if (cnt) cnt.textContent = '0 / 1200';
    if (title) title.textContent = '📝 新增小筆記';
    if (btn)   btn.textContent   = '儲存筆記';
    notesSetMode('ocr');
  }
  if (modal) modal.style.display = 'flex';
  setTimeout(() => { if (ta) ta.focus(); }, 150);
}

function notesSetMode(mode) {
  notesMode = mode;
  const ocrBtn = document.getElementById('notes-mode-ocr');
  const imgBtn = document.getElementById('notes-mode-image');
  const label  = document.getElementById('notes-img-label');
  const active   = 'flex:1;font-family:\'DM Mono\',monospace;font-size:0.72rem;padding:0.4rem 0.5rem;border-radius:4px;cursor:pointer;border:1.5px solid var(--gold);background:var(--gold);color:var(--ink);font-weight:700;';
  const inactive = 'flex:1;font-family:\'DM Mono\',monospace;font-size:0.72rem;padding:0.4rem 0.5rem;border-radius:4px;cursor:pointer;border:1.5px solid #ddd;background:white;color:var(--muted);font-weight:700;';
  if (ocrBtn) ocrBtn.style.cssText = (mode === 'ocr')   ? active : inactive;
  if (imgBtn) imgBtn.style.cssText = (mode === 'image') ? active : inactive;
  if (label && !notesPendingImgUrl) {
    label.textContent = (mode === 'image') ? '📷 點擊或拖曳上傳圖片（直接存成圖片）' : '📷 點擊或拖曳上傳圖片，由 AI 辨識轉文字';
  }
}

function notesClearImage() {
  // 若圖片已上傳到 Storage 但尚未送出筆記，順手刪除，避免留下孤兒檔案
  if (notesPendingImgPath && notesPendingImgUrl !== notesOriginalImgUrl) {
    try { storage.ref(notesPendingImgPath).delete().catch(()=>{}); } catch(_) {}
  }
  notesPendingImgUrl = null; notesPendingImgPath = null;
  ['notes-img-preview','notes-img-zone','notes-img-input','notes-ocr-status'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (id === 'notes-img-preview') el.style.display = 'none';
    else if (id === 'notes-img-zone') el.style.display = '';
    else if (id === 'notes-img-input') el.value = '';
    else if (id === 'notes-ocr-status') { el.style.display = 'none'; el.textContent = ''; }
  });
  const label = document.getElementById('notes-img-label');
  if (label) label.textContent = (notesMode === 'image') ? '📷 點擊或拖曳上傳圖片（直接存成圖片）' : '📷 點擊或拖曳上傳圖片，由 AI 辨識轉文字';
}

async function notesHandleImage(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const thumb = document.getElementById('notes-img-thumb');
  const preview = document.getElementById('notes-img-preview');
  const zone = document.getElementById('notes-img-zone');
  const status = document.getElementById('notes-ocr-status');
  const ta = document.getElementById('notes-modal-text');
  const cnt = document.getElementById('notes-modal-count');
  const reader = new FileReader();
  reader.onload = async (ev) => {
    const b64full = ev.target.result;
    if (thumb) thumb.src = b64full;
    if (preview) preview.style.display = 'block';
    if (zone) zone.style.display = 'none';

    if (notesMode === 'image') {
      // ── 存圖模式：壓縮後上傳到 Firebase Storage，存網址 ──
      if (status) { status.style.display = 'block'; status.textContent = '☁️ 上傳中…'; status.style.color = '#b8860b'; }
      notesUploading = true;
      try {
        const compressedB64 = await notesCompressImage(b64full, file.type, 1600, 0.8);
        const mimeType = (file.type === 'image/png') ? 'image/png' : 'image/jpeg';
        const ext = (mimeType === 'image/png') ? 'png' : 'jpg';
        // 若先前已上傳過一張待送出的圖，先清掉，避免留下孤兒檔案
        if (notesPendingImgPath && notesPendingImgUrl !== notesOriginalImgUrl) {
          try { await storage.ref(notesPendingImgPath).delete(); } catch(_) {}
        }
        const path = `notes_images/${EC().col}/${Date.now()}_${Math.random().toString(36).slice(2,8)}.${ext}`;
        const ref = storage.ref(path);
        await ref.putString(compressedB64, 'base64', { contentType: mimeType });
        const url = await ref.getDownloadURL();
        notesPendingImgUrl = url;
        notesPendingImgPath = path;
        if (thumb) thumb.src = url;
        if (status) { status.textContent = '✓ 圖片已上傳'; status.style.color = '#27ae60'; }
      } catch(err) {
        if (status) { status.textContent = '⚠ 上傳失敗，請重試'; status.style.color = '#c0392b'; }
        console.error('[notesHandleImage] Storage upload error:', err);
      } finally {
        notesUploading = false;
      }
      return;
    }

    // ── AI 轉文字模式：原本的 OCR 流程 ──
    if (status) { status.style.display = 'block'; status.textContent = '🤖 AI 辨識中…'; status.style.color = '#b8860b'; }
    let b64 = b64full.split(',')[1];
    let mimeType = file.type;
    try {
      const compressed = await notesCompressImage(b64full, file.type);
      b64 = compressed;
      // notesCompressImage 統一輸出 jpeg（png 例外，見函式內判斷）
      mimeType = (file.type === 'image/png') ? 'image/png' : 'image/jpeg';
    } catch(_) {}
    try {
      const res = await fetch(OCR_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: b64, mimeType })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || ('HTTP ' + res.status));
      }
      const text = (data?.text || '').trim();
      if (text && ta) {
        const ex = ta.value.trim();
        ta.value = (ex ? ex + '\n\n' : '') + text;
        if (ta.value.length > 1200) ta.value = ta.value.slice(0, 1200);
        if (cnt) cnt.textContent = ta.value.length + ' / 1200';
        if (status) { status.textContent = '✓ 辨識完成'; status.style.color = '#27ae60'; }
      } else {
        if (status) { status.textContent = '⚠ 未偵測到文字'; status.style.color = '#c0392b'; }
      }
    } catch(err) {
      if (status) { status.textContent = '⚠ 辨識失敗'; status.style.color = '#c0392b'; }
      console.error('[notesHandleImage] OCR proxy error:', err);
    }
  };
  reader.readAsDataURL(file);
}

function notesCompressImage(dataUrl, mimeType, maxDim, quality) {
  const MAX = maxDim || 2048;
  const Q = (quality !== undefined) ? quality : 0.85;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let w = img.width, h = img.height;
      if (w > MAX || h > MAX) { if (w > h) { h = Math.round(h*MAX/w); w = MAX; } else { w = Math.round(w*MAX/h); h = MAX; } }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL(mimeType === 'image/png' ? 'image/png' : 'image/jpeg', Q).split(',')[1]);
    };
    img.onerror = reject; img.src = dataUrl;
  });
}

// 在筆記視窗（新增／編輯）貼上圖片（Ctrl+V／長按貼上）：依目前模式存圖或 AI 轉文字
document.addEventListener('paste', ev => {
  const modal = document.getElementById('notes-modal');
  if (!modal || modal.style.display === 'none' || !modal.contains(ev.target)) return;
  const items = ev.clipboardData && ev.clipboardData.items ? Array.from(ev.clipboardData.items) : [];
  const it = items.find(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!it) return;            // 純文字照常貼上
  const file = it.getAsFile();
  if (!file) return;
  ev.preventDefault();
  notesHandleImage(file);
});

function notesCloseModal() {
  const modal = document.getElementById('notes-modal');
  if (modal) modal.style.display = 'none';
  // 取消時，若剛上傳了新圖片但尚未儲存，順手刪除，避免孤兒檔案
  if (notesPendingImgPath && notesPendingImgUrl !== notesOriginalImgUrl) {
    try { storage.ref(notesPendingImgPath).delete().catch(()=>{}); } catch(_) {}
  }
  notesEditIdx = -1;
  notesPendingImgUrl = null; notesPendingImgPath = null; notesOriginalImgUrl = null;
}

async function notesSubmit() {
  if (notesUploading) { alert('圖片上傳中，請稍候再儲存！'); return; }
  const cat  = document.getElementById('notes-modal-cat')?.value || '行程';
  const text = document.getElementById('notes-modal-text')?.value?.trim() || '';
  const imgUrl = notesPendingImgUrl || null;
  if (!text && !imgUrl) { alert('請輸入筆記內容，或上傳一張圖片！'); return; }

  // 若舊圖片被換掉或移除了，刪除 Storage 裡的舊檔（不阻擋儲存流程）
  if (notesOriginalImgUrl && notesOriginalImgUrl !== imgUrl) {
    try { await storage.refFromURL(notesOriginalImgUrl).delete(); } catch(_) {}
  }

  if (notesEditIdx >= 0) {
    const updated = { ...notesData[notesEditIdx], cat, text, edited: Date.now() };
    if (imgUrl) updated.imgUrl = imgUrl; else delete updated.imgUrl;
    notesData[notesEditIdx] = updated;
  } else {
    const entry = { cat, text, ts: Date.now() };
    if (imgUrl) entry.imgUrl = imgUrl;
    notesData.unshift(entry);
  }
  notesEditIdx = -1;
  notesPendingImgUrl = null; notesPendingImgPath = null; notesOriginalImgUrl = null;
  notesCloseModal(); notesRender(); await notesPush();
}

async function notesDelete(idx) {
  const note = notesData[idx];
  const preview = (note.text||'').slice(0,20) + ((note.text||'').length > 20 ? '…' : '') || '(圖片筆記)';
  if (!confirm(`確定刪除這則「${note.cat}」筆記？\n\n「${preview}」`)) return;
  if (note.imgUrl) { try { await storage.refFromURL(note.imgUrl).delete(); } catch(_) {} }
  notesData.splice(idx, 1); notesRender(); await notesPush();
}

/* ══════════════════════════════════════════════════════════════
   5. 景點清單（含拖拉排序）
   ══════════════════════════════════════════════════════════════ */
var spotsRows = [];
var spotsEditMode = false;
var spotsSyncing = false;
var _dragSrcIdx = null, _dragSrcDay = null, _dragTargetTr = null;

const SPOTS_PRIO_OPTIONS = ['✅ 必去','⭐ 推薦','□ 備選'];

async function spotsLoad() {
  const e = EC();
  const doc = e.doc('spots');
  if (!doc) return;
  setStatus('spots-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    spotsRows = (snap.exists && Array.isArray(snap.data().rows)) ? snap.data().rows : [];
    setStatus('spots-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('spots-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('spots_rows')); if (s) spotsRows = JSON.parse(s); } catch(_) {}
  }
  spotsRender();
}

async function spotsPushToFirebase() {
  if (spotsSyncing) return; spotsSyncing = true;
  const e = EC();
  const doc = e.doc('spots');
  if (!doc) { spotsSyncing = false; return; }
  await pushToFirebase(doc, { rows: spotsRows }, 'spots-sync-status', e.lsKey('spots_rows'));
  spotsSyncing = false;
}

function spotsRender() {
  const tbody = document.getElementById('spots-tbody');
  if (!tbody) return;
  const e = EC();
  const delCol  = document.getElementById('spots-del-col');
  const dragCol = document.getElementById('spots-drag-col');
  if (delCol)  delCol.style.display  = spotsEditMode ? '' : 'none';
  if (dragCol) dragCol.style.display = spotsEditMode ? '' : 'none';

  if (!spotsRows.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="color:var(--muted);font-style:italic;text-align:center;padding:1.5rem;">— 景點清單待補充 —<br><span style="font-size:0.75rem;">點擊右上角「✏ 編輯」按鈕開始新增</span></td></tr>`;
    return;
  }

  const sorted = dayOrderSort(spotsRows, e.days);
  const webIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;

  tbody.innerHTML = sorted.map(r => {
    const i = r._orig;
    const isMust = r.prio === '✅ 必去';
    const rowBg  = isMust ? 'background:#fef9f0;' : '';
    const delBtn = spotsEditMode
      ? `<td style="text-align:center;padding:0.3rem;"><button onclick="spotsDeleteRow(${i})" style="background:none;border:none;cursor:pointer;font-size:1rem;color:#c0392b;padding:0.2rem 0.4rem;">✕</button></td>`
      : `<td style="display:none"></td>`;

    if (spotsEditMode) {
      const dayOpts  = e.days.map(d => `<option value="${d}" ${r.day===d?'selected':''}>${d}</option>`).join('');
      const prioOpts = SPOTS_PRIO_OPTIONS.map(p => `<option value="${p}" ${r.prio===p?'selected':''}>${p}</option>`).join('');
      const sel = (f, opts) => `<select onchange="spotsEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" style="width:100%;font-size:0.75rem;border:1px solid #ddd;border-radius:3px;padding:0.15rem;box-sizing:border-box;">${opts}</select>`;
      const inp = (f, v, ph) => `<input value="${(v||'').replace(/"/g,'&quot;')}" onchange="spotsEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="${ph}" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;">`;
      const num = (f, v) => `<input type="number" value="${v||''}" onchange="spotsEdit(${i},'${f}',this.value)" onmousedown="foodFieldGuard(event)" placeholder="0" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;text-align:right;font-family:'DM Mono',monospace;box-sizing:border-box;">`;
      return `<tr data-idx="${i}" draggable="true" data-day="${r.day||'—'}"
          style="${rowBg}border-bottom:1px solid #f0e8dc;cursor:grab;"
          ondragstart="spotsDragStart(event,${i})"
          ondragover="spotsDragOver(event)"
          ondrop="spotsDrop(event,${i})"
          ondragend="spotsDragEnd(event)">
        <td style="padding:0.35rem 0.3rem;text-align:center;color:#bbb;font-size:1rem;cursor:grab;user-select:none;" title="拖拉調整同天內順序">⠿</td>
        <td style="padding:0.35rem 0.4rem;">${sel('day',dayOpts)}</td>
        <td style="padding:0.35rem 0.4rem;"><input value="${(r.name||'').replace(/"/g,'&quot;')}" onchange="spotsEdit(${i},'name',this.value)" onmousedown="foodFieldGuard(event)" placeholder="景點名稱" style="width:100%;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;"></td>
        <td style="padding:0.35rem 0.4rem;"><div style="display:flex;gap:0.3rem;align-items:center;"><input value="${(r.website||'').replace(/"/g,'&quot;')}" onchange="spotsEdit(${i},'website',this.value)" onmousedown="foodFieldGuard(event)" placeholder="https://" id="website-inp-${i}" style="flex:1;font-size:0.78rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.3rem;box-sizing:border-box;min-width:0;"><button onclick="spotsAutoFetchWebsite(${i},spotsRows[${i}].name)" title="Google 搜尋官網" style="flex-shrink:0;background:#4285f4;color:white;border:none;border-radius:3px;padding:0.15rem 0.3rem;cursor:pointer;font-size:0.65rem;line-height:1;white-space:nowrap;">🔍</button></div></td>
        <td style="padding:0.35rem 0.4rem;">${sel('prio',prioOpts)}</td>
        <td style="padding:0.35rem 0.4rem;" class="spots-hours-td"><input value="${(r.hours||'').replace(/"/g,'&quot;')}" onchange="spotsEdit(${i},'hours',this.value)" onmousedown="foodFieldGuard(event)" placeholder="輸入8碼數字" style="width:100%;font-size:0.7rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.25rem;box-sizing:border-box;"></td>
        <td style="padding:0.35rem 0.4rem;">${num('fee',r.fee)}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('note',r.note,'備註')}</td>
        <td style="padding:0.35rem 0.4rem;">${inp('address',r.address,'貼上 Google Maps 連結或地址')}</td>
        <td style="padding:0.35rem 0.4rem;text-align:center;">${r.address?`<a href="${/maps\.google|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(r.address)?r.address:'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent((r.name||'')+' '+r.address)}" target="_blank" style="display:inline-block;background:#4285f4;color:white;font-family:'DM Mono',monospace;font-size:0.6rem;font-weight:700;letter-spacing:0.05em;padding:0.25em 0.5em;border-radius:3px;text-decoration:none;">MAP</a>`:'—'}</td>
        ${delBtn}</tr>`;
    } else {
      const prioStyle = isMust ? 'color:#27ae60;font-weight:700;' : r.prio==='⭐ 推薦'?'color:#b8860b;':'color:var(--muted);';
      function buildMapUrl(name, addr) {
        if (!addr) return '';
        const a = addr.trim();
        if (/maps\.google|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(a)) return a;
        if (/^https?:\/\//i.test(a)) return a;
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name?name+' '+a:a)}`;
      }
      const mapUrl = buildMapUrl(r.name, r.address);
      const webCell = r.website ? `<a href="${r.website.startsWith('http')?r.website:'https://'+r.website}" target="_blank" style="display:inline-flex;align-items:center;color:#2c7be5;text-decoration:none;">${webIcon}</a>` : '<span style="color:#ddd;">—</span>';
      return `<tr style="${rowBg}border-bottom:1px solid #f0e8dc;">
        <td style="display:none"></td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.72rem;color:var(--muted);text-align:center;">${r.day||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-weight:700;">${r.name||''}</td>
        <td style="padding:0.6rem 0.5rem;text-align:center;">${webCell}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;${prioStyle}">${r.prio||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.78rem;color:var(--muted);">${r.hours||'—'}</td>
        <td style="padding:0.6rem 0.5rem;font-family:'DM Mono',monospace;font-size:0.78rem;text-align:center;">${(parseInt(r.fee)||0)>0?(parseInt(r.fee)).toLocaleString():'免費'}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.75rem;color:var(--muted);">${r.note||''}</td>
        <td style="padding:0.6rem 0.5rem;font-size:0.72rem;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${(r.address||'').replace(/"/g,'&quot;')}">${r.address||'—'}</td>
        <td style="padding:0.6rem 0.5rem;text-align:center;">${mapUrl?`<a href="${mapUrl}" target="_blank" style="display:inline-block;background:#4285f4;color:white;font-family:'DM Mono',monospace;font-size:0.6rem;font-weight:700;letter-spacing:0.05em;padding:0.25em 0.55em;border-radius:3px;text-decoration:none;white-space:nowrap;">MAP</a>`:'—'}</td>
        <td style="display:none"></td></tr>`;
    }
  }).join('');
}

// 景點拖拉排序
function spotsDragStart(e, idx) {
  _dragSrcIdx = idx; _dragSrcDay = spotsRows[idx]?.day || null;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(idx));
  e.currentTarget.style.opacity = '0.45';
}
function spotsDragOver(e) {
  e.preventDefault();
  const tr = e.currentTarget;
  const targetIdx = parseInt(tr.dataset.idx);
  const targetDay = spotsRows[targetIdx]?.day || null;
  if (targetDay !== _dragSrcDay) { e.dataTransfer.dropEffect = 'none'; tr.style.borderTop = ''; return; }
  e.dataTransfer.dropEffect = 'move';
  if (_dragTargetTr && _dragTargetTr !== tr) _dragTargetTr.style.borderTop = '';
  _dragTargetTr = tr; tr.style.borderTop = '2.5px solid var(--gold)';
}
function spotsDrop(e, targetIdx) {
  e.preventDefault();
  if (_dragTargetTr) _dragTargetTr.style.borderTop = '';
  if (_dragSrcIdx === null || _dragSrcIdx === targetIdx) return;
  if ((spotsRows[targetIdx]?.day||null) !== _dragSrcDay) return;
  const moved = spotsRows.splice(_dragSrcIdx, 1)[0];
  const newTarget = _dragSrcIdx < targetIdx ? targetIdx - 1 : targetIdx;
  spotsRows.splice(newTarget, 0, moved);
  _dragSrcIdx = null; _dragSrcDay = null;
  spotsRender(); spotsPushToFirebase();
}
function spotsDragEnd(e) {
  e.currentTarget.style.opacity = '';
  if (_dragTargetTr) { _dragTargetTr.style.borderTop = ''; _dragTargetTr = null; }
  _dragSrcIdx = null; _dragSrcDay = null;
}

function spotsEdit(idx, field, value) {
  if (!spotsRows[idx]) return;
  if (field === 'hours') {
    value = formatTimeRange(value);
    const row = document.querySelector(`#spots-tbody tr[data-idx="${idx}"]`);
    if (row) { const inp = row.querySelector('td.spots-hours-td input'); if (inp && inp.value !== value) inp.value = value; }
  }
  if (spotsRows[idx]._new) delete spotsRows[idx]._new;
  spotsRows[idx][field] = value;
}

function spotsAutoFetchWebsite(idx, name) {
  window.open(`https://www.google.com/search?q=${encodeURIComponent((name||'')+ ' 公式サイト OR official site')}`, '_blank');
}

function spotsAddRow() {
  const e = EC();
  spotsRows.push({ day: e.days[0]||'D1', name:'', prio:'□ 備選', area: e.areas[0]||'—', hours:'', fee:'', note:'', address:'', website:'', _new:true });
  spotsRender();
  document.getElementById('spots-tbody')?.lastElementChild?.scrollIntoView({ behavior:'smooth', block:'center' });
}

function spotsDeleteRow(idx) {
  if (!confirm(`確定刪除「${spotsRows[idx].name||'此景點'}」？`)) return;
  spotsRows.splice(idx, 1); spotsRender();
}

async function spotsSave() {
  await spotsPushToFirebase();
  savedBtnFeedback('spots-edit-btn');
}

async function spotsToggleEdit() {
  spotsEditMode = !spotsEditMode;
  const btn = document.getElementById('spots-edit-btn');
  const toolbar = document.getElementById('spots-edit-toolbar');
  if (spotsEditMode) {
    if (btn) { btn.textContent = '✓ 完成'; btn.style.background = 'var(--ink)'; btn.style.color = '#f0c040'; }
    if (toolbar) toolbar.style.display = 'flex';
  } else {
    await spotsPushToFirebase();
    if (btn) { btn.textContent = '✏ 編輯'; btn.style.background = 'transparent'; btn.style.color = 'var(--ink)'; }
    if (toolbar) toolbar.style.display = 'none';
  }
  spotsRender();
}

/* ══════════════════════════════════════════════════════════════
   6. 行程總覽（Firebase 驅動）
   ══════════════════════════════════════════════════════════════ */
var itineraryData = [];   // [ { day, sub, periods: [ { title, events: [ { type, name, note } ] } ] } ]
var itineraryEditMode = false;
var itinerarySyncing  = false;

const ITIN_TYPES = ['交通','景點','餐飲','住宿','其他'];
const ITIN_TYPE_CLASS = { '交通':'tag-transport','景點':'tag-spot','餐飲':'tag-meal','住宿':'tag-hotel','其他':'tag-other' };
const CARD_TYPE_DOT = { '交通':'#aaa','景點':'#6b7c5e','餐飲':'#c0392b','住宿':'#8b6b3d','其他':'#999' };

var prepData = []; // [ { id, cat, text, done } ]
var prepEditId = null;
const PREP_CATS = ['證件金融','3C電子','藥品保健','衣物穿搭','機場接送','eSIM','換外幣','列印小卡','支付優惠','訂交通票','確認路線','其他'];
const PREP_CAT_ICON = { '證件金融':'🛂','3C電子':'🔌','藥品保健':'💊','衣物穿搭':'👕','機場接送':'🚕','eSIM':'📶','換外幣':'💱','列印小卡':'🖨️','支付優惠':'💳','訂交通票':'🎫','確認路線':'🗺️','其他':'📦' };

/* ── 從靜態 HTML 掃描初始資料（首次載入、Firebase 無資料時使用） ── */
function itineraryReadStatic() {
  const days = [];
  document.querySelectorAll('#itinerary-static-data .day-block[data-static]').forEach(block => {
    const day = block.querySelector('.day-label')?.textContent?.trim() || '';
    const sub = block.querySelector('.day-sub')?.textContent?.trim() || '';
    const periods = [];
    block.querySelectorAll('.period').forEach(p => {
      const title = p.querySelector('.period-title')?.textContent?.trim() || '';
      const events = [];
      p.querySelectorAll('.event').forEach(ev => {
        const tagEl = ev.querySelector('.tag');
        const tagClass = tagEl ? [...tagEl.classList].find(c => c.startsWith('tag-') && c !== 'tag') : '';
        const type = (Object.entries(ITIN_TYPE_CLASS).find(([k,v]) => v === tagClass) || ['其他'])[0];
        const name  = ev.querySelector('.event-name')?.textContent?.trim() || '';
        const note  = ev.querySelector('.event-note')?.textContent?.trim() || '';
        events.push({ type: type||'其他', name, note });
      });
      periods.push({ title, events });
    });
    days.push({ day, sub, periods });
  });
  return days;
}

async function itineraryLoad() {
  const e = EC();
  const doc = e.doc('itinerary');
  if (!doc) { itineraryRender(); return; }
  setStatus('itin-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    if (snap.exists && Array.isArray(snap.data().days) && snap.data().days.length) {
      itineraryData = snap.data().days;
      setStatus('itin-sync-status', '✓ 已同步', '#27ae60');
    } else {
      itineraryData = itineraryReadStatic();
      setStatus('itin-sync-status', '✓ 已同步', '#27ae60');
    }
  } catch(_) {
    itineraryData = itineraryReadStatic();
    setStatus('itin-sync-status', '📭 離線模式', '#c0392b');
  }
  itineraryRender();
}

async function itineraryPush() {
  if (itinerarySyncing) return; itinerarySyncing = true;
  const e = EC();
  const doc = e.doc('itinerary');
  if (!doc) { itinerarySyncing = false; return; }
  await pushToFirebase(doc, { days: itineraryData }, 'itin-sync-status', e.lsKey('itinerary'));
  itinerarySyncing = false;
}

function itineraryRender() {
  const container = document.getElementById('itinerary-main');
  if (!container) return;

  if (!itineraryData.length) {
    container.innerHTML = `<div style="text-align:center;padding:3rem;color:var(--muted);font-style:italic;">— 行程待補充 —</div>`;
    return;
  }

  container.innerHTML = itineraryData.map((day, di) => {
    const periods = (day.periods || []).map((p, pi) => {
      const events = (p.events || []).map((ev, ei) => {
        const tagClass = ITIN_TYPE_CLASS[ev.type] || 'tag-other';
        if (itineraryEditMode) {
          const typeOpts = ITIN_TYPES.map(t => `<option value="${t}" ${ev.type===t?'selected':''}>${t}</option>`).join('');
          return `<div class="event" data-di="${di}" data-pi="${pi}" data-ei="${ei}" style="display:flex;gap:0.6rem;align-items:flex-start;padding:0.5rem 0;border-bottom:1px dashed #eee;"
            ondragstart="itinDragStart(event,${di},${pi},${ei})" ondragover="itinDragOver(event,this)" ondragleave="this.style.outline=''" ondrop="itinDrop(event,${di},${pi},${ei},this)" ondragend="itinDragEnd(this)">
            <span class="itin-drag-handle" title="拖曳調整順序" onmousedown="this.closest('.event').draggable=true" onmouseup="this.closest('.event').draggable=false" style="cursor:grab;color:#bbb;font-size:0.95rem;line-height:1.7;user-select:none;flex-shrink:0;">⠿</span>
            <div class="event-type" style="flex-shrink:0;padding-top:0.1rem;">
              <select onchange="itinEdit(${di},${pi},${ei},'type',this.value)"
                style="font-size:0.72rem;border:1px solid #ddd;border-radius:3px;padding:0.15rem;background:white;">
                ${typeOpts}
              </select>
            </div>
            <div class="event-body" style="flex:1;display:flex;flex-direction:row;flex-wrap:wrap;gap:0.4rem;min-width:0;">
              <input value="${(ev.name||'').replace(/"/g,'&quot;')}"
                onchange="itinEdit(${di},${pi},${ei},'name',this.value)"
                placeholder="事件名稱"
                style="flex:1 1 10rem;min-width:0;max-width:22rem;font-size:0.82rem;font-weight:600;border:1px solid #ddd;border-radius:3px;padding:0.25rem 0.4rem;box-sizing:border-box;">
              <input value="${(ev.note||'').replace(/"/g,'&quot;')}"
                onchange="itinEdit(${di},${pi},${ei},'note',this.value)"
                placeholder="補充說明（可留空）"
                style="flex:1 1 10rem;min-width:0;max-width:22rem;font-size:0.76rem;border:1px solid #ddd;border-radius:3px;padding:0.25rem 0.4rem;box-sizing:border-box;color:#666;">
            </div>
            <span style="flex-shrink:0;display:flex;flex-direction:column;gap:2px;margin-top:0.05rem;">
              <button onclick="itinMoveEvent(${di},${pi},${ei},-1)" title="上移" ${ei===0&&pi===0?'disabled':''} style="background:#f3f1ec;border:1px solid #ddd;border-radius:3px;cursor:pointer;font-size:0.7rem;line-height:1;padding:0.28rem 0.5rem;color:#555;${ei===0&&pi===0?'opacity:0.3;':''}">▲</button>
              <button onclick="itinMoveEvent(${di},${pi},${ei},1)" title="下移" style="background:#f3f1ec;border:1px solid #ddd;border-radius:3px;cursor:pointer;font-size:0.7rem;line-height:1;padding:0.28rem 0.5rem;color:#555;">▼</button>
            </span>
            <button onclick="itinDeleteEvent(${di},${pi},${ei})"
              style="flex-shrink:0;background:none;border:none;cursor:pointer;font-size:0.9rem;color:#c0392b;padding:0.2rem 0.35rem;margin-top:0.1rem;" title="刪除">✕</button>
          </div>`;
        } else {
          return `<div class="event" style="display:flex;gap:0.6rem;align-items:flex-start;padding:0.45rem 0;">
            <div class="event-type"><span class="tag ${tagClass}">${ev.type}</span></div>
            <div class="event-body">
              <div class="event-name">${ev.name||''}</div>
              ${ev.note ? `<div class="event-note">${ev.note}</div>` : ''}
            </div>
          </div>`;
        }
      }).join('');

      const addEventBtn = itineraryEditMode
        ? `<button onclick="itinAddEvent(${di},${pi})"
            style="margin-top:0.4rem;font-size:0.72rem;font-family:'DM Mono',monospace;background:transparent;border:1px dashed #bbb;border-radius:3px;padding:0.2rem 0.6rem;cursor:pointer;color:var(--muted);">＋ 新增事件</button>`
        : '';

      const periodTitle = itineraryEditMode
        ? `<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.4rem;">
            <input value="${(p.title||'').replace(/"/g,'&quot;')}"
              onchange="itinEditPeriod(${di},${pi},'title',this.value)"
              style="font-size:0.78rem;font-weight:700;color:var(--muted);border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.4rem;background:white;">
            <button onclick="itinDeletePeriod(${di},${pi})"
              style="background:none;border:none;cursor:pointer;font-size:0.8rem;color:#c0392b;" title="刪除時段">✕</button>
          </div>`
        : `<div class="period-title">${p.title||''}</div>`;

      return `<div class="period" data-di="${di}" data-pi="${pi}">
        ${periodTitle}
        ${events}
        ${addEventBtn}
      </div>`;
    }).join('');

    const addPeriodBtn = itineraryEditMode
      ? `<button onclick="itinAddPeriod(${di})"
          style="margin-top:0.5rem;font-size:0.72rem;font-family:'DM Mono',monospace;background:transparent;border:1px dashed #bbb;border-radius:4px;padding:0.25rem 0.8rem;cursor:pointer;color:var(--muted);">＋ 新增時段</button>`
      : '';

    const dayHeader = itineraryEditMode
      ? `<div class="day-header" style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
          <input value="${(day.day||'').replace(/"/g,'&quot;')}"
            onchange="itinEditDay(${di},'day',this.value)"
            style="font-family:'DM Mono',monospace;font-size:0.9rem;font-weight:700;width:3.5rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.4rem;text-align:center;">
          <input value="${(day.sub||'').replace(/"/g,'&quot;')}"
            onchange="itinEditDay(${di},'sub',this.value)"
            style="font-size:0.82rem;flex:1;min-width:12rem;border:1px solid #ddd;border-radius:3px;padding:0.2rem 0.4rem;color:#555;">
          <button onclick="itinDeleteDay(${di})"
            style="background:none;border:1px solid #c0392b;border-radius:3px;cursor:pointer;font-size:0.75rem;color:#c0392b;padding:0.15rem 0.5rem;" title="刪除此天">✕ 刪除整天</button>
        </div>`
      : `<div class="day-header">
          <div class="day-label">${day.day||''}</div>
          <div class="day-sub">${day.sub||''}</div>
        </div>`;

    return `<div class="day-block" data-di="${di}">
      ${dayHeader}
      ${periods}
      ${addPeriodBtn}
    </div>`;
  }).join('');

  cardsRender();
}

/* ── 準備事項（出發前檢查清單，跨裝置同步） ── */
async function prepLoad() {
  const e = EC();
  const doc = e.doc('prep');
  if (!doc) { prepRender(); return; }
  setStatus('prep-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    prepData = (snap.exists && Array.isArray(snap.data().items)) ? snap.data().items : [];
    setStatus('prep-sync-status', '✓ 已同步', '#27ae60');
  } catch(_) {
    setStatus('prep-sync-status', '📭 暫無資料', '#c0392b');
    try { const s = localStorage.getItem(e.lsKey('prep')); if (s) prepData = JSON.parse(s); } catch(_) {}
  }
  prepRender();
}

async function prepPush() {
  const e = EC();
  const doc = e.doc('prep');
  if (!doc) return;
  await pushToFirebase(doc, { items: prepData }, 'prep-sync-status', e.lsKey('prep'));
}

function prepAdd() {
  const input  = document.getElementById('prep-input');
  const catSel = document.getElementById('prep-cat-select');
  const text = input?.value?.trim();
  if (!text) return;
  prepData.push({ id: Date.now() + '_' + Math.random().toString(36).slice(2,6), cat: catSel?.value || '其他', text, done: false });
  input.value = '';
  input.focus();
  prepRender();
  prepPush();
}

function prepToggle(id) {
  const item = prepData.find(i => i.id === id);
  if (!item) return;
  item.done = !item.done;
  prepRender();
  prepPush();
}

function prepEscAttr(t) {
  return String(t == null ? '' : t).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function prepEdit(id) {
  prepEditId = id;
  prepRender();
  const inp = document.getElementById('prep-edit-input');
  if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
}
function prepEditCancel() {
  prepEditId = null;
  prepRender();
}
function prepEditSave(id) {
  const item = prepData.find(i => i.id === id);
  const text = document.getElementById('prep-edit-input')?.value?.trim();
  const cat  = document.getElementById('prep-edit-cat')?.value;
  if (!item) { prepEditCancel(); return; }
  if (!text) { alert('項目內容不可為空白！'); return; }
  item.text = text;
  if (cat) item.cat = cat;
  prepEditId = null;
  prepRender();
  prepPush();
}

function prepDelete(id) {
  prepData = prepData.filter(i => i.id !== id);
  prepRender();
  prepPush();
}

function prepRender() {
  const list  = document.getElementById('prep-list');
  const count = document.getElementById('prep-count');
  const bar   = document.getElementById('prep-progress-bar');
  if (!list) return;

  const total = prepData.length;
  const doneCount = prepData.filter(i => i.done).length;
  if (count) count.textContent = `${doneCount} / ${total}`;
  if (bar) bar.style.width = total ? `${Math.round(doneCount / total * 100)}%` : '0%';

  if (!total) {
    list.innerHTML = `<div style="text-align:center;padding:2.5rem 1rem;color:var(--muted);font-style:italic;font-size:0.85rem;">— 尚無項目，新增你的第一筆準備清單吧 —</div>`;
    return;
  }

  list.innerHTML = PREP_CATS.map(cat => {
    const items = prepData.filter(i => i.cat === cat);
    if (!items.length) return '';
    const rows = items.map(i => i.id === prepEditId ? `
      <div style="display:flex;align-items:center;gap:0.5rem;padding:0.5rem 0.3rem;border-bottom:1px solid #eee;flex-wrap:wrap;background:#fffdf5;">
        <select id="prep-edit-cat" style="font-size:0.8rem;border:1.5px solid #ddd;border-radius:5px;padding:0.35rem 0.4rem;background:white;">
          ${PREP_CATS.map(c => `<option value="${c}" ${c === i.cat ? 'selected' : ''}>${PREP_CAT_ICON[c] || ''} ${c}</option>`).join('')}
        </select>
        <input id="prep-edit-input" type="text" value="${prepEscAttr(i.text)}" maxlength="200"
          onkeydown="if(event.key==='Enter'){prepEditSave('${i.id}')}else if(event.key==='Escape'){prepEditCancel()}"
          style="flex:1;min-width:140px;font-size:0.88rem;border:1.5px solid var(--gold);border-radius:5px;padding:0.4rem 0.6rem;">
        <button onclick="prepEditSave('${i.id}')" style="background:var(--gold);color:white;border:none;border-radius:5px;padding:0.4rem 0.8rem;font-size:0.8rem;cursor:pointer;">儲存</button>
        <button onclick="prepEditCancel()" style="background:none;border:1px solid #ccc;color:#888;border-radius:5px;padding:0.4rem 0.7rem;font-size:0.8rem;cursor:pointer;">取消</button>
      </div>` : `
      <div style="display:flex;align-items:center;gap:0.65rem;padding:0.55rem 0.3rem;border-bottom:1px solid #eee;">
        <input type="checkbox" ${i.done ? 'checked' : ''} onchange="prepToggle('${i.id}')" style="width:18px;height:18px;cursor:pointer;accent-color:var(--gold);flex-shrink:0;">
        <span style="flex:1;font-size:0.88rem;word-break:break-word;${i.done ? 'text-decoration:line-through;color:#bbb;' : 'color:var(--ink);'}">${i.text}</span>
        <button onclick="prepEdit('${i.id}')" title="編輯" style="background:none;border:none;cursor:pointer;color:#bbb;font-size:0.85rem;padding:0.1rem 0.3rem;line-height:1;transition:color 0.15s;" onmouseenter="this.style.color='#2c7be5'" onmouseleave="this.style.color='#bbb'">✏</button>
        <button onclick="prepDelete('${i.id}')" title="刪除" style="background:none;border:none;cursor:pointer;color:#ccc;font-size:0.95rem;padding:0.1rem 0.35rem;line-height:1;transition:color 0.15s;" onmouseenter="this.style.color='#c0392b'" onmouseleave="this.style.color='#ccc'">✕</button>
      </div>`).join('');
    return `<div style="margin-bottom:1.5rem;">
      <div style="font-family:'DM Mono',monospace;font-size:0.7rem;font-weight:700;letter-spacing:0.08em;color:var(--gold);margin-bottom:0.4rem;">${PREP_CAT_ICON[cat] || ''} ${cat}</div>
      ${rows}
    </div>`;
  }).join('');
}

/* ── 隨身小卡（由行程資料自動產生，不再手動維護） ── */
function cardsFlightLine(dir) { // dir: 'out'（去程）| 'ret'（回程）
  const num   = document.getElementById(`f-${dir}-num`)?.textContent?.trim();
  const dep   = document.getElementById(`f-${dir}-dep`)?.textContent?.trim();
  const depAp = document.getElementById(`f-${dir}-dep-ap`)?.textContent?.trim();
  const arr   = document.getElementById(`f-${dir}-arr`)?.textContent?.trim();
  const arrAp = document.getElementById(`f-${dir}-arr-ap`)?.textContent?.trim();
  if (!num || num === '—') return '';
  return `✈ ${num}　${dep||''} ${depAp||''} → ${arr||''} ${arrAp||''}`;
}

function cardsRender() {
  const grid  = document.getElementById('card-grid');
  const count = document.getElementById('card-count');
  if (!grid) return;

  if (!itineraryData.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:2rem;color:var(--muted);font-style:italic;">— 尚無行程資料，請先到「行程總覽」新增 —</div>`;
    if (count) count.textContent = '0';
    return;
  }

  const lastIdx = itineraryData.length - 1;

  grid.innerHTML = itineraryData.map((day, di) => {
    const periods = (day.periods || []).map(p => {
      const items = (p.events || []).map(ev => {
        const dot = CARD_TYPE_DOT[ev.type] || '#999';
        return `<div class="item"><div class="item-dot" style="background:${dot}"></div><div class="item-text">${ev.name||''}${ev.note ? `<div class="item-sub">${ev.note}</div>` : ''}</div></div>`;
      }).join('');
      return `<div class="mini-card-period">${p.title||''}</div>${items}`;
    }).join('');

    // 出發日附上「去程」航班資訊，回程日附上「回程」航班資訊（同一天則兩者皆顯示）
    const flightLines = [];
    if (di === 0)       { const l = cardsFlightLine('out'); if (l) flightLines.push(l); }
    if (di === lastIdx) { const l = cardsFlightLine('ret'); if (l) flightLines.push(l); }
    const flightHtml = flightLines.map(l => `<div style="opacity:0.6;font-size:0.65rem;">${l}</div>`).join('');

    return `<div class="mini-card">
      <div class="mini-card-header">
        <div class="day-big">${day.day||''}</div>
        <div class="day-info"><div>${day.sub||''}</div>${flightHtml}</div>
      </div>
      <div class="mini-card-body">${periods}</div>
    </div>`;
  }).join('');

  if (count) count.textContent = String(itineraryData.length);
}
function itinEdit(di, pi, ei, field, value) {
  if (itineraryData[di]?.periods[pi]?.events[ei]) {
    itineraryData[di].periods[pi].events[ei][field] = value;
  }
}
/* ── ▲▼ 按鈕移動（手機用）：到時段頭尾時自動跨到相鄰時段 ── */
function itinMoveEvent(di, pi, ei, dir) {
  const periods = itineraryData[di]?.periods; if (!periods) return;
  const evs = periods[pi].events;
  const [item] = evs.splice(ei, 1);
  if (dir < 0) {
    if (ei > 0) evs.splice(ei - 1, 0, item);
    else if (pi > 0) periods[pi - 1].events.push(item);
    else evs.splice(0, 0, item);
  } else {
    if (ei < evs.length) evs.splice(ei + 1, 0, item);
    else if (pi < periods.length - 1) periods[pi + 1].events.unshift(item);
    else evs.push(item);
  }
  itineraryRender();
}
/* ── 事件拖曳排序（可跨時段，限同一天） ── */
var itinDragSrc = null;
function itinDragStart(ev, di, pi, ei) {
  itinDragSrc = { di, pi, ei };
  ev.dataTransfer.effectAllowed = 'move';
  try { ev.dataTransfer.setData('text/plain', 'itin'); } catch(_) {}
  const el = ev.currentTarget; setTimeout(() => { el.style.opacity = '0.4'; }, 0);
}
function itinDragOver(ev, el) {
  if (!itinDragSrc) return;
  ev.preventDefault(); ev.dataTransfer.dropEffect = 'move';
  el.style.outline = '2px dashed #6b7c5e';
}
function itinDragEnd(el) { itinDragSrc = null; el.style.opacity = ''; el.draggable = false; el.style.outline = ''; }
function itinDrop(ev, di, pi, ei, el) {
  ev.preventDefault(); el.style.outline = '';
  const s = itinDragSrc; itinDragSrc = null;
  if (!s || s.di !== di) return;
  if (s.pi === pi && s.ei === ei) return;
  const from = itineraryData[di].periods[s.pi].events;
  const [item] = from.splice(s.ei, 1);
  const to = itineraryData[di].periods[pi].events;
  let idx = ei;
  if (s.pi === pi && s.ei < ei) idx = ei;   // 往後拖：放到目標之後
  to.splice(idx, 0, item);
  itineraryRender();
}
function itinEditPeriod(di, pi, field, value) {
  if (itineraryData[di]?.periods[pi]) itineraryData[di].periods[pi][field] = value;
}
function itinEditDay(di, field, value) {
  if (itineraryData[di]) itineraryData[di][field] = value;
}

function itinAddEvent(di, pi) {
  itineraryData[di]?.periods[pi]?.events.push({ type:'景點', name:'', note:'' });
  itineraryRender();
}
function itinDeleteEvent(di, pi, ei) {
  itineraryData[di]?.periods[pi]?.events.splice(ei, 1);
  itineraryRender();
}
function itinAddPeriod(di) {
  itineraryData[di]?.periods.push({ title:'新時段', events:[{ type:'景點', name:'', note:'' }] });
  itineraryRender();
}
function itinDeletePeriod(di, pi) {
  if (!confirm('確定刪除此時段及其所有事件？')) return;
  itineraryData[di]?.periods.splice(pi, 1);
  itineraryRender();
}
function itinAddDay() {
  itineraryData.push({ day:`D${itineraryData.length+1}`, sub:'', periods:[{ title:'全日', events:[{ type:'景點', name:'', note:'' }] }] });
  itineraryRender();
  document.querySelector('#itinerary-main .day-block:last-child')?.scrollIntoView({ behavior:'smooth', block:'start' });
}
function itinDeleteDay(di) {
  if (!confirm(`確定刪除「${itineraryData[di]?.day||'此天'}」的所有行程？`)) return;
  itineraryData.splice(di, 1);
  itineraryRender();
}

async function itinerarySave() {
  await itineraryPush();
  savedBtnFeedback('itin-edit-btn');
}

async function itineraryToggleEdit() {
  itineraryEditMode = !itineraryEditMode;
  const btn     = document.getElementById('itin-edit-btn');
  const toolbar = document.getElementById('itin-edit-toolbar');
  if (itineraryEditMode) {
    if (btn)     { btn.textContent = '✓ 完成'; btn.style.background = 'var(--ink)'; btn.style.color = '#f0c040'; }
    if (toolbar) toolbar.style.display = 'flex';
  } else {
    await itineraryPush();
    if (btn)     { btn.textContent = '✏ 編輯'; btn.style.background = 'transparent'; btn.style.color = 'var(--ink)'; }
    if (toolbar) toolbar.style.display = 'none';
  }
  itineraryRender();
}

/* ══════════════════════════════════════════════════════════════
   7. 航班資訊
   ══════════════════════════════════════════════════════════════ */
var flightEditMode = false;

function flightApplyData(d) {
  if (!d) return;
  ['out-num','out-dep','out-dep-ap','out-arr','out-arr-ap','ret-num','ret-dep','ret-dep-ap','ret-arr','ret-arr-ap'].forEach(k => {
    const key = k.replace(/-/g,'_');
    const el = document.getElementById('f-' + k);
    if (d[key] && el) el.textContent = d[key];
  });
  if (d.out_info) { const el = document.getElementById('f-out-info'); if (el) el.innerHTML = d.out_info; }
  if (d.ret_info) { const el = document.getElementById('f-ret-info'); if (el) el.innerHTML = d.ret_info; }
}

function flightReadDom() {
  const data = {};
  ['out-num','out-dep','out-dep-ap','out-arr','out-arr-ap','ret-num','ret-dep','ret-dep-ap','ret-arr','ret-arr-ap'].forEach(k => {
    data[k.replace(/-/g,'_')] = document.getElementById('f-' + k)?.textContent;
  });
  data.out_info = document.getElementById('f-out-info')?.innerHTML;
  data.ret_info = document.getElementById('f-ret-info')?.innerHTML;
  return data;
}

async function flightPushToFirebase() {
  const e = EC();
  const doc = e.doc('flight');
  if (!doc) return;
  await pushToFirebase(doc, { info: flightReadDom() }, 'flight-sync-status', e.lsKey('flight'));
  cardsRender();
}

async function flightLoad() {
  const e = EC();
  const doc = e.doc('flight');
  // 舊版只存在 localStorage，先讀出來當作離線 fallback ／ 首次搬移的資料來源
  let localData = null;
  try { const s = localStorage.getItem(e.lsKey('flight')); if (s) localData = JSON.parse(s); } catch(_) {}

  if (!doc) { flightApplyData(localData); cardsRender(); return; }

  setStatus('flight-sync-status', '⏳ 同步中…', '#b8860b');
  try {
    const snap = await doc.get();
    if (snap.exists && snap.data().info) {
      flightApplyData(snap.data().info);
      setStatus('flight-sync-status', '✓ 已同步', '#27ae60');
    } else if (localData) {
      // Firestore 尚無資料，但本機還留著舊資料 → 套用後自動搬移到雲端
      flightApplyData(localData);
      await pushToFirebase(doc, { info: localData }, 'flight-sync-status', e.lsKey('flight'));
    } else {
      setStatus('flight-sync-status', '✓ 已同步', '#27ae60');
    }
  } catch(_) {
    flightApplyData(localData);
    setStatus('flight-sync-status', '📭 離線模式', '#c0392b');
  }
  cardsRender();
}

function flightToggleEdit() {
  flightEditMode = !flightEditMode;
  const panel   = document.getElementById('flight-edit-panel');
  const display = document.getElementById('flight-display');
  const btn     = document.getElementById('flight-edit-btn');
  if (flightEditMode) {
    ['out-num','out-dep','out-dep-ap','out-arr','out-arr-ap','ret-num','ret-dep','ret-dep-ap','ret-arr','ret-arr-ap'].forEach(k => {
      const inp = document.getElementById('ei-' + k);
      const src = document.getElementById('f-' + k);
      if (inp && src) inp.value = src.textContent.trim();
    });
    const oi = document.getElementById('ei-out-info'); const os = document.getElementById('f-out-info');
    if (oi && os) oi.value = os.innerHTML.replace(/<br>/g, '\n').trim();
    const ri = document.getElementById('ei-ret-info'); const rs = document.getElementById('f-ret-info');
    if (ri && rs) ri.value = rs.innerHTML.replace(/<br>/g, '\n').trim();
    if (panel) panel.style.display = 'block';
    if (display) display.style.display = 'none';
    if (btn) { btn.textContent = '✕ 取消'; btn.style.color = 'var(--red)'; btn.style.borderColor = 'var(--red)'; }
  } else {
    if (panel) panel.style.display = 'none';
    if (display) display.style.display = 'grid';
    if (btn) { btn.textContent = '✏ 編輯'; btn.style.color = 'var(--ink)'; btn.style.borderColor = 'var(--ink)'; }
  }
}

async function flightSave() {
  ['out-num','out-dep','out-arr','ret-num','ret-dep','ret-arr'].forEach(k => {
    const src = document.getElementById('ei-' + k);
    const dst = document.getElementById('f-' + k);
    if (src && dst) dst.textContent = src.value.trim() || '—';
  });
  ['out-dep-ap','out-arr-ap','ret-dep-ap','ret-arr-ap'].forEach(k => {
    const src = document.getElementById('ei-' + k);
    const dst = document.getElementById('f-' + k);
    if (src && dst) dst.textContent = src.value.trim().toUpperCase() || '—';
  });
  ['out-info','ret-info'].forEach(k => {
    const src = document.getElementById('ei-' + k);
    const dst = document.getElementById('f-' + k);
    if (src && dst) dst.innerHTML = src.value.trim().replace(/\n/g, '<br>');
  });
  flightEditMode = true; flightToggleEdit();
  await flightPushToFirebase();
}

/* ══════════════════════════════════════════════════════════════
   7b. 標題區地圖連結（最多 5 個，自訂名稱＋網址，跨裝置同步）
   ══════════════════════════════════════════════════════════════ */
var mapLinksData = []; // [ { label, url } ]
const MAP_LINKS_MAX = 5;

function mapEsc(t) {
  return String(t == null ? '' : t).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function mapNormalizeUrl(u) {
  u = (u || '').trim();
  if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  return /^https?:\/\//i.test(u) ? u : '';
}

function mapLinksInjectUI() {
  if (document.getElementById('map-links')) return;
  const header = document.querySelector('header');
  if (!header) return;
  const style = document.createElement('style');
  style.textContent = `
    #map-links { position:absolute; right:2rem; bottom:1rem; display:flex; flex-wrap:wrap; justify-content:flex-end; gap:0.4rem; max-width:min(380px,40%); z-index:2; }
    #map-links a, #map-links button.map-edit, #map-links button.map-add {
      font-family:'DM Mono',monospace; font-size:0.68rem; letter-spacing:0.06em; text-decoration:none;
      color:var(--gold); border:1px solid rgba(184,134,11,0.55); background:rgba(0,0,0,0.25);
      padding:0.3em 0.8em; border-radius:3px; cursor:pointer; transition:all 0.15s; white-space:nowrap;
    }
    #map-links a:hover, #map-links button:hover { background:var(--gold); color:var(--ink); }
    #map-links button.map-add { border-style:dashed; opacity:0.75; }
    #map-links button.map-edit { padding:0.3em 0.55em; opacity:0.7; }
    @media (max-width:600px) {
      #map-links { position:static; max-width:none; justify-content:flex-end; margin-top:0.8rem; }
    }
    @media print { #map-links { display:none; } }
    #map-modal { display:none; position:fixed; inset:0; background:rgba(0,0,0,0.55); z-index:9999; align-items:center; justify-content:center; padding:1rem; }
    #map-modal .map-box { background:white; border-radius:10px; width:min(560px,100%); max-height:90vh; overflow:auto; padding:1.3rem 1.4rem; color:var(--ink); text-align:left; }
    #map-modal .map-row { display:flex; gap:0.4rem; margin-bottom:0.5rem; align-items:center; }
    #map-modal input { font-size:0.85rem; border:1.5px solid #ddd; border-radius:5px; padding:0.45rem 0.6rem; min-width:0; }
    #map-modal input.map-label { width:30%; flex-shrink:0; }
    #map-modal input.map-url { flex:1; }
  `;
  document.head.appendChild(style);
  const box = document.createElement('div');
  box.id = 'map-links';
  header.appendChild(box);
  const modal = document.createElement('div');
  modal.id = 'map-modal';
  modal.addEventListener('click', ev => { if (ev.target === modal) mapLinksCloseModal(); });
  document.body.appendChild(modal);
}

function mapLinksRender() {
  mapLinksInjectUI();
  const box = document.getElementById('map-links');
  if (!box) return;
  const links = mapLinksData.map(l => {
    const url = mapNormalizeUrl(l.url);
    return url ? `<a href="${mapEsc(url)}" target="_blank" rel="noopener noreferrer" title="${mapEsc(url)}" onclick="return mapLinksClick(event,this)">🗺 ${mapEsc(l.label || '地圖')}</a>` : '';
  }).join('');
  box.innerHTML = links
    ? links + `<button class="map-edit" onclick="mapLinksOpenModal()" title="編輯地圖連結">✏</button>`
    : `<button class="map-add" onclick="mapLinksOpenModal()">＋ 設定地圖連結</button>`;
}

/* ── 圖片連結：在頁面內以放大預覽開啟（主畫面 App 模式下新分頁無法關閉，故不離開網站） ── */
function mapIsStandalone() {
  try { return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; } catch(_) { return false; }
}
function mapIsImageUrl(u) {
  try { return /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i.test(new URL(u).pathname); } catch(_) { return false; }
}
function mapLinksClick(ev, a) {
  const url = a.getAttribute('href');
  const title = a.textContent.replace('🗺','').trim();
  // 圖片網址：一律在頁面內放大預覽
  if (mapIsImageUrl(url)) { ev.preventDefault(); mapLinksShowViewer(url, title, 'img'); return false; }
  // 主畫面 App 模式：新分頁無法關閉，改在頁面內開啟（內嵌視窗＋關閉鈕），不離開本網站
  if (mapIsStandalone()) { ev.preventDefault(); mapLinksShowViewer(url, title, 'page'); return false; }
  return true; // 一般瀏覽器：照常開新分頁
}
function mapLinksShowViewer(url, title, kind) {
  let v = document.getElementById('map-viewer');
  if (!v) {
    v = document.createElement('div');
    v.id = 'map-viewer';
    v.style.cssText = 'position:fixed;inset:0;background:#111;z-index:10000;display:none;flex-direction:column;';
    document.body.appendChild(v);
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape') mapLinksCloseViewer(); });
  }
  const bar = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;padding:calc(env(safe-area-inset-top,0px) + 0.6rem) 0.9rem 0.6rem;color:white;flex-shrink:0;">
      <span style="font-size:0.9rem;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">🗺 ${mapEsc(title)}</span>
      <span style="display:flex;gap:0.5rem;flex-shrink:0;">
        <a href="${mapEsc(url)}" target="_blank" rel="noopener noreferrer" title="用瀏覽器另開" style="background:rgba(255,255,255,0.18);color:white;border-radius:20px;padding:0.5rem 0.9rem;font-size:0.85rem;text-decoration:none;">↗</a>
        <button onclick="mapLinksCloseViewer()" style="background:white;color:#222;border:none;border-radius:20px;padding:0.5rem 1.1rem;font-size:0.9rem;font-weight:700;cursor:pointer;">✕ 關閉</button>
      </span>
    </div>`;
  if (kind === 'img') {
    v.onclick = ev => { if (ev.target === v || ev.target.id === 'map-viewer-body') mapLinksCloseViewer(); };
    v.innerHTML = bar + `
      <div id="map-viewer-body" style="flex:1;overflow:auto;-webkit-overflow-scrolling:touch;text-align:center;padding:0.5rem 0.5rem calc(env(safe-area-inset-bottom,0px) + 1rem);">
        <img id="map-viewer-img" src="${mapEsc(url)}" alt="${mapEsc(title)}" style="max-width:100%;height:auto;border-radius:4px;background:white;" onclick="this.style.maxWidth = this.style.maxWidth === 'none' ? '100%' : 'none'">
        <div id="map-viewer-err" style="display:none;color:white;padding:2.5rem 1rem;font-size:0.9rem;line-height:1.8;">無法載入這張圖片，請確認網址是否正確，或點右上角 ↗ 改用瀏覽器開啟。</div>
      </div>`;
    const img = v.querySelector('#map-viewer-img');
    img.onerror = () => { img.style.display = 'none'; v.querySelector('#map-viewer-err').style.display = 'block'; };
  } else {
    v.onclick = null;
    v.innerHTML = bar + `
      <iframe src="${mapEsc(url)}" title="${mapEsc(title)}" style="flex:1;width:100%;border:0;background:white;"></iframe>
      <div style="color:rgba(255,255,255,0.55);font-size:0.7rem;text-align:center;padding:0.35rem 0.5rem calc(env(safe-area-inset-bottom,0px) + 0.35rem);">若畫面空白，請點右上角 ↗ 改用瀏覽器開啟（之後從螢幕底部往上滑可回到本網站）</div>`;
  }
  v.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}
function mapLinksCloseViewer() {
  const v = document.getElementById('map-viewer');
  if (v) v.style.display = 'none';
  document.body.style.overflow = '';
}

async function mapLinksLoad() {
  mapLinksInjectUI();
  const e = EC();
  const doc = e.doc('maplinks');
  try { const s = localStorage.getItem(e.lsKey('maplinks')); if (s) mapLinksData = JSON.parse(s); } catch(_) {}
  mapLinksRender();
  if (!doc) return;
  try {
    const snap = await doc.get();
    if (snap.exists && Array.isArray(snap.data().items)) {
      mapLinksData = snap.data().items;
      try { localStorage.setItem(e.lsKey('maplinks'), JSON.stringify(mapLinksData)); } catch(_) {}
    }
  } catch(_) {}
  mapLinksRender();
}

function mapLinksRowHtml(l) {
  return `<div class="map-row">
    <input class="map-label" type="text" maxlength="20" placeholder="名稱（例：行程地圖）" value="${mapEsc(l.label)}">
    <input class="map-url" type="url" placeholder="https://…（網頁或圖片網址）" value="${mapEsc(l.url)}">
    <button type="button" onclick="mapLinksRemoveRow(this)" title="刪除" style="background:none;border:none;cursor:pointer;color:#bbb;font-size:1rem;">✕</button>
  </div>`;
}
function mapLinksOpenModal() {
  const modal = document.getElementById('map-modal');
  if (!modal) return;
  const rows = (mapLinksData.length ? mapLinksData : [{label:'',url:''}]).map(mapLinksRowHtml).join('');
  modal.innerHTML = `<div class="map-box">
    <div style="font-weight:900;font-size:1rem;margin-bottom:0.3rem;">🗺 地圖連結設定</div>
    <div style="font-size:0.75rem;color:#888;margin-bottom:0.9rem;">最多 ${MAP_LINKS_MAX} 個，可連到網頁或圖片，點擊會在新分頁開啟。名稱留空的列不會儲存。</div>
    <div id="map-rows">${rows}</div>
    <button type="button" id="map-add-row" onclick="mapLinksAddRow()" style="font-size:0.78rem;border:1px dashed #bbb;background:none;border-radius:5px;padding:0.35rem 0.8rem;cursor:pointer;color:#666;margin-top:0.2rem;">＋ 新增一個連結</button>
    <div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:1.1rem;">
      <button type="button" onclick="mapLinksCloseModal()" style="background:none;border:1px solid #ccc;color:#888;border-radius:5px;padding:0.5rem 1rem;font-size:0.82rem;cursor:pointer;">取消</button>
      <button type="button" onclick="mapLinksSave()" style="background:var(--gold);color:white;border:none;border-radius:5px;padding:0.5rem 1.2rem;font-size:0.82rem;cursor:pointer;">儲存</button>
    </div>
  </div>`;
  modal.style.display = 'flex';
  mapLinksSyncAddBtn();
}
function mapLinksCloseModal() {
  const modal = document.getElementById('map-modal');
  if (modal) modal.style.display = 'none';
}
function mapLinksSyncAddBtn() {
  const n = document.querySelectorAll('#map-rows .map-row').length;
  const btn = document.getElementById('map-add-row');
  if (btn) btn.style.display = n >= MAP_LINKS_MAX ? 'none' : '';
}
function mapLinksAddRow() {
  const wrap = document.getElementById('map-rows');
  if (!wrap || wrap.querySelectorAll('.map-row').length >= MAP_LINKS_MAX) return;
  wrap.insertAdjacentHTML('beforeend', mapLinksRowHtml({label:'',url:''}));
  mapLinksSyncAddBtn();
  wrap.querySelector('.map-row:last-child .map-label')?.focus();
}
function mapLinksRemoveRow(btn) {
  btn.closest('.map-row')?.remove();
  mapLinksSyncAddBtn();
}
async function mapLinksSave() {
  const items = [];
  const bad = [];
  document.querySelectorAll('#map-rows .map-row').forEach(row => {
    const label = row.querySelector('.map-label').value.trim();
    const raw = row.querySelector('.map-url').value.trim();
    if (!label && !raw) return;
    const url = mapNormalizeUrl(raw);
    if (!url) { bad.push(label || raw || '(未命名)'); return; }
    items.push({ label: label || '地圖', url });
  });
  if (bad.length) { alert('以下連結網址無效（需為 http/https 網址）：\n' + bad.join('、')); return; }
  mapLinksData = items.slice(0, MAP_LINKS_MAX);
  mapLinksCloseModal();
  mapLinksRender();
  const e = EC();
  const doc = e.doc('maplinks');
  try { localStorage.setItem(e.lsKey('maplinks'), JSON.stringify(mapLinksData)); } catch(_) {}
  if (doc) {
    try { await doc.set({ items: mapLinksData, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }); }
    catch(_) { alert('雲端儲存失敗，已暫存在本機，稍後請再試一次。'); }
  }
}

/* ══════════════════════════════════════════════════════════════
   8. 頁面載入：初始化所有 editors
   ══════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', function() {
  // 小筆記 modal 點背景關閉
  document.getElementById('notes-modal')?.addEventListener('click', function(e) {
    if (e.target === this) notesCloseModal();
  });

  // 載入所有 editors
  flightLoad();
  foodLoad();
  transLoad();
  hotelLoad();
  notesLoad();
  spotsLoad();
  itineraryLoad();
  prepLoad();
  mapLinksLoad();
});


/* ── 隨身小卡：交通／美食 ── */
function cardsExtraRender() {
  const sec = document.getElementById('card-section');
  const tg = document.getElementById('card-trans'), fg = document.getElementById('card-food');
  if (!sec || !tg || !fg) return;
  const on = id => { const c = document.getElementById(id); return !c || c.checked; };
  sec.classList.toggle('hide-itin', !on('cs-itin'));
  sec.classList.toggle('hide-trans', !on('cs-trans'));
  sec.classList.toggle('hide-food', !on('cs-food'));
  const esc = v => String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;');
  const days = EC().days;
  const fmtT = t => { if (!t) return ''; const d = String(t).replace(/\D/g,''); return d.length >= 4 ? d.slice(0,2)+':'+d.slice(2,4) : t; };
  const dayInfo = d => { const it = (itineraryData||[]).find(x => x.day === d); return it && it.sub ? it.sub : ''; };
  const build = (rows, rowHtml, empty) => {
    const by = {}; rows.forEach(r => { (by[r.day||'—'] = by[r.day||'—'] || []).push(r); });
    const keys = days.filter(d => by[d]).concat(Object.keys(by).filter(k => !days.includes(k)));
    if (!keys.length) return `<div style="grid-column:1/-1;color:var(--muted);font-style:italic;padding:1rem;text-align:center;">${empty}</div>`;
    return keys.map(k => `<div class="mini-card"><div class="mini-card-header"><div class="day-big">${esc(k)}</div><div class="day-info"><div>${esc(dayInfo(k))}</div></div></div><div class="mini-card-body">${by[k].map(rowHtml).join('')}</div></div>`).join('');
  };
  const sortedT = dayOrderSort(transRows, days), sortedF = dayOrderSort(foodRows, days);
  const flight = dir => { try { return typeof cardsFlightLine === 'function' ? cardsFlightLine(dir) : ''; } catch(e) { return ''; } };
  tg.innerHTML = build(sortedT, r => {
    const t = [fmtT(r.depart), fmtT(r.arrive)].filter(Boolean).join(' → ');
    const fare = (parseInt(r.fare)||0) > 0 ? ` · ¥${parseInt(r.fare).toLocaleString()}` : '';
    return `<div class="item"><div class="item-dot" style="background:#2980b9"></div><div class="item-text">${esc(r.dest||r.line||'')}${t ? ` <span style="opacity:.7">${t}</span>` : ''}<div class="item-sub">${esc([r.line, r.route].filter(Boolean).join('｜'))}${fare}${r.note ? '｜'+esc(r.note) : ''}</div></div></div>`;
  }, '— 尚無交通資料 —');
  fg.innerHTML = build(sortedF, r => {
    const items = ['A','B','C'].map(k => r['item'+k]).filter(Boolean).map(esc).join('、');
    const meta = [r.hours, r.pay, r.booked && r.booked !== '不可訂位' ? r.booked : ''].filter(Boolean).map(esc).join('｜');
    return `<div class="item"><div class="item-dot" style="background:#c0392b"></div><div class="item-text">${esc(r.name||'')}<div class="item-sub">${meta}${items ? (meta?'｜':'')+items : ''}${r.note ? '｜'+esc(r.note) : ''}</div></div></div>`;
  }, '— 尚無美食資料 —');
}
(function(){
  ['cardsRender','transRender','foodRender'].forEach(n => {
    const f = window[n]; if (typeof f !== 'function') return;
    window[n] = function() { const r = f.apply(this, arguments); try { cardsExtraRender(); } catch(e) {} return r; };
  });
  window.addEventListener('beforeprint', () => { try { cardsExtraRender(); } catch(e) {} });
})();
