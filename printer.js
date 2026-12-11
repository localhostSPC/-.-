import { supabase, fmtMoney, fmtWeight } from './config.js';
import { showToast, uiAlert } from './ui.js';

const STORAGE_KEY = 'panadda_printer_settings';

const defaultSettings = {
  shopName: 'ปนัดดา รีไซเคิล (Panadda Recycle)',
  shopPhone: '',
  paperSize: '80',
  mode: 'SUNMI_CLOUD',
  sunmiSn: '',
  autoPrint: true
};

export function getPrinterSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved.mode === 'SUNMI_BRIDGE' || saved.mode === 'EPOS_LAN' || saved.mode === 'WEB_USB') {
      saved.mode = 'SUNMI_CLOUD';
    }
    return { ...defaultSettings, ...saved };
  } catch {
    return { ...defaultSettings };
  }
}

export function savePrinterSettings(newConf) {
  const merged = { ...getPrinterSettings(), ...newConf };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  return merged;
}

function uint8ToHex(u8) {
  return Array.from(u8).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
}

function buildReceiptHtml(receipt, conf) {
  const widthPx = conf.paperSize === '58' ? '210px' : '300px';
  const dt = receipt.created_at ? new Date(receipt.created_at) : new Date();
  const dateStr = dt.toLocaleString('th-TH', {
    day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit'
  });

  const rowsHtml = (receipt.items || []).map((it, idx) => `
    <tr>
      <td style="padding:3px 0; vertical-align:top;">
        <div style="font-weight:600;">${idx + 1}. ${it.name}</div>
        <div style="font-size:11px; color:#222;">
          ${fmtWeight(it.net_weight_kg)} กก.${it.tare_kg > 0 ? ` (หักเข่ง ${it.tare_kg})` : ''} × ${fmtMoney(it.unit_price)}
        </div>
      </td>
      <td style="padding:3px 0; text-align:right; vertical-align:bottom; font-weight:700;">
        ${fmtMoney(it.subtotal)}
      </td>
    </tr>
  `).join('');

  return `
    <div id="printable-slip" style="width:${widthPx}; margin:0 auto; background:#fff; color:#000; font-family:'Prompt',sans-serif; padding:12px 10px; font-size:12px; line-height:1.35;">
      <div style="text-align:center; border-bottom:1px dashed #000; padding-bottom:8px; margin-bottom:8px;">
        <div style="font-size:15px; font-weight:700;">${conf.shopName}</div>
        ${conf.shopPhone ? `<div style="font-size:11px;">โทร. ${conf.shopPhone}</div>` : ''}
        <div style="font-size:12px; font-weight:600; margin-top:3px;">ใบรับซื้อของเก่า</div>
      </div>

      <div style="font-size:11px; border-bottom:1px dashed #000; padding-bottom:6px; margin-bottom:6px;">
        <div style="display:flex; justify-content:space-between;"><span>เลขที่:</span><strong>${receipt.bill_no}</strong></div>
        <div style="display:flex; justify-content:space-between;"><span>วันที่:</span><span>${dateStr}</span></div>
        ${receipt.customer_name ? `<div style="display:flex; justify-content:space-between;"><span>ลูกค้า:</span><span>${receipt.customer_name}</span></div>` : ''}
        ${receipt.cashier_name ? `<div style="display:flex; justify-content:space-between;"><span>ผู้ทำรายการ:</span><span>${receipt.cashier_name}</span></div>` : ''}
      </div>

      <table style="width:100%; border-collapse:collapse; border-bottom:1px dashed #000; margin-bottom:8px;">
        <tbody>${rowsHtml}</tbody>
      </table>

      <div style="font-size:12px; margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between;">
          <span>น้ำหนักสุทธิรวม (${(receipt.items || []).length} รายการ)</span>
          <strong>${fmtWeight(receipt.total_weight_kg)} กก.</strong>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:17px; font-weight:800; margin-top:4px; padding-top:4px; border-top:1px solid #000;">
          <span>ยอดจ่ายสุทธิ</span>
          <span>${fmtMoney(receipt.total_amount)} ฿</span>
        </div>
      </div>

      <div style="text-align:center; font-size:11px; padding-top:6px; border-top:1px dashed #000;">
        ขอบคุณที่ใช้บริการครับ
      </div>
    </div>
  `;
}

