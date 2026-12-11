import { supabase, generateItemVisual, fmtMoney, fmtWeight } from './config.js';
import { withBusy, showToast, openDialog, uiAlert, uiConfirm, uiPrompt } from './ui.js';
import { initBackoffice } from './backoffice.js';
import { initPrinterUI, getPrinterSettings, triggerPrintAndDrawer } from './printer.js';

export function getTodayStr() {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

export function buildEffectiveTimestamp(dateStr) {
  const today = getTodayStr();
  if (!dateStr || dateStr === today) return new Date().toISOString();
  const nowTime = new Date().toTimeString().slice(0, 8);
  return new Date(`${dateStr}T${nowTime}+07:00`).toISOString();
}

export const state = {
  currentUser: null,
  currentShift: null,
  categories: [],
  items: [],
  cart: [],
  heldBills: JSON.parse(localStorage.getItem('panadda_held_bills') || '[]'),
  activeTab: 'pos'
};

let posSelectedCategory = 'POPULAR';
let npState = {
  editIndex: null,
  item: null,
  selectedVariant: null,
  target: 'weight',
  weight: '',
  tare: '0',
  price: '0',
  firstTouchPrice: true
};

function resetPosDateToToday() {
  const dInput = document.getElementById('pos-tx-date');
  if (dInput) {
    dInput.value = getTodayStr();
    window.checkPosBackdateBadge();
  }
}

window.checkPosBackdateBadge = () => {
  const val = document.getElementById('pos-tx-date')?.value;
  const isBack = Boolean(val && val !== getTodayStr());
  document.getElementById('pos-backdate-badge')?.classList.toggle('hidden', !isBack);
};

async function loadUserProfile(authUser) {
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, full_name, role, is_active')
    .eq('id', authUser.id)
    .single();

  if (error || !profile) throw new Error('ไม่พบข้อมูลโปรไฟล์ผู้ใช้งานในระบบ');
  if (!profile.is_active) {
    await supabase.auth.signOut();
    throw new Error('บัญชีนี้ถูกระงับการใช้งาน');
  }
  return profile;
}

window.submitLogin = (e) => {
  e.preventDefault();
  const rawInput = document.getElementById('login-email').value.trim();
  const email = rawInput.includes('@') ? rawInput : `${rawInput}@panadda.local`;
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';

  withBusy('กำลังเข้าสู่ระบบ...', async () => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      errEl.textContent = 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง';
      return;
    }

    try {
      state.currentUser = await loadUserProfile(data.user);
      document.getElementById('login-screen').classList.add('hidden');
      document.getElementById('login-password').value = '';
      resetPosDateToToday();
      await loadInitialData();
      window.switchTab('pos');
      showToast(`เข้าสู่ระบบ: ${state.currentUser.full_name}`, 'success');
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
};

window.logoutPin = async () => {
  await supabase.auth.signOut();
  state.currentUser = null;
  document.getElementById('login-screen').classList.remove('hidden');
};

export function applyRolePermissions() {
  if (!state.currentUser) return;
  const role = state.currentUser.role;
  document.getElementById('user-display').textContent = state.currentUser.full_name;
  document.getElementById('nav-bills').classList.toggle('hidden', role === 'staff');
  document.getElementById('nav-sell').classList.toggle('hidden', role === 'staff');
  document.getElementById('nav-dashboard').classList.toggle('hidden', role !== 'owner');
  document.getElementById('nav-settings').classList.toggle('hidden', role === 'staff');
}

export async function loadInitialData() {
  const [catRes, itemRes, shiftRes] = await Promise.all([
    supabase.from('categories').select('*').order('sort_order'),
    supabase.from('items').select('*, categories(name, color_hex)').eq('is_active', true).order('usage_count', { ascending: false }),
    supabase.from('cash_shifts').select('*').eq('status', 'OPEN').order('opened_at', { ascending: false }).limit(1)
  ]);

  state.categories = catRes.data || [];
  state.items = itemRes.data || [];
  state.currentShift = shiftRes.data?.[0] || null;

  applyRolePermissions();
  renderPosCategoryBar();
  window.renderItemGrid();
  updateHoldBadge();
}

window.switchTab = (tab) => {
  if (state.currentUser?.role === 'staff' && tab !== 'pos') return;
  if (state.currentUser?.role !== 'owner' && tab === 'dashboard') return;

  state.activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('bg-emerald-600', active);
    b.classList.toggle('text-white', active);
    b.classList.toggle('text-slate-400', !active);
  });

  ['pos', 'bills', 'sell', 'dashboard', 'settings'].forEach((v) => {
    document.getElementById(`view-${v}`)?.classList.toggle('hidden', v !== tab);
  });

  applyRolePermissions();
  if (tab === 'bills') withBusy('กำลังโหลดประวัติบิล...', window.loadBillsView);
  if (tab === 'sell') withBusy('กำลังโหลดข้อมูลส่งขาย...', window.loadSellView);
  if (tab === 'dashboard') withBusy('กำลังโหลดภาพรวม...', window.loadDashboardView);
  if (tab === 'settings') withBusy('กำลังโหลดตั้งค่าร้าน...', window.loadSettingsView);
};

