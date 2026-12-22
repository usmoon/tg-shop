// Backend access: Supabase (REST for the public catalogue, the "shop" Edge Function for everything else),
// or the localStorage demo when js/config.js is not filled in.
import { CONFIG } from './config.js';
import { initData } from './tg.js';
import { demoCatalog, demoCall } from './demo.js';
import { endSale } from './shared.js';

export const isDemo = !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_KEY;
const base = () => CONFIG.SUPABASE_URL.replace(/\/+$/, '');

function headers() {
  const h = { apikey: CONFIG.SUPABASE_KEY };
  // Legacy anon keys are JWTs and go in Authorization too; new publishable keys (sb_publishable_…) must not.
  if (CONFIG.SUPABASE_KEY.startsWith('eyJ')) h.Authorization = `Bearer ${CONFIG.SUPABASE_KEY}`;
  return h;
}

async function rest(path) {
  const r = await fetch(`${base()}/rest/v1/${path}`, { headers: headers() });
  if (!r.ok) throw new Error(`rest_${r.status}`);
  return r.json();
}

export async function loadCatalog() {
  if (isDemo) return demoCatalog();
  const [categories, products, settings] = await Promise.all([
    rest('categories?select=*&visible=eq.true&order=sort.asc,id.asc'),
    rest('products?select=*&visible=eq.true&order=sort.asc,id.desc'),
    rest('shop_settings?select=data&id=eq.1'),
  ]);
  return { categories, products: products.map((p) => endSale(p)), settings: settings[0]?.data || {} };
}

// Products often bought in the same order: { product id: [ids] } (public, computed by the database).
export async function boughtTogether() {
  if (isDemo) return demoCall('bought_together');
  const r = await fetch(`${base()}/rest/v1/rpc/shop_bought_together`, {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: '{}',
  });
  if (!r.ok) throw new Error(`rest_${r.status}`);
  return (await r.json()) || {};
}

// keepalive: the request goes out even if the mini app is being closed.
export async function call(action, payload = {}, keepalive = false) {
  if (isDemo) return demoCall(action, payload);
  const r = await fetch(`${base()}/functions/v1/${CONFIG.FUNCTION}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, initData: initData(), ...payload }),
    keepalive,
  });
  let j = {};
  try { j = await r.json(); } catch { /* non-JSON error page */ }
  if (!r.ok || j.error) throw new Error(j.error || `http_${r.status}`);
  return j;
}

// A photo from the phone as base64 JPEG, made smaller for sending.
export function photoData(file, max = 1280, q = 0.85) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k);
      c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', q).split(',')[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
    img.src = url;
  });
}
