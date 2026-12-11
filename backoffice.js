import { supabase, fmtMoney, fmtWeight } from './config.js';
import { withBusy, showToast, uiAlert, uiConfirm, uiPrompt } from './ui.js';
import { getTodayStr, buildEffectiveTimestamp } from './pos-app.js';
import { triggerPrintAndDrawer, kickDrawerOnly } from './printer.js';

let catChartInstance = null;
let flowChartInstance = null;
let editingItemId = null;
let editorVariants = [];
let allBillsRows = [];
let allSellRows = [];
let activeSettingsSubtab = 'items';

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const filters = {
  bills:     { mode: 'day', date: '', month: '', year: '' },
  sell:      { mode: 'month', date: '', month: '', year: '' },
  dashboard: { mode: 'month', date: '', month: '', year: '' }
};

function initDefaultFilters() {
  const today = getTodayStr();
  const ym = today.slice(0, 7);
  const yr = today.slice(0, 4);
  Object.keys(filters).forEach((k) => {
    filters[k].date = today;
    filters[k].month = ym;
    filters[k].year = yr;
  });
}

function getPeriodRange(f) {
  if (f.mode === 'day') {
    const d = f.date || getTodayStr();
    return {
      startISO: `${d}T00:00:00+07:00`,
      endISO: `${d}T23:59:59.999+07:00`,
      label: `วันที่ ${new Date(`${d}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })}`
    };
  }
  if (f.mode === 'month') {
    const [y, m] = (f.month || getTodayStr().slice(0, 7)).split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const mm = String(m).padStart(2, '0');
    return {
      startISO: `${y}-${mm}-01T00:00:00+07:00`,
      endISO: `${y}-${mm}-${String(lastDay).padStart(2, '0')}T23:59:59.999+07:00`,
      label: `เดือน ${TH_MONTHS[m - 1]} ${y + 543}`,
      year: y,
      month: m,
      daysInMonth: lastDay
    };
  }
  const y = Number(f.year || getTodayStr().slice(0, 4));
  return {
    startISO: `${y}-01-01T00:00:00+07:00`,
    endISO: `${y}-12-31T23:59:59.999+07:00`,
    label: `ปี พ.ศ. ${y + 543}`,
    year: y
  };
}

function renderFilterControl(scope, containerId) {
  const f = filters[scope];
  const el = document.getElementById(containerId);
  if (!el) return;

  const curYear = Number(getTodayStr().slice(0, 4));
  const yearOpts = [curYear, curYear - 1, curYear - 2]
    .map((y) => `<option value="${y}" ${Number(f.year) === y ? 'selected' : ''}>ปี ${y + 543}</option>`)
    .join('');

  let pickerHtml = '';
  if (f.mode === 'day') {
    pickerHtml = `<input type="date" value="${f.date}" onchange="changeFilterValue('${scope}', this.value)" class="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-white" />`;
  } else if (f.mode === 'month') {
    pickerHtml = `<input type="month" value="${f.month}" onchange="changeFilterValue('${scope}', this.value)" class="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-white" />`;
  } else {
    pickerHtml = `<select onchange="changeFilterValue('${scope}', this.value)" class="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-xs text-white">${yearOpts}</select>`;
  }

  const btnCls = (m) => (f.mode === m ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white');

  el.innerHTML = `
    <div class="inline-flex bg-slate-950 border border-slate-800 rounded-xl p-0.5 text-xs font-medium">
      <button onclick="changeFilterMode('${scope}', 'day')" class="px-2.5 py-1 rounded-lg ${btnCls('day')}">วัน</button>
      <button onclick="changeFilterMode('${scope}', 'month')" class="px-2.5 py-1 rounded-lg ${btnCls('month')}">เดือน</button>
      <button onclick="changeFilterMode('${scope}', 'year')" class="px-2.5 py-1 rounded-lg ${btnCls('year')}">ปี</button>
    </div>
    ${pickerHtml}
  `;
}

export function initBackoffice({ state, loadInitialData, renderCart }) {
  initDefaultFilters();

  window.changeFilterMode = (scope, mode) => {
    filters[scope].mode = mode;
    refreshByScope(scope);
  };

  window.changeFilterValue = (scope, val) => {
    const f = filters[scope];
    if (f.mode === 'day') f.date = val;
    else if (f.mode === 'month') f.month = val;
    else f.year = val;
    refreshByScope(scope);
  };

  function refreshByScope(scope) {
    if (scope === 'bills') withBusy('กำลังโหลดประวัติบิล...', window.loadBillsView);
    if (scope === 'sell') withBusy('กำลังโหลดประวัติส่งขาย...', window.loadSellView);
    if (scope === 'dashboard') withBusy('กำลังคำนวณภาพรวม...', window.loadDashboardView);
  }

  window.loadBillsView = async () => {
    renderFilterControl('bills', 'bills-filter-bar');
    const range = getPeriodRange(filters.bills);

    const { data: bills } = await supabase
      .from('transactions')
      .select('*, transaction_items(tare_kg, net_weight_kg, unit_price, subtotal, variant_name, custom_item_name, items(name))')
      .eq('tx_type', 'BUY')
      .gte('created_at', range.startISO)
      .lte('created_at', range.endISO)
      .order('created_at', { ascending: false })
      .limit(1000);

    allBillsRows = bills || [];
    const activeBills = allBillsRows.filter((b) => b.status === 'COMPLETED');
    const sumBuy = activeBills.reduce((s, b) => s + Number(b.total_amount), 0);
    const sumKg = activeBills.reduce((s, b) => s + Number(b.total_weight_kg), 0);
    document.getElementById('bills-filter-summary').textContent =
      `${range.label} · ${activeBills.length} บิล · ${fmtWeight(sumKg)} กก. · รวม ${fmtMoney(sumBuy)} ฿`;

    window.renderBillsPage();
  };

  window.renderBillsPage = () => {
    const list = document.getElementById('bills-list');
    if (!list) return;
    const q = (document.getElementById('bills-search')?.value || '').trim().toLowerCase();

    const filtered = allBillsRows.filter((b) => {
      if (!q) return true;
      return b.bill_no.toLowerCase().includes(q) || (b.customer_or_factory_name || '').toLowerCase().includes(q);
    });

    if (!filtered.length) {
      list.innerHTML = `<div class="bg-slate-950 border border-slate-800 rounded-2xl text-slate-500 text-xs py-12 text-center">ไม่พบบิลรับซื้อในช่วงเวลานี้</div>`;
      return;
    }

    list.innerHTML = filtered.map((b) => {
      const isVoid = b.status === 'VOIDED';
      const dtStr = new Date(b.created_at).toLocaleString('th-TH', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      const summary = (b.transaction_items || []).map((ti) => {
        const label = ti.items?.name ? (ti.variant_name ? `${ti.items.name}-${ti.variant_name}` : ti.items.name) : ti.custom_item_name;
        return `${label} (${fmtWeight(ti.net_weight_kg)} กก.)`;
      }).join(', ');

      return `
        <div class="bg-slate-950 border ${isVoid ? 'border-red-900/40 opacity-50' : 'border-slate-800'} rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
              <span>${b.bill_no}</span>
              <span class="text-xs font-normal text-slate-400">${dtStr}</span>
              ${b.customer_or_factory_name ? `<span class="text-xs text-sky-400 font-normal">${b.customer_or_factory_name}</span>` : ''}
              ${isVoid ? `<span class="bg-red-500/20 text-red-400 text-[10px] px-2 py-0.5 rounded">ยกเลิก: ${b.void_reason || '-'}</span>` : ''}
            </div>
            <div class="text-xs text-slate-400 mt-1 truncate">${summary}</div>
          </div>
          <div class="flex items-center gap-2 ml-auto shrink-0">
            <span class="text-base font-bold mr-1 ${isVoid ? 'line-through text-slate-500' : 'text-emerald-400'}">${fmtMoney(b.total_amount)} ฿</span>
            ${!isVoid ? `
              <button onclick="reprintBill('${b.id}')" class="active-press bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1.5 rounded-lg text-xs font-medium">พิมพ์ซ้ำ</button>
              <button onclick='editBillToPos(${JSON.stringify(b.id)}, ${JSON.stringify(b.created_at)})' class="active-press bg-slate-800 hover:bg-slate-700 text-amber-300 px-2.5 py-1.5 rounded-lg text-xs font-medium">แก้ไข</button>
              <button onclick="voidBill('${b.id}', '${b.bill_no}')" class="active-press bg-slate-800 hover:bg-red-950 text-red-400 px-2.5 py-1.5 rounded-lg text-xs font-medium">ยกเลิก</button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  };

  window.reprintBill = async (txId) => {
    const bill = allBillsRows.find((r) => r.id === txId);
    if (!bill) return;
    const items = (bill.transaction_items || []).map((ti) => ({
      name: ti.items?.name ? (ti.variant_name ? `${ti.items.name} (${ti.variant_name})` : ti.items.name) : ti.custom_item_name,
      net_weight_kg: Number(ti.net_weight_kg),
      tare_kg: Number(ti.tare_kg || 0),
      unit_price: Number(ti.unit_price),
      subtotal: Number(ti.subtotal)
    }));
    await triggerPrintAndDrawer({
      bill_no: bill.bill_no,
      created_at: bill.created_at,
      customer_name: bill.customer_or_factory_name,
      cashier_name: state.currentUser?.full_name || '',
      total_weight_kg: Number(bill.total_weight_kg),
      total_amount: Number(bill.total_amount),
      items,
      is_reprint: true
    }, { openDrawer: false });
  };

  window.voidBill = async (txId, billNo) => {
    const reason = await uiPrompt(`ยกเลิกบิล ${billNo}`, 'ระบุสาเหตุ เช่น คีย์น้ำหนักผิด');
    if (!reason || !reason.trim()) return;

    await withBusy('กำลังยกเลิกบิล...', async () => {
      const { error } = await supabase.rpc('void_transaction_pin', { p_user_id: state.currentUser.id, p_tx_id: txId, p_reason: reason.trim() });
      if (error) return uiAlert('ยกเลิกบิลไม่ได้', error.message, 'error');
      await window.loadBillsView();
      showToast(`ยกเลิกบิล ${billNo} เรียบร้อย`, 'success');
    });
  };

  window.editBillToPos = async (txId, origCreatedAt) => {
    const reason = await uiPrompt('แก้ไขบิล (ดึงกลับไปหน้าชั่ง)', 'ระบุสาเหตุที่แก้ไข');
    if (!reason || !reason.trim()) return;

    await withBusy('กำลังดึงรายการกลับมาหน้าชั่ง...', async () => {
      const { error } = await supabase.rpc('void_transaction_pin', { p_user_id: state.currentUser.id, p_tx_id: txId, p_reason: `แก้ไขบิล: ${reason.trim()}` });
      if (error) return uiAlert('ไม่สามารถดึงบิลแก้ไขได้', error.message, 'error');

      const { data: fullItems } = await supabase.from('transaction_items').select('*, items(name, default_buy_price)').eq('tx_id', txId);
      state.cart = (fullItems || []).map((fi) => {
        const baseName = fi.items?.name || fi.custom_item_name;
        const fullName = fi.variant_name ? `${baseName} (${fi.variant_name})` : baseName;
        return {
          item_id: fi.item_id || '',
          base_name: baseName,
          variant_name: fi.variant_name || null,
          name: fullName,
          custom_name: fi.custom_item_name,
          custom_cat_id: fi.custom_category_id,
          weight_kg: Number(fi.weight_kg),
          tare_kg: Number(fi.tare_kg),
          net_weight_kg: Number(fi.net_weight_kg),
          unit_price: Number(fi.unit_price),
          is_override: fi.is_price_overridden,
          auto_update_price: false,
          subtotal: Number(fi.subtotal)
        };
      });

      if (origCreatedAt) {
        const origDate = new Date(origCreatedAt);
        const offsetMs = origDate.getTimezoneOffset() * 60000;
        document.getElementById('pos-tx-date').value = new Date(origDate.getTime() - offsetMs).toISOString().slice(0, 10);
        window.checkPosBackdateBadge();
      }

      renderCart();
      window.switchTab('pos');
      showToast('ดึงบิลกลับมาแก้ไขที่หน้าชั่งแล้ว', 'info');
    });
  };

  window.updateSellPreview = () => {
    const w = parseFloat(document.getElementById('sell-weight')?.value || 0);
    const p = parseFloat(document.getElementById('sell-price')?.value || 0);
    const total = Math.round(w * p * 100) / 100;
    document.getElementById('sell-total-preview').textContent = `${fmtMoney(total)} ฿`;
  };

  window.loadSellView = async () => {
    await loadInitialData();
    renderFilterControl('sell', 'sell-filter-bar');
    const range = getPeriodRange(filters.sell);

    const dateEl = document.getElementById('sell-date');
    if (dateEl && !dateEl.value) dateEl.value = getTodayStr();

    const sel = document.getElementById('sell-item');
    sel.innerHTML = state.items.map((i) => `<option value="${i.id}">${i.name} (สต็อก ${fmtWeight(i.current_stock_kg)} กก.)</option>`).join('');

    const { data: sells } = await supabase
      .from('transactions')
      .select('*, transaction_items(*, items(name))')
      .eq('tx_type', 'SELL')
      .eq('status', 'COMPLETED')
      .gte('created_at', range.startISO)
      .lte('created_at', range.endISO)
      .order('created_at', { ascending: false })
      .limit(500);

    allSellRows = sells || [];
    const totalAmt = allSellRows.reduce((s, d) => s + Number(d.total_amount), 0);
    const totalKg = allSellRows.reduce((s, d) => s + Number(d.total_weight_kg), 0);
    document.getElementById('sell-filter-summary').textContent =
      `${range.label} · ${allSellRows.length} เที่ยว · ${fmtWeight(totalKg)} กก. · รวม ${fmtMoney(totalAmt)} ฿`;

    const container = document.getElementById('sell-history-list');
    if (!allSellRows.length) {
      container.innerHTML = `<div class="text-slate-500 text-xs text-center py-10">ยังไม่มีรายการขายในช่วงเวลานี้</div>`;
      return;
    }

    container.innerHTML = allSellRows.map((d) => {
      const ti = d.transaction_items?.[0];
      const dtStr = new Date(d.created_at).toLocaleDateString('th-TH', { day: '2-digit', month: 'short', year: '2-digit' });
      return `
        <div class="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-wrap justify-between items-center gap-2">
          <div>
            <div class="text-sm font-semibold text-white flex items-center gap-2">
              <span>${ti?.items?.name || '-'}</span>
              <span class="text-xs font-normal text-slate-400">${dtStr}</span>
              ${d.customer_or_factory_name ? `<span class="text-xs font-normal text-sky-400">${d.customer_or_factory_name}</span>` : ''}
            </div>
            <div class="text-xs text-slate-400 mt-0.5">${fmtWeight(d.total_weight_kg)} กก. × ${fmtMoney(ti?.unit_price)} ฿</div>
          </div>
          <div class="flex items-center gap-3 ml-auto">
            <span class="font-bold text-sm text-emerald-400">${fmtMoney(d.total_amount)} ฿</span>
            <button onclick="deleteSellRecord('${d.id}')" class="text-slate-500 hover:text-red-400 text-xs px-2 py-1 rounded">ลบ</button>
          </div>
        </div>
      `;
    }).join('');
  };

  window.submitSimpleSell = () => {
    const dateVal = document.getElementById('sell-date').value || getTodayStr();
    const itemId = document.getElementById('sell-item').value;
    const weight = parseFloat(document.getElementById('sell-weight').value || 0);
    const price = parseFloat(document.getElementById('sell-price').value || 0);
    const factory = document.getElementById('sell-factory').value.trim() || null;

    if (!itemId || weight <= 0) return showToast('กรุณาเลือกสินค้าและระบุน้ำหนัก', 'warning');

    const totalAmt = Math.round(weight * price * 100) / 100;
    const item = state.items.find((i) => i.id === itemId);
    const avgCost = item && item.current_stock_kg > 0 ? (item.current_total_cost / item.current_stock_kg) : 0;
    const costCut = Math.min(item?.current_total_cost || 0, Math.round(avgCost * weight * 100) / 100);
    const profit = Math.round((totalAmt - costCut) * 100) / 100;
    const billNo = `SELL-${dateVal.replace(/-/g, '').slice(2)}-${Math.floor(1000 + Math.random() * 9000)}`;
    const ts = buildEffectiveTimestamp(dateVal);

    withBusy('กำลังบันทึกการขาย...', async () => {
      const { data: tx, error } = await supabase
        .from('transactions')
        .insert({
          bill_no: billNo,
          tx_type: 'SELL',
          status: 'COMPLETED',
          created_by: state.currentUser.id,
          customer_or_factory_name: factory,
          total_weight_kg: weight,
          total_amount: totalAmt,
          total_cost_snapshot: costCut,
          realized_profit: profit,
          created_at: ts
        })
        .select('id')
        .single();

      if (error) return uiAlert('บันทึกไม่สำเร็จ', error.message, 'error');

      await supabase.from('transaction_items').insert({
        tx_id: tx.id,
        item_id: itemId,
        weight_kg: weight,
        net_weight_kg: weight,
        unit_price: price,
        subtotal: totalAmt,
        cost_snapshot: costCut
      });

      if (item) {
        await supabase.from('items').update({
          current_stock_kg: Math.max(0, Number(item.current_stock_kg) - weight),
          current_total_cost: Math.max(0, Number(item.current_total_cost) - costCut)
        }).eq('id', itemId);
      }

      document.getElementById('sell-weight').value = '';
      document.getElementById('sell-price').value = '';
      document.getElementById('sell-factory').value = '';
      window.updateSellPreview();
      await window.loadSellView();
      showToast('บันทึกการขายเรียบร้อย', 'success');
    });
  };

  window.deleteSellRecord = async (txId) => {
    const ok = await uiConfirm('ลบรายการขายนี้?', 'รายการนี้จะถูกลบออกจากประวัติการขาย', 'warning', 'ลบรายการ');
    if (!ok) return;
    await withBusy('กำลังลบรายการ...', async () => {
      await supabase.from('transactions').delete().eq('id', txId);
      await window.loadSellView();
      showToast('ลบรายการขายแล้ว', 'info');
    });
  };

  window.loadDashboardView = async () => {
    await loadInitialData();
    renderFilterControl('dashboard', 'dash-filter-bar');
    const range = getPeriodRange(filters.dashboard);

    const { data: txs } = await supabase
      .from('transactions')
      .select('*')
      .gte('created_at', range.startISO)
      .lte('created_at', range.endISO)
      .limit(5000);

    const rows = txs || [];
    const sumBuy = rows.filter((t) => t.tx_type === 'BUY' && t.status === 'COMPLETED').reduce((s, t) => s + Number(t.total_amount), 0);
    const sumSell = rows.filter((t) => t.tx_type === 'SELL' && t.status === 'COMPLETED').reduce((s, t) => s + Number(t.total_amount), 0);
    const sumStock = state.items.reduce((s, i) => s + Number(i.current_total_cost || 0), 0);
    const voidCount = rows.filter((t) => t.status === 'VOIDED').length;

    document.getElementById('dash-period-summary').textContent = range.label;
    document.getElementById('kpi-buy').textContent = `${fmtMoney(sumBuy)} ฿`;
    document.getElementById('kpi-sell').textContent = `${fmtMoney(sumSell)} ฿`;
    document.getElementById('kpi-stock').textContent = `${fmtMoney(sumStock)} ฿`;
    document.getElementById('kpi-void').textContent = `${voidCount} ใบ`;
    document.getElementById('chart-flow-title').textContent = `รับซื้อเข้า vs ส่งขายออก (${range.label})`;

    renderOwnerCharts(state.items, rows, filters.dashboard, range);
  };

  window.switchSettingsSubtab = (sub) => {
    activeSettingsSubtab = sub;
    document.querySelectorAll('.subtab-btn').forEach((b) => {
      const active = b.dataset.subtab === sub;
      b.classList.toggle('bg-slate-800', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-slate-400', !active);
    });
    ['items', 'drawer', 'users'].forEach((id) => {
      document.getElementById(`subtab-${id}`)?.classList.toggle('hidden', id !== sub);
    });
  };

  window.loadSettingsView = async () => {
    await loadInitialData();
    window.switchSettingsSubtab(activeSettingsSubtab);
    window.renderSettingsItems();

    const { data: bal } = await supabase.rpc('get_wallet_balances_pin', {
      p_user_id: state.currentUser.id,
      p_shift_id: state.currentShift?.id || null
    });
    if (bal) {
      document.getElementById('ow-drawer').textContent = `${fmtMoney(bal.drawer)} ฿`;
      document.getElementById('ow-safe').textContent = `${fmtMoney(bal.safe)} ฿`;
      document.getElementById('ow-bank').textContent = `${fmtMoney(bal.bank)} ฿`;
    }

    const panel = document.getElementById('shift-panel-content');
    if (!state.currentShift) {
      panel.innerHTML = `
        <input id="open-shift-amt" type="number" inputmode="decimal" placeholder="เงินตั้งต้นในลิ้นชัก (บาท)" class="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-white font-bold mb-2.5" />
        <button onclick="openNewShift()" class="active-press w-full bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-2.5 rounded-xl text-xs">เปิดกะลิ้นชัก</button>
      `;
    } else {
      panel.innerHTML = `
        <div class="text-[11px] text-slate-400 mb-2">เปิดกะเมื่อ ${new Date(state.currentShift.opened_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} (ตั้งต้น ${fmtMoney(state.currentShift.opening_cash)} ฿)</div>
        <input id="close-shift-amt" type="number" inputmode="decimal" placeholder="ยอดเงินสดที่นับได้จริง (บาท)" class="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-white font-bold mb-2.5" />
        <button onclick="closeCurrentShift()" class="active-press w-full bg-red-600 hover:bg-red-500 text-white font-semibold py-2.5 rounded-xl text-xs">ปิดกะลิ้นชัก</button>
      `;
    }

    const { data: users } = await supabase.from('profiles').select('*').order('created_at');
    document.getElementById('owner-users-list').innerHTML = (users || []).map((u) => `
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-3 flex justify-between items-center text-xs">
        <div>
          <span class="font-semibold text-white">${u.full_name}</span>
          <span class="text-slate-400 ml-2">${u.email || ''}</span>
          <span class="ml-2 bg-slate-800 text-slate-300 px-2 py-0.5 rounded text-[10px] uppercase">${u.role}</span>
        </div>
        <button onclick="toggleUserActive('${u.id}', ${!u.is_active})" class="active-press px-3 py-1 rounded-lg font-semibold ${u.is_active ? 'bg-red-950/60 text-red-300' : 'bg-emerald-950/60 text-emerald-300'}">${u.is_active ? 'ระงับสิทธิ์' : 'เปิดใช้'}</button>
      </div>
    `).join('');
  };

  window.renderSettingsItems = () => {
    const q = (document.getElementById('settings-item-search')?.value || '').trim().toLowerCase();
    const list = state.items.filter((it) => !q || it.name.toLowerCase().includes(q) || (it.short_code || '').toLowerCase().includes(q));

    document.getElementById('owner-items-cards').innerHTML = list.map((it) => {
      const variants = Array.isArray(it.sub_variants) ? it.sub_variants : [];
      const varBadges = variants.length
        ? variants.map((v) => `<span class="bg-slate-900 border border-slate-800 text-amber-300 text-[11px] px-2 py-0.5 rounded">${v.name} ${fmtMoney(v.price)}</span>`).join('')
        : `<span class="text-xs text-slate-400">${fmtMoney(it.default_buy_price)} ฿/กก.</span>`;

      return `
        <div class="bg-slate-950 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
          <div class="space-y-1 flex-1 min-w-[200px]">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full" style="background:${it.categories?.color_hex || '#475569'}"></span>
              <span class="font-semibold text-sm text-white">${it.name}</span>
              <span class="text-xs text-slate-500">${it.categories?.name || '-'}</span>
            </div>
            <div class="flex flex-wrap gap-1.5">${varBadges}</div>
          </div>
          <div class="flex items-center gap-4 ml-auto">
            <div class="text-right">
              <div class="text-[10px] text-slate-500">สต็อก</div>
              <div class="text-xs font-bold text-slate-200">${fmtWeight(it.current_stock_kg)} กก.</div>
            </div>
            <button onclick="openItemEditor('${it.id}')" class="active-press bg-slate-800 hover:bg-slate-700 text-white font-medium px-3 py-1.5 rounded-lg text-xs">แก้ไข</button>
          </div>
        </div>
      `;
    }).join('');
  };

  window.openNewShift = () => {
    const amt = parseFloat(document.getElementById('open-shift-amt').value || 0);
    withBusy('กำลังเปิดกะ...', async () => {
      const { error } = await supabase.from('cash_shifts').insert({ opened_by: state.currentUser.id, opening_cash: amt, status: 'OPEN' });
      if (error) return uiAlert('เปิดกะไม่สำเร็จ', error.message, 'error');
      await window.loadSettingsView();
      await kickDrawerOnly();
      showToast('เปิดกะลิ้นชักเรียบร้อย', 'success');
    });
  };

  window.closeCurrentShift = async () => {
    const actual = parseFloat(document.getElementById('close-shift-amt').value);
    if (isNaN(actual)) return showToast('กรุณากรอกยอดเงินสดที่นับได้จริง', 'warning');
    const ok = await uiConfirm('ยืนยันปิดกะลิ้นชัก?', `ยอดที่นับจริง: ${fmtMoney(actual)} ฿`, 'warning', 'ปิดกะ');
    if (!ok) return;

    await withBusy('กำลังปิดกะ...', async () => {
      const { data, error } = await supabase.rpc('close_cash_shift_pin', {
        p_user_id: state.currentUser.id,
        p_shift_id: state.currentShift.id,
        p_actual_cash: actual,
        p_note: null
      });
      if (error) return uiAlert('ปิดกะไม่สำเร็จ', error.message, 'error');
      await window.loadSettingsView();
      await uiAlert('สรุปผลปิดกะ', `ยอดระบบ: ${fmtMoney(data.expected)} ฿\nนับจริง: ${fmtMoney(data.actual)} ฿\nส่วนต่าง: ${fmtMoney(data.diff)} ฿`, 'info');
    });
  };

  window.saveDrawerMovement = () => {
    if (!state.currentShift) return uiAlert('ยังไม่ได้เปิดกะ', 'กรุณาเปิดกะลิ้นชักก่อนทำรายการ', 'warning');
    const cat = document.getElementById('mv-type').value;
    const amt = parseFloat(document.getElementById('mv-amount').value || 0);
    const note = document.getElementById('mv-note').value.trim();
    if (amt <= 0 || !note) return showToast('กรุณาระบุจำนวนเงินและหมายเหตุ', 'warning');

    withBusy('กำลังบันทึก...', async () => {
      const { error } = await supabase.from('wallet_movements').insert({
        shift_id: state.currentShift.id,
        wallet: 'DRAWER',
        direction: cat === 'CASH_IN' ? 'IN' : 'OUT',
        category: cat,
        amount: amt,
        note,
        created_by: state.currentUser.id
      });
      if (error) return uiAlert('บันทึกไม่สำเร็จ', error.message, 'error');
      document.getElementById('mv-amount').value = '';
      document.getElementById('mv-note').value = '';
      await window.loadSettingsView();
      await kickDrawerOnly();
      showToast('บันทึกรายการเรียบร้อย', 'success');
    });
  };

  window.adjustSafeWallet = async () => {
    const raw = await uiPrompt('ปรับยอดเงินสดในตู้เซฟ', 'เลขบวกเพื่อเติมเข้า / เลขติดลบเพื่อถอนออก', '', 'number');
    const amt = parseFloat(raw || 0);
    if (!amt) return;

    await withBusy('กำลังปรับยอด...', async () => {
      const { error } = await supabase.from('wallet_movements').insert({
        wallet: 'SAFE',
        direction: amt > 0 ? 'IN' : 'OUT',
        category: 'CASH_IN',
        amount: Math.abs(amt),
        note: 'ปรับยอดเงินสดในเซฟ',
        created_by: state.currentUser.id
      });
      if (error) return uiAlert('ทำรายการไม่สำเร็จ', error.message, 'error');
      await window.loadSettingsView();
      showToast('ปรับยอดเซฟเรียบร้อย', 'success');
    });
  };

  window.toggleUserActive = (id, is_active) => {
    withBusy('กำลังอัปเดตสิทธิ์...', async () => {
      await supabase.from('profiles').update({ is_active }).eq('id', id);
      await window.loadSettingsView();
      showToast(is_active ? 'เปิดใช้งานแล้ว' : 'ระงับสิทธิ์แล้ว', 'info');
    });
  };

  window.openItemEditor = (itemId = null) => {
    editingItemId = itemId;
    const catSel = document.getElementById('ie-cat');
    catSel.innerHTML = state.categories.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');

    if (itemId) {
      const it = state.items.find((i) => i.id === itemId);
      if (!it) return;
      document.getElementById('ie-modal-title').textContent = `แก้ไขสินค้า: ${it.name}`;
      document.getElementById('ie-name').value = it.name;
      document.getElementById('ie-code').value = it.short_code || '';
      document.getElementById('ie-cat').value = it.category_id;
      document.getElementById('ie-price').value = it.default_buy_price;
      document.getElementById('ie-max').value = it.max_buy_price ?? '';
      editorVariants = Array.isArray(it.sub_variants) ? it.sub_variants.map((v) => ({ ...v })) : [];
      document.getElementById('ie-btn-hide').classList.remove('hidden');
    } else {
      document.getElementById('ie-modal-title').textContent = 'เพิ่มรายการสินค้าใหม่';
      document.getElementById('ie-name').value = '';
      document.getElementById('ie-code').value = '';
      document.getElementById('ie-price').value = '';
      document.getElementById('ie-max').value = '';
      editorVariants = [];
      document.getElementById('ie-btn-hide').classList.add('hidden');
    }

    renderEditorVariantRows();
    document.getElementById('item-editor-modal').classList.remove('hidden');
  };

  window.closeItemEditor = () => document.getElementById('item-editor-modal').classList.add('hidden');

  function syncEditorVariantInputs() {
    editorVariants = editorVariants.map((_, idx) => ({
      name: document.getElementById(`ev-name-${idx}`)?.value || '',
      price: parseFloat(document.getElementById(`ev-price-${idx}`)?.value || 0)
    }));
  }

  function renderEditorVariantRows() {
    const container = document.getElementById('ie-variants-rows');
    if (!editorVariants.length) {
      container.innerHTML = `<div class="text-xs text-slate-500 text-center py-2">ไม่มีเกรดย่อย</div>`;
      return;
    }

    container.innerHTML = editorVariants.map((v, idx) => `
      <div class="flex items-center gap-2">
        <input id="ev-name-${idx}" type="text" value="${v.name}" placeholder="ชื่อเกรด" class="flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white" />
        <input id="ev-price-${idx}" type="number" inputmode="decimal" step="0.01" value="${v.price || ''}" placeholder="ราคา/กก." class="w-28 bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-amber-300 font-bold" />
        <button onclick="removeEditorVariantRow(${idx})" class="text-slate-500 hover:text-red-400 px-2 py-1 text-xs">✕</button>
      </div>
    `).join('');
  }

  window.addEditorVariantRow = () => {
    syncEditorVariantInputs();
    editorVariants.push({ name: '', price: '' });
    renderEditorVariantRows();
  };

  window.removeEditorVariantRow = (idx) => {
    syncEditorVariantInputs();
    editorVariants.splice(idx, 1);
    renderEditorVariantRows();
  };

  window.saveItemFromEditor = () => {
    syncEditorVariantInputs();
    const name = document.getElementById('ie-name').value.trim();
    const short_code = document.getElementById('ie-code').value.trim() || null;
    const category_id = document.getElementById('ie-cat').value;
    const maxVal = document.getElementById('ie-max').value;
    const cleanVariants = editorVariants
      .map((v) => ({ name: v.name.trim(), price: parseFloat(v.price || 0) }))
      .filter((v) => v.name && v.price > 0);

    let default_buy_price = parseFloat(document.getElementById('ie-price').value || 0);
    if (default_buy_price <= 0 && cleanVariants.length > 0) default_buy_price = cleanVariants[0].price;

    if (!name) return showToast('กรุณากรอกชื่อสินค้า', 'warning');

    const payload = {
      name,
      short_code,
      category_id,
      default_buy_price,
      max_buy_price: maxVal ? parseFloat(maxVal) : null,
      sub_variants: cleanVariants,
      updated_at: new Date().toISOString()
    };

    withBusy('กำลังบันทึกสินค้า...', async () => {
      const { error } = editingItemId
        ? await supabase.from('items').update(payload).eq('id', editingItemId)
        : await supabase.from('items').insert(payload);

      if (error) return uiAlert('บันทึกไม่สำเร็จ', error.message, 'error');
      window.closeItemEditor();
      if (state.activeTab === 'settings') await window.loadSettingsView();
      else await loadInitialData();
      showToast(`บันทึก "${name}" เรียบร้อย`, 'success');
    });
  };

  window.hideItemFromEditor = async () => {
    if (!editingItemId) return;
    const name = document.getElementById('ie-name').value;
    const ok = await uiConfirm(`ซ่อนรายการ "${name}"?`, 'สินค้านี้จะไม่แสดงในหน้าชั่งรับซื้อ', 'warning', 'ซ่อนสินค้า');
    if (!ok) return;

    await withBusy('กำลังซ่อนสินค้า...', async () => {
      await supabase.from('items').update({ is_active: false }).eq('id', editingItemId);
      window.closeItemEditor();
      if (state.activeTab === 'settings') await window.loadSettingsView();
      else await loadInitialData();
      showToast(`ซ่อน "${name}" แล้ว`, 'info');
    });
  };
}

function toLocalParts(isoStr) {
  const d = new Date(isoStr);
  const bkk = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
  return { day: bkk.getDate(), month: bkk.getMonth() + 1, hour: bkk.getHours() };
}

function renderOwnerCharts(items, txs, f, range) {
  const catTotals = {};
  items.forEach((it) => {
    const cName = it.categories?.name || 'อื่นๆ';
    const val = Number(it.current_total_cost || 0);
    if (val > 0) catTotals[cName] = (catTotals[cName] || 0) + val;
  });

  if (catChartInstance) catChartInstance.destroy();
  catChartInstance = new Chart(document.getElementById('chart-category'), {
    type: 'doughnut',
    data: {
      labels: Object.keys(catTotals).length ? Object.keys(catTotals) : ['ยังไม่มีสต็อก'],
      datasets: [{ data: Object.values(catTotals).length ? Object.values(catTotals) : [1], backgroundColor: ['#EA580C', '#CA8A04', '#0284C7', '#475569', '#6366F1', '#16A34A', '#A16207', '#DC2626'] }]
    },
    options: { plugins: { legend: { labels: { color: '#94a3b8', font: { size: 11 } } } } }
  });

  let labels = [];
  let buySeries = [];
  let sellSeries = [];
  const validTxs = txs.filter((t) => t.status === 'COMPLETED');

  if (f.mode === 'day') {
    labels = Array.from({ length: 14 }, (_, i) => `${i + 6}:00`);
    buySeries = Array(14).fill(0);
    sellSeries = Array(14).fill(0);
    validTxs.forEach((t) => {
      const { hour } = toLocalParts(t.created_at);
      const idx = Math.min(13, Math.max(0, hour - 6));
      if (t.tx_type === 'BUY') buySeries[idx] += Number(t.total_amount);
      else sellSeries[idx] += Number(t.total_amount);
    });
  } else if (f.mode === 'month') {
    const nDays = range.daysInMonth || 31;
    labels = Array.from({ length: nDays }, (_, i) => `${i + 1}`);
    buySeries = Array(nDays).fill(0);
    sellSeries = Array(nDays).fill(0);
    validTxs.forEach((t) => {
      const { day } = toLocalParts(t.created_at);
      if (day >= 1 && day <= nDays) {
        if (t.tx_type === 'BUY') buySeries[day - 1] += Number(t.total_amount);
        else sellSeries[day - 1] += Number(t.total_amount);
      }
    });
  } else {
    labels = TH_MONTHS;
    buySeries = Array(12).fill(0);
    sellSeries = Array(12).fill(0);
    validTxs.forEach((t) => {
      const { month } = toLocalParts(t.created_at);
      if (t.tx_type === 'BUY') buySeries[month - 1] += Number(t.total_amount);
      else sellSeries[month - 1] += Number(t.total_amount);
    });
  }

  if (flowChartInstance) flowChartInstance.destroy();
  flowChartInstance = new Chart(document.getElementById('chart-cashflow'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'รับซื้อเข้า (฿)', data: buySeries, backgroundColor: '#f59e0b', borderRadius: 4 },
        { label: 'ส่งขายออก (฿)', data: sellSeries, backgroundColor: '#10b981', borderRadius: 4 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { color: '#64748b', font: { size: 11 } }, grid: { display: false } },
        y: { ticks: { color: '#64748b', font: { size: 11 } }, grid: { color: '#1e293b' } }
      },
      plugins: { legend: { labels: { color: '#94a3b8', font: { size: 11 } } } }
    }
  });
}