window.toggleMobileCart = (open) => {
  document.getElementById('pos-cart-panel')?.classList.toggle('mobile-open', open);
};

window.onSearchPosItems = () => {
  window.renderItemGrid();
};

function renderPosCategoryBar() {
  const bar = document.getElementById('pos-category-bar');
  if (!bar) return;

  const isPop = posSelectedCategory === 'POPULAR';
  const popBtn = `
    <button onclick="selectPosCategory('POPULAR')"
      class="active-press px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap border transition flex items-center gap-1.5 ${isPop ? 'bg-amber-500/20 text-amber-300 border-amber-500/50' : 'bg-slate-950 text-amber-300/80 border-slate-800 hover:bg-slate-800'}">
      <span>ซื้อบ่อยสุด (15)</span>
    </button>
  `;

  const catBtns = state.categories.map((c) => {
    const active = posSelectedCategory === c.id;
    return `
      <button onclick="selectPosCategory('${c.id}')"
        class="active-press px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap border transition flex items-center gap-1.5 ${active ? 'bg-slate-800 text-white border-slate-600 font-semibold' : 'bg-slate-950 text-slate-400 border-slate-800 hover:bg-slate-800 hover:text-slate-200'}">
        <span class="w-2 h-2 rounded-full shrink-0" style="background:${c.color_hex}"></span>
        <span>${c.name}</span>
      </button>
    `;
  }).join('');

  bar.innerHTML = popBtn + catBtns;
}

window.selectPosCategory = (catId) => {
  posSelectedCategory = catId;
  renderPosCategoryBar();
  window.renderItemGrid();
};

