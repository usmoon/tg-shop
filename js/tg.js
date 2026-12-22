// Thin wrapper over Telegram.WebApp with fallbacks, so the shop also works in a normal browser.
const tg = window.Telegram?.WebApp;
export const inTg = !!tg && !!tg.platform && tg.platform !== 'unknown';
const ver = (v) => inTg && typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast(v);

export const initData = () => (inTg ? tg.initData : '');
export const user = () => (inTg ? tg.initDataUnsafe?.user ?? null : null);
export function startParam() {
  return (
    (inTg && tg.initDataUnsafe?.start_param) ||
    new URLSearchParams(location.search).get('tgWebAppStartParam') ||
    new URLSearchParams(location.search).get('startapp') ||
    ''
  );
}

export function init() {
  if (!inTg) return;
  tg.ready();
  tg.expand();
  try { if (ver('7.7')) tg.disableVerticalSwipes(); } catch { /* old client */ }
  setColors();
}

// The shop has its own light look (the channel's black on white), whatever the Telegram theme is.
const BG = '#ffffff';
const BAR = '#ffffff';
const ACC = '#111111';
const ACC_INK = '#ffffff';
function setColors() {
  if (!ver('6.1')) return;
  try {
    tg.setHeaderColor(ver('6.9') ? BG : 'bg_color');
    tg.setBackgroundColor(BG);
    if (ver('7.10')) tg.setBottomBarColor(BAR);
  } catch { /* ignore */ }
}

// ---- Main button: Telegram's native one, or our own fixed button in a browser ----
let mainCb = null;
let lastSpec = null;
export function setMain(spec) {
  lastSpec = spec;
  if (inTg && tg.MainButton) {
    const MB = tg.MainButton;
    if (mainCb) MB.offClick(mainCb);
    mainCb = null;
    if (!spec) { MB.hideProgress?.(); MB.hide(); return; }
    mainCb = () => { if (!lastSpec?.disabled && !lastSpec?.progress) lastSpec?.onClick?.(); };
    MB.onClick(mainCb);
    MB.setParams({
      text: String(spec.text).slice(0, 64),
      is_visible: true,
      is_active: !spec.disabled,
      color: spec.disabled ? '#f2f0ed' : ACC,
      text_color: spec.disabled ? '#a39d97' : ACC_INK,
    });
    if (spec.progress) MB.showProgress(false); else MB.hideProgress();
    return;
  }
  const b = document.getElementById('mainbtn');
  document.body.classList.toggle('has-main', !!spec);
  if (!spec) { b.hidden = true; b.onclick = null; return; }
  b.hidden = false;
  b.textContent = spec.text;
  b.disabled = !!spec.disabled;
  b.classList.toggle('loading', !!spec.progress);
  b.onclick = () => { if (!spec.progress) spec.onClick?.(); };
}

// ---- Back button ----
let backCb = null;
export function setBack(show, cb) {
  if (!inTg || !tg.BackButton || !ver('6.1')) return;
  const B = tg.BackButton;
  if (backCb) B.offClick(backCb);
  backCb = null;
  if (show) { backCb = cb; B.onClick(cb); B.show(); } else B.hide();
}
export const hasNativeBack = () => inTg && ver('6.1');

// ---- Haptics ----
const H = () => (ver('6.1') ? tg.HapticFeedback : null);
export const haptic = {
  tap: () => H()?.impactOccurred('light'),
  sel: () => H()?.selectionChanged(),
  ok: () => H()?.notificationOccurred('success'),
  err: () => H()?.notificationOccurred('error'),
};

// ---- Dialogs ----
// yes / no: own button labels, for questions where Telegram's "OK / Cancel" would be unclear ("Cancel the order?").
export function confirmBox(msg, yes, no) {
  return new Promise((resolve) => {
    if (ver('6.2') && yes) {
      const buttons = [{ id: 'no', type: 'default', text: no }, { id: 'yes', type: 'destructive', text: yes }];
      try { tg.showPopup({ message: msg, buttons }, (id) => resolve(id === 'yes')); return; } catch { /* popup busy */ }
    } else if (ver('6.2')) {
      try { tg.showConfirm(msg, (ok) => resolve(!!ok)); return; } catch { /* popup busy */ }
    }
    resolve(window.confirm(msg));
  });
}
export function alertBox(msg) {
  return new Promise((resolve) => {
    if (ver('6.2')) {
      try { tg.showAlert(msg, () => resolve()); return; } catch { /* popup busy */ }
    }
    window.alert(msg);
    resolve();
  });
}

export const canRequestPhone = () => ver('6.9');
export function requestPhone() {
  return new Promise((resolve) => {
    if (!ver('6.9')) return resolve(null);
    try {
      tg.requestContact((ok, res) => {
        const c = res?.responseUnsafe?.contact || res?.contact;
        resolve(ok && c?.phone_number ? c.phone_number : null);
      });
    } catch { resolve(null); }
  });
}

// Let the bot message the buyer (order confirmation, status updates). Never blocks the order.
export function ensureWriteAccess() {
  return new Promise((resolve) => {
    if (!ver('6.9') || tg.initDataUnsafe?.user?.allows_write_to_pm) return resolve(true);
    try { tg.requestWriteAccess((ok) => resolve(!!ok)); } catch { resolve(false); }
  });
}

// The buyer's location for the courier: Telegram's LocationManager (Bot API 8.0) or the browser's.
// Resolves {lat, lon} or null (no permission, no signal, 20 s timeout).
export function getLocation() {
  return new Promise((resolve) => {
    let settled = false;
    const done = (p) => {
      if (settled) return;
      settled = true;
      resolve(p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) ? { lat: p.latitude, lon: p.longitude } : null);
    };
    setTimeout(() => done(null), 20000);
    const browser = () => (navigator.geolocation
      ? navigator.geolocation.getCurrentPosition((p) => done(p.coords), () => done(null), { timeout: 15000, enableHighAccuracy: true })
      : done(null));
    const LM = ver('8.0') && tg.LocationManager;
    if (!LM) return browser();
    try {
      LM.init(() => (LM.isLocationAvailable ? LM.getLocation((d) => (d ? done(d) : browser())) : browser()));
    } catch { browser(); }
  });
}

export function openLink(url) {
  if (inTg && /^https:\/\/t\.me\//.test(url) && ver('6.1')) { tg.openTelegramLink(url); return; }
  if (inTg && /^https?:/.test(url)) { tg.openLink(url); return; }
  window.open(url, '_blank', 'noopener');
}

// Bot API 8.0: hand a message prepared by the bot to Telegram's chat picker. False when this app can't.
export function shareMessage(id, onSent) {
  if (!inTg || !ver('8.0') || typeof tg.shareMessage !== 'function') return false;
  try { tg.shareMessage(id, (sent) => { if (sent) onSent?.(); }); return true; } catch { return false; }
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* webview without clipboard API */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}

export function close() { if (inTg) tg.close(); }