export function renderReceiptEscPosBytes(receipt, { openDrawer = false } = {}, conf = getPrinterSettings()) {
  const dotsWidth = conf.paperSize === '58' ? 384 : 576;
  const items = receipt.items || [];
  const estHeight = 290 + (items.length * 64) + 120;

  const canvas = document.createElement('canvas');
  canvas.width = dotsWidth;
  canvas.height = estHeight;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, dotsWidth, estHeight);
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'top';

  let y = 14;
  const pad = 16;
  const rightX = dotsWidth - pad;

  const drawCenter = (txt, size, bold = false) => {
    ctx.font = `${bold ? '700' : '500'} ${size}px Prompt, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(txt, dotsWidth / 2, y);
    y += size + 8;
  };

  const drawRow = (left, right, size = 22, bold = false) => {
    ctx.font = `${bold ? '700' : '500'} ${size}px Prompt, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(left, pad, y);
    ctx.textAlign = 'right';
    ctx.fillText(right, rightX, y);
    y += size + 8;
  };

  const drawDash = () => {
    y += 4;
    ctx.beginPath();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 2;
    ctx.moveTo(pad, y);
    ctx.lineTo(rightX, y);
    ctx.stroke();
    ctx.setLineDash([]);
    y += 12;
  };

  drawCenter(conf.shopName, 28, true);
  if (conf.shopPhone) drawCenter(`โทร. ${conf.shopPhone}`, 20, false);
  drawCenter('ใบรับซื้อของเก่า', 22, true);
  drawDash();

  const dt = receipt.created_at ? new Date(receipt.created_at) : new Date();
  const dateStr = dt.toLocaleString('th-TH', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  drawRow('เลขที่บิล:', receipt.bill_no || '-', 20, true);
  drawRow('วันที่:', dateStr, 20, false);
  if (receipt.customer_name) drawRow('ลูกค้า:', receipt.customer_name, 20, false);
  if (receipt.cashier_name) drawRow('ผู้ทำรายการ:', receipt.cashier_name, 20, false);
  drawDash();

  items.forEach((it, idx) => {
    drawRow(`${idx + 1}. ${it.name}`, fmtMoney(it.subtotal), 22, true);
    const subDetail = `   ${fmtWeight(it.net_weight_kg)} กก.${it.tare_kg > 0 ? ` (หักเข่ง ${it.tare_kg})` : ''} x ${fmtMoney(it.unit_price)}`;
    ctx.font = '500 19px Prompt, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(subDetail, pad, y);
    y += 29;
  });

  drawDash();
  drawRow(`น้ำหนักสุทธิรวม (${items.length} เข่ง)`, `${fmtWeight(receipt.total_weight_kg)} กก.`, 21, true);
  y += 4;
  drawRow('ยอดจ่ายสุทธิ', `${fmtMoney(receipt.total_amount)} บาท`, 30, true);
  drawDash();
  drawCenter('ขอบคุณที่ใช้บริการครับ', 20, false);
  y += 24;

  const finalH = Math.min(estHeight, y);
  const imgData = ctx.getImageData(0, 0, dotsWidth, finalH).data;
  const bytesPerLine = dotsWidth / 8;
  const raster = new Uint8Array(bytesPerLine * finalH);

  for (let row = 0; row < finalH; row++) {
    for (let colByte = 0; colByte < bytesPerLine; colByte++) {
      let b = 0;
      for (let bit = 0; bit < 8; bit++) {
        const px = colByte * 8 + bit;
        const idx = (row * dotsWidth + px) * 4;
        const lum = imgData[idx] * 0.299 + imgData[idx + 1] * 0.587 + imgData[idx + 2] * 0.114;
        if (lum < 160) b |= (0x80 >> bit);
      }
      raster[row * bytesPerLine + colByte] = b;
    }
  }

  const xL = bytesPerLine & 0xff;
  const xH = (bytesPerLine >> 8) & 0xff;
  const yL = finalH & 0xff;
  const yH = (finalH >> 8) & 0xff;

  const chunks = [];
  chunks.push(new Uint8Array([0x1B, 0x40]));
  if (openDrawer) {
    chunks.push(new Uint8Array([0x1B, 0x70, 0x00, 0x32, 0xFA]));
  }
  chunks.push(new Uint8Array([0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH]));
  chunks.push(raster);
  chunks.push(new Uint8Array([0x1B, 0x64, 0x04]));
  chunks.push(new Uint8Array([0x1D, 0x56, 0x42, 0x00]));

  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  chunks.forEach(c => { out.set(c, offset); offset += c.length; });
  return out;
}

export async function triggerPrintAndDrawer(receipt, { openDrawer = false, forcePreview = false } = {}) {
  const conf = getPrinterSettings();

  if (forcePreview || conf.mode === 'PREVIEW') {
    openSlipPreviewModal(receipt, openDrawer, conf);
    return;
  }

  if (conf.mode === 'SUNMI_CLOUD') {
    if (!conf.sunmiSn) {
      if (receipt.is_reprint) openSlipPreviewModal(receipt, false, conf);
      return;
    }

    const rawBytes = renderReceiptEscPosBytes(receipt, { openDrawer }, conf);
    const hexInstruction = uint8ToHex(rawBytes);

    const { data, error } = await supabase.functions.invoke('sunmi-cloud', {
      body: {
        sn: conf.sunmiSn,
        tradeNo: `${(receipt.bill_no || 'PR').replace(/[^A-Za-z0-9]/g, '')}${Date.now().toString().slice(-4)}`,
        hexInstruction,
        openDrawerOnly: false
      }
    });

    if (error || (data && data.code && data.code !== 1)) {
      showToast(`แจ้งเตือนเครื่องพิมพ์ Cloud: ${error?.message || data?.msg || 'ตรวจสอบเลข SN หรือ Secrets'}`, 'warning');
    } else {
      showToast(`☁️ พิมพ์ออก Sunmi Cloud แล้ว${openDrawer ? ' + ดีดลิ้นชัก' : ''}`, 'info');
    }
    return;
  }

  if (conf.mode === 'BROWSER') {
    printViaBrowserWindow(receipt, conf);
  }
}