window.renderItemGrid = () => {
  const q = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  const grid = document.getElementById('items-grid');
  if (!grid) return;

  let filtered = state.items.filter((it) => {
    if (q) {
      return it.name.toLowerCase().includes(q) || (it.short_code && it.short_code.toLowerCase().includes(q));
    }
    if (posSelectedCategory === 'POPULAR') return true;
    return it.category_id === posSelectedCategory;
  });

  filtered = [...filtered].sort((a, b) => (b.usage_count || 0) - (a.usage_count || 0));
  if (!q && posSelectedCategory === 'POPULAR') {
    filtered = filtered.slice(0, 15);
  }

  if (!filtered.length) {
    grid.innerHTML = `<div class="col-span-full text-center text-slate-500 text-sm py-16">ไม่พบสินค้าในหมวดหมู่นี้</div>`;
    return;
  }

  grid.innerHTML = filtered.map((it) => {
    const color = it.categories?.color_hex || '#475569';
    const vis = generateItemVisual(it.name, color, it.short_code);
    const variants = Array.isArray(it.sub_variants) ? it.sub_variants : [];
    const subTags = variants.length ? `<div class="text-[10px] text-slate-500 truncate mt-0.5">${variants.map((v) => v.name).join(' · ')}</div>` : '';
    const displayPrice = variants.length ? `${fmtMoney(variants[0].price)}` : `${fmtMoney(it.default_buy_price)}`;

    return `
      <button onclick="openItemNumpad('${it.id}')"
        class="item-card active-press bg-slate-950/90 hover:bg-slate-800/90 border border-slate-800 hover:border-slate-700 rounded-2xl p-3 flex flex-col justify-between text-left h-28 transition relative overflow-hidden">
        <div class="flex justify-between items-start w-full">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold" style="background:${vis.color}22; color:${vis.color}">${vis.badge}</span>
          <span class="text-emerald-400 font-bold text-xs">${displayPrice} ฿</span>
        </div>
        <div style="color:${vis.color}" class="my-auto opacity-85">${vis.iconSvg}</div>
        <div class="w-full">
          <div class="font-semibold text-xs sm:text-sm text-slate-100 leading-tight truncate">${it.name}</div>
          ${subTags}
        </div>
      </button>
    `;
  }).join('');
};

window.openItemNumpad = (itemId, editIdx = null) => {
  const posDateVal = document.getElementById('pos-tx-date')?.value;
  const isToday = !posDateVal || posDateVal === getTodayStr();
  document.getElementById('np-auto-save-price').checked = isToday;

  if (editIdx !== null) {
    const row = state.cart[editIdx];
    const baseItem = state.items.find((i) => i.id === row.item_id) || {
      id: '',
      name: row.base_name || row.name,
      max_buy_price: null,
      default_buy_price: row.unit_price,
      sub_variants: []
    };
    npState = {
      editIndex: editIdx,
      item: baseItem,
      selectedVariant: row.variant_name || null,
      target: 'weight',
      weight: String(row.weight_kg),
      tare: String(row.tare_kg),
      price: String(row.unit_price),
      firstTouchPrice: true
    };
  } else {
    const it = state.items.find((i) => i.id === itemId);
    if (!it) return;
    const variants = Array.isArray(it.sub_variants) ? it.sub_variants : [];
    const firstVar = variants.length > 0 ? variants[0] : null;

    npState = {
      editIndex: null,
      item: it,
      selectedVariant: firstVar ? firstVar.name : null,
      target: 'weight',
      weight: '',
      tare: '0',
      price: String(firstVar ? firstVar.price : it.default_buy_price),
      firstTouchPrice: true
    };
  }

  document.getElementById('np-item-name').textContent = npState.item.name;
  document.getElementById('np-max-hint').textContent = npState.item.max_buy_price ? `(เพดาน ${npState.item.max_buy_price})` : '';
  document.getElementById('btn-quick-variant').classList.toggle('hidden', !npState.item.id);
  renderNumpadVariants();
  window.setNpTarget('weight');
  refreshNpDisplay();
  document.getElementById('numpad-modal').classList.remove('hidden');
};

function renderNumpadVariants() {
  const bar = document.getElementById('np-variants-bar');
  const variants = Array.isArray(npState.item?.sub_variants) ? npState.item.sub_variants : [];

  if (!variants.length) {
    bar.innerHTML = `<span class="text-xs text-slate-500">ไม่มีเกรดย่อย</span>`;
    return;
  }

  bar.innerHTML = variants.map((v, i) => {
    const active = npState.selectedVariant === v.name;
    return `
      <button onclick="selectNpVariant(${i})"
        class="active-press px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${active ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-slate-800 text-slate-200 border-slate-700'}">
        ${v.name} (${fmtMoney(v.price)})
      </button>
    `;
  }).join('');
}

window.selectNpVariant = (idx) => {
  const variants = npState.item.sub_variants || [];
  const picked = variants[idx];
  if (!picked) return;
  npState.selectedVariant = picked.name;
  npState.price = String(picked.price);
  npState.firstTouchPrice = true;
  renderNumpadVariants();
  refreshNpDisplay();
};

window.quickAddVariantFromNumpad = async () => {
  if (!npState.item?.id) return;
  const res = await openDialog({
    title: `เพิ่มเกรดย่อยของ "${npState.item.name}"`,
    type: 'info',
    fields: [
      { label: 'ชื่อเกรดย่อย', placeholder: 'เช่น ปอกสวย, เผา, ช็อต' },
      { label: 'ราคาตั้งต้น (บาท/กก.)', type: 'number', defaultValue: npState.price }
    ],
    confirmText: 'บันทึก',
    cancelText: 'ยกเลิก'
  });
  if (!res) return;

  const [vName, rawPrice] = res;
  const vPrice = parseFloat(rawPrice || 0);
  if (!vName.trim() || vPrice <= 0) return showToast('กรุณาระบุชื่อเกรดย่อยและราคาให้ถูกต้อง', 'warning');

  await withBusy('กำลังบันทึกเกรดย่อย...', async () => {
    const currentVars = Array.isArray(npState.item.sub_variants) ? [...npState.item.sub_variants] : [];
    currentVars.push({ name: vName.trim(), price: vPrice });

    const { error } = await supabase.from('items').update({ sub_variants: currentVars }).eq('id', npState.item.id);
    if (error) return uiAlert('บันทึกไม่สำเร็จ', error.message, 'error');

    npState.item.sub_variants = currentVars;
    npState.selectedVariant = vName.trim();
    npState.price = String(vPrice);
    renderNumpadVariants();
    refreshNpDisplay();
    window.renderItemGrid();
    showToast(`เพิ่มเกรด "${vName.trim()}" เรียบร้อย`, 'success');
  });
};

window.closeNumpad = () => document.getElementById('numpad-modal').classList.add('hidden');

window.setNpTarget = (target) => {
  npState.target = target;
  ['weight', 'tare', 'price'].forEach((t) => {
    const box = document.getElementById(`box-np-${t}`);
    box.className = `cursor-pointer rounded-xl p-2.5 border-2 bg-slate-950 ${t === target ? 'border-emerald-500' : 'border-slate-800'}`;
  });
};

window.quickTare = (kg) => {
  npState.tare = String(kg);
  refreshNpDisplay();
};

window.npPress = (ch) => {
  let cur = npState[npState.target];
  if (npState.target === 'price' && npState.firstTouchPrice) {
    cur = '';
    npState.firstTouchPrice = false;
  }
  if (ch === '.' && cur.includes('.')) return;
  if (cur === '0' && ch !== '.') cur = '';
  npState[npState.target] = cur + ch;
  refreshNpDisplay();
};

window.npBackspace = () => {
  const cur = npState[npState.target];
  npState[npState.target] = cur.slice(0, -1) || '0';
  refreshNpDisplay();
};

function refreshNpDisplay() {
  const w = parseFloat(npState.weight || 0);
  const t = parseFloat(npState.tare || 0);
  const p = parseFloat(npState.price || 0);
  const net = Math.max(0, w - t);
  const sub = Math.round(net * p * 100) / 100;

  document.getElementById('val-np-weight').textContent = npState.weight || '0';
  document.getElementById('val-np-tare').textContent = npState.tare || '0';
  document.getElementById('val-np-price').textContent = npState.price || '0';
  document.getElementById('np-preview-sub').textContent = fmtMoney(sub);
}