export async function kickDrawerOnly() {
  const conf = getPrinterSettings();

  if (conf.mode === 'PREVIEW' || conf.mode === 'BROWSER') {
    return showToast('⚡ [จำลอง] ส่งสัญญาณดีดลิ้นชักแล้ว', 'info');
  }

  if (conf.mode === 'SUNMI_CLOUD') {
    if (!conf.sunmiSn) {
      return showToast('รอใส่เลข SN ใต้เครื่อง NT311 ที่ปุ่ม 🖨️ เครื่องพิมพ์', 'info');
    }
    const { error } = await supabase.functions.invoke('sunmi-cloud', {
      body: { sn: conf.sunmiSn, tradeNo: `KICK${Date.now()}`, openDrawerOnly: true }
    });
    if (!error) showToast('⚡ สั่งดีดลิ้นชักผ่าน Sunmi Cloud แล้ว!', 'success');
  }
}

function openSlipPreviewModal(receipt, openDrawer, conf) {
  const modal = document.getElementById('slip-preview-modal');
  const body = document.getElementById('slip-preview-body');
  const drawerTag = document.getElementById('slip-drawer-status');
  if (!modal || !body) return;

  drawerTag.className = openDrawer
    ? 'mb-3 rounded-xl px-3 py-2 text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-center'
    : 'mb-3 rounded-xl px-3 py-2 text-xs font-semibold bg-slate-800 text-slate-400 text-center';
  drawerTag.textContent = openDrawer
    ? '⚡ Sunmi NT311 Cloud: สั่งดีดลิ้นชักออกอัตโนมัติ'
    : '🔒 Sunmi NT311 Cloud: ไม่ดีดลิ้นชัก';

  body.innerHTML = buildReceiptHtml(receipt, conf);
  window.__lastPreviewReceipt = receipt;
  modal.classList.remove('hidden');
}

export function printViaBrowserWindow(receipt, conf = getPrinterSettings()) {
  const html = buildReceiptHtml(receipt, conf);
  const win = window.open('', '_blank', 'width=360,height=600');
  if (!win) return uiAlert('เบราว์เซอร์บล็อกหน้าต่างพิมพ์', 'กรุณาอนุญาต Pop-up สำหรับเว็บไซต์นี้', 'warning');

  win.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <title>Print ${receipt.bill_no}</title>
      <link href="https://fonts.googleapis.com/css2?family=Prompt:wght@400;600;700&display=swap" rel="stylesheet">
      <style>@page { margin: 0; } body { margin: 0; padding: 0; background: #fff; }</style>
    </head>
    <body onload="setTimeout(()=>{ window.print(); window.close(); }, 250);">${html}</body>
    </html>
  `);
  win.document.close();
}

export function initPrinterUI() {
  window.openPrinterSettingsModal = () => {
    const c = getPrinterSettings();
    document.getElementById('pr-shop-name').value = c.shopName;
    document.getElementById('pr-shop-phone').value = c.shopPhone;
    document.getElementById('pr-paper').value = c.paperSize;
    document.getElementById('pr-mode').value = c.mode;
    document.getElementById('pr-sn').value = c.sunmiSn || '';
    document.getElementById('pr-auto').checked = c.autoPrint;
    window.togglePrSnBox();
    document.getElementById('printer-settings-modal').classList.remove('hidden');
  };

  window.togglePrSnBox = () => {
    const mode = document.getElementById('pr-mode').value;
    document.getElementById('pr-sn-wrap').classList.toggle('hidden', mode !== 'SUNMI_CLOUD');
  };

  window.savePrinterConfigFromUI = () => {
    savePrinterSettings({
      shopName: document.getElementById('pr-shop-name').value.trim() || defaultSettings.shopName,
      shopPhone: document.getElementById('pr-shop-phone').value.trim(),
      paperSize: document.getElementById('pr-paper').value,
      mode: document.getElementById('pr-mode').value,
      sunmiSn: document.getElementById('pr-sn').value.trim().toUpperCase(),
      autoPrint: document.getElementById('pr-auto').checked
    });
    document.getElementById('printer-settings-modal').classList.add('hidden');
    showToast('บันทึกการตั้งค่า Sunmi Cloud เรียบร้อย', 'success');
  };

  window.testKickDrawerBtn = () => kickDrawerOnly();

  window.printCurrentPreviewBrowser = () => {
    if (window.__lastPreviewReceipt) printViaBrowserWindow(window.__lastPreviewReceipt);
  };
}