window.confirmNumpadItem = () => {
  const w = parseFloat(npState.weight || 0);
  const t = parseFloat(npState.tare || 0);
  const p = parseFloat(npState.price || 0);
  const net = Math.round((w - t) * 100) / 100;

  if (net <= 0) return showToast('กรุณาใส่น้ำหนักสุทธิให้มากกว่า 0 กก.', 'warning');

  const maxP = npState.item.max_buy_price;
  if (maxP && p > maxP && state.currentUser.role !== 'owner') {
    return uiAlert('ราคาเกินเพดานที่กำหนด', `สูงสุดไม่เกิน ${maxP} บาท/กก.`, 'warning');
  }

  const posDateVal = document.getElementById('pos-tx-date')?.value;
  const isToday = !posDateVal || posDateVal === getTodayStr();
  const autoSavePrice = document.getElementById('np-auto-save-price').checked && isToday;
  const vName = npState.selectedVariant;
  const fullName = vName ? `${npState.item.name} (${vName})` : npState.item.name;

  let refDefaultPrice = Number(npState.item.default_buy_price);
  if (vName && Array.isArray(npState.item.sub_variants)) {
    const foundV = npState.item.sub_variants.find((v) => v.name === vName);
    if (foundV) refDefaultPrice = Number(foundV.price);
  }

  const entry = {
    item_id: npState.item.id || '',
    base_name: npState.item.name,
    variant_name: vName || null,
    name: fullName,
    custom_name: npState.item.id ? null : fullName,
    custom_cat_id: npState.item.custom_cat_id || null,
    weight_kg: w,
    tare_kg: t,
    net_weight_kg: net,
    unit_price: p,
    is_override: p !== refDefaultPrice,
    auto_update_price: autoSavePrice,
    subtotal: Math.round(net * p * 100) / 100
  };

  if (autoSavePrice && npState.item.id) {
    if (vName && Array.isArray(npState.item.sub_variants)) {
      const targetV = npState.item.sub_variants.find((v) => v.name === vName);
      if (targetV) targetV.price = p;
    } else {
      npState.item.default_buy_price = p;
    }
    window.renderItemGrid();
  }

  if (npState.editIndex !== null) state.cart[npState.editIndex] = entry;
  else state.cart.push(entry);

  window.closeNumpad();
  renderCart();
};

window.openCustomItemModal = async () => {
  const name = await uiPrompt('เพิ่มรายการเหมา / อื่นๆ', 'พิมพ์ชื่อของเก่า เช่น มอเตอร์เก่า, ซากแอร์');
  if (!name || !name.trim()) return;
  npState = {
    editIndex: null,
    item: {
      id: '',
      name: name.trim(),
      default_buy_price: 0,
      max_buy_price: null,
      sub_variants: [],
      custom_cat_id: state.categories[state.categories.length - 1]?.id
    },
    selectedVariant: null,
    target: 'weight',
    weight: '1',
    tare: '0',
    price: '',
    firstTouchPrice: false
  };
  document.getElementById('np-item-name').textContent = `${name.trim()} (คีย์สด)`;
  document.getElementById('np-max-hint').textContent = '';
  document.getElementById('btn-quick-variant').classList.add('hidden');
  document.getElementById('np-variants-bar').innerHTML = '';
  window.setNpTarget('price');
  refreshNpDisplay();
  document.getElementById('numpad-modal').classList.remove('hidden');
};

export function renderCart() {
  const list = document.getElementById('cart-list');
  if (!list) return;

  if (!state.cart.length) {
    list.innerHTML = `<div class="text-center text-slate-600 text-xs py-16">แตะสินค้าด้านซ้ายเพื่อเริ่มชั่ง</div>`;
  } else {
    list.innerHTML = state.cart.map((c, idx) => `
      <div class="bg-slate-900 border border-slate-800/80 rounded-xl p-2.5 flex items-center justify-between gap-2">
        <div onclick="openItemNumpad('${c.item_id}', ${idx})" class="flex-1 cursor-pointer min-w-0">
          <div class="font-semibold text-xs text-white truncate">${idx + 1}. ${c.name}</div>
          <div class="text-[11px] text-slate-400">
            ${fmtWeight(c.net_weight_kg)} กก. ${c.tare_kg > 0 ? `(-${c.tare_kg})` : ''} × ${fmtMoney(c.unit_price)}
          </div>
        </div>
        <div class="text-right font-bold text-sm text-emerald-400 shrink-0">${fmtMoney(c.subtotal)}</div>
        <button onclick="removeCartItem(${idx})" class="text-slate-500 hover:text-red-400 px-1.5 py-1 text-xs shrink-0">✕</button>
      </div>
    `).join('');
  }

  const totalKg = state.cart.reduce((s, i) => s + i.net_weight_kg, 0);
  const totalAmt = state.cart.reduce((s, i) => s + i.subtotal, 0);

  document.getElementById('cart-total-kg').textContent = fmtWeight(totalKg);
  document.getElementById('cart-item-count').textContent = state.cart.length;
  document.getElementById('cart-total-amt').textContent = fmtMoney(totalAmt);

  const mKg = document.getElementById('m-cart-kg');
  if (mKg) {
    mKg.textContent = fmtWeight(totalKg);
    document.getElementById('m-cart-count').textContent = state.cart.length;
    document.getElementById('m-cart-amt').textContent = fmtMoney(totalAmt);
  }
}

window.removeCartItem = (idx) => {
  state.cart.splice(idx, 1);
  renderCart();
};

window.clearCart = async () => {
  if (!state.cart.length) return;
  const ok = await uiConfirm('ล้างรายการชั่งทั้งหมด?', 'รายการในตะกร้าปัจจุบันจะถูกลบออก', 'warning', 'ล้างตะกร้า');
  if (ok) {
    state.cart = [];
    renderCart();
    showToast('ล้างตะกร้าเรียบร้อย', 'info');
  }
};

window.holdCurrentBill = async () => {
  if (state.cart.length > 0) {
    const label = await uiPrompt('พักบิลชั่วคราว', 'ระบุชื่อลูกค้า / สีรถ', `คิวพัก #${state.heldBills.length + 1}`);
    if (!label) return;
    state.heldBills.push({ label, cart: state.cart });
    state.cart = [];
    localStorage.setItem('panadda_held_bills', JSON.stringify(state.heldBills));
    renderCart();
    updateHoldBadge();
    showToast(`พักบิล "${label}" ไว้แล้ว`, 'info');
  } else if (state.heldBills.length > 0) {
    const pick = state.heldBills.pop();
    state.cart = pick.cart;
    localStorage.setItem('panadda_held_bills', JSON.stringify(state.heldBills));
    renderCart();
    updateHoldBadge();
    showToast(`ดึงบิล "${pick.label}" กลับมาแล้ว`, 'success');
  } else {
    showToast('ยังไม่มีบิลที่พักไว้', 'warning');
  }
};

function updateHoldBadge() {
  const el = document.getElementById('hold-count');
  if (el) el.textContent = state.heldBills.length;
}

window.openCheckoutModal = () => {
  if (!state.cart.length) return showToast('ยังไม่มีรายการในตะกร้า', 'warning');
  const total = Math.round(state.cart.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;
  document.getElementById('co-total').textContent = `${fmtMoney(total)} ฿`;
  document.getElementById('co-tx-date').value = document.getElementById('pos-tx-date')?.value || getTodayStr();
  document.getElementById('pay-drawer').value = total;
  document.getElementById('pay-safe').value = 0;
  document.getElementById('pay-bank').value = 0;
  document.getElementById('co-customer').value = '';
  document.getElementById('checkout-modal').classList.remove('hidden');
};

window.closeCheckoutModal = () => document.getElementById('checkout-modal').classList.add('hidden');

window.syncSplitPay = (changed) => {
  const total = Math.round(state.cart.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;
  if (changed === 'safe') {
    const safeAmt = parseFloat(document.getElementById('pay-safe').value || 0);
    document.getElementById('pay-drawer').value = Math.max(0, Math.round((total - safeAmt) * 100) / 100);
  }
};

window.submitBuyTransaction = () => {
  const total = Math.round(state.cart.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;
  const dAmt = parseFloat(document.getElementById('pay-drawer').value || 0);
  const sAmt = parseFloat(document.getElementById('pay-safe').value || 0);
  const bAmt = parseFloat(document.getElementById('pay-bank').value || 0);
  const chosenDate = document.getElementById('co-tx-date').value || getTodayStr();
  const customerName = document.getElementById('co-customer').value.trim() || null;

  if (Math.abs((dAmt + sAmt + bAmt) - total) > 0.05) {
    return uiAlert('ยอดเงินไม่ตรงกับยอดสุทธิ', `รวมช่องทางจ่าย: ${fmtMoney(dAmt + sAmt + bAmt)} ฿\nยอดสุทธิบิล: ${fmtMoney(total)} ฿`, 'warning');
  }

  const payments = [];
  if (dAmt > 0) payments.push({ wallet: 'DRAWER', amount: dAmt });
  if (sAmt > 0) payments.push({ wallet: 'SAFE', amount: sAmt });
  if (bAmt > 0) payments.push({ wallet: 'BANK', amount: bAmt });

  const effectiveTs = buildEffectiveTimestamp(chosenDate);

  withBusy('กำลังบันทึกบิล...', async () => {
    const { data, error } = await supabase.rpc('create_buy_transaction_pin', {
      p_user_id: state.currentUser.id,
      p_shift_id: state.currentShift?.id || null,
      p_customer_name: customerName,
      p_note: null,
      p_items: state.cart,
      p_payments: payments,
      p_tx_date: effectiveTs
    });

    if (error) return uiAlert('บันทึกบิลไม่สำเร็จ', error.message, 'error');

    const receiptPayload = {
      bill_no: data.bill_no,
      created_at: effectiveTs,
      customer_name: customerName,
      cashier_name: state.currentUser.full_name,
      total_weight_kg: state.cart.reduce((s, i) => s + i.net_weight_kg, 0),
      total_amount: data.total_amount,
      items: [...state.cart]
    };

    document.getElementById('pos-tx-date').value = chosenDate;
    window.checkPosBackdateBadge();
    window.closeCheckoutModal();
    window.toggleMobileCart(false);
    state.cart = [];
    renderCart();
    await loadInitialData();
    showToast(`บันทึกบิล ${data.bill_no} สำเร็จ (${fmtMoney(data.total_amount)} ฿)`, 'success');

    const pConf = getPrinterSettings();
    if (pConf.autoPrint || data.open_drawer) {
      await triggerPrintAndDrawer(receiptPayload, { openDrawer: Boolean(data.open_drawer) });
    }
  });
};

window.addEventListener('keydown', (e) => {
  const modal = document.getElementById('numpad-modal');
  if (!modal || modal.classList.contains('hidden')) return;

  if (e.key >= '0' && e.key <= '9') {
    e.preventDefault();
    window.npPress(e.key);
  } else if (e.key === '.') {
    e.preventDefault();
    window.npPress('.');
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    window.npBackspace();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    window.confirmNumpadItem();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    window.closeNumpad();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const order = ['weight', 'tare', 'price'];
    const next = order[(order.indexOf(npState.target) + 1) % order.length];
    window.setNpTarget(next);
  }
});

resetPosDateToToday();
initPrinterUI();
initBackoffice({ state, loadInitialData, renderCart });

(async function restoreSession() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user) return;

  try {
    state.currentUser = await loadUserProfile(session.user);
    document.getElementById('login-screen').classList.add('hidden');
    resetPosDateToToday();
    await withBusy('กำลังโหลดข้อมูลร้าน...', async () => {
      await loadInitialData();
      window.switchTab('pos');
    });
  } catch (_) {
    await supabase.auth.signOut();
  }
})();