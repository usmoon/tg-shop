// Demo mode: drawn sample goods + a backend that lives in localStorage.
import {
  cleanProduct, cleanCategory, cleanSettings, buildOrder, STATUSES, cleanCourier, variantKeys, variantQty,
  cleanPromo, cleanCode, newCodes, promoProblem, PROMO_RE, deliveryClock, LIMITS, endSale,
  payWaits, payTimes, editOrder, orderChanges, salePrice, regularPrice, cleanDay, planPosts, cleanAudience, IDLE_DAYS,
} from './shared.js';

const CHART_TOPS = 'O‘lcham / Размер | Ko‘krak, sm / Грудь, см | Bel, sm / Талия, см | Bo‘y, sm / Рост, см\nXS | 82–86 | 66–70 | 160–168\nS | 86–90 | 70–74 | 165–172\nM | 90–96 | 74–80 | 170–178\nL | 96–102 | 80–86 | 175–183\nXL | 102–108 | 86–92 | 180–188\nXXL | 108–114 | 92–98 | 185–193';
const CHART_PANTS = 'O‘lcham / Размер | Bel, sm / Талия, см | Son, sm / Бёдра, см\n28 | 71–74 | 88–91\n30 | 76–79 | 93–96\n32 | 81–84 | 98–101\n34 | 86–89 | 103–106\n36 | 91–94 | 108–111';
const CHART_SHOES = 'EU | RU | Oyoq uzunligi, sm / Длина стопы, см\n38 | 37 | 24\n39 | 38 | 25\n40 | 39 | 25.5\n41 | 40 | 26.5\n42 | 41 | 27\n43 | 42 | 27.5\n44 | 43 | 28.5';
const DEMO_CHARTS = { 1: CHART_TOPS, 2: CHART_TOPS, 3: CHART_PANTS, 4: CHART_TOPS, 5: CHART_TOPS, 6: CHART_SHOES };
const DEMO_PROMOS = [
  { code: 'SALE10', kind: 'percent', value: 10, min_total: 0, max_uses: null, used: 0, once_per_user: false, until: null, active: true },
  { code: 'WELCOME', kind: 'amount', value: 30000, min_total: 300000, max_uses: 100, used: 0, once_per_user: true, until: null, active: true },
];

// ---------- flat "product photo" illustrations ----------
function mix(a, b, k) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('');
}
const lum = (h) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// worn: the same thing on a drawn person, for the "on a model" photos.
const SKIN = '#e3bf9f';
const PERSON = `<path d="M136 250 L134 388 M164 250 L166 388" stroke="#4b4f58" stroke-width="25" stroke-linecap="round"/>`
  + `<path d="M108 146 L98 238 M192 146 L202 238" stroke="${SKIN}" stroke-width="13" stroke-linecap="round"/>`
  + `<path d="M150 92 L150 120" stroke="${SKIN}" stroke-width="17"/><circle cx="150" cy="70" r="24" fill="${SKIN}"/>`
  + '<path d="M125 72 Q122 40 150 40 Q178 40 175 72 Q168 54 150 55 Q132 54 125 72 Z" fill="#4a3528"/>';
function garment(type, c, bg, worn = false) {
  const dark = lum(c) < 0.3;
  const d = mix(c, '#000000', dark ? 0.35 : 0.16);
  const ln = dark ? mix(c, '#ffffff', 0.28) : mix(c, '#000000', 0.32);
  const lt = mix(c, '#ffffff', 0.2);
  const st = `stroke="${ln}" stroke-width="1.6" stroke-linejoin="round"`;
  const line = (dd, w = 2, op = 0.7) => `<path d="${dd}" fill="none" stroke="${ln}" stroke-width="${w}" stroke-linecap="round" opacity="${op}"/>`;
  const shade = (dd) => `<path d="${dd}" fill="#000" opacity=".07"/>`;
  let shadowY = 352;
  let g = '';
  switch (type) {
    case 'tee':
    case 'polo':
      g = `<path d="M98 100 L128 84 Q150 102 172 84 L202 100 L244 132 L224 172 L202 160 L202 326 Q150 334 98 326 L98 160 L76 172 L56 132 Z" fill="${c}" ${st}/>`
        + shade('M176 156 L202 160 L202 326 Q190 329 176 330 Z')
        + line('M65 127 L85 166') + line('M235 127 L215 166') + line('M98 314 Q150 322 202 314', 2, 0.5);
      g += type === 'tee'
        ? `<path d="M126 85 Q150 110 174 85" fill="none" stroke="${d}" stroke-width="7" stroke-linecap="round"/>`
        : `<path d="M128 84 L150 106 L139 118 L120 93 Z" fill="${lt}" ${st}/><path d="M172 84 L150 106 L161 118 L180 93 Z" fill="${lt}" ${st}/>`
          + `<rect x="145" y="106" width="10" height="40" rx="2" fill="none" stroke="${ln}" stroke-width="1.6"/>`
          + `<circle cx="150" cy="118" r="2.6" fill="${ln}"/><circle cx="150" cy="134" r="2.6" fill="${ln}"/>`;
      break;
    case 'hoodie':
      g = `<path d="M100 108 L124 94 Q150 112 176 94 L200 108 L230 140 L252 302 L228 310 L212 186 L204 186 L204 322 Q150 330 96 322 L96 186 L88 186 L72 310 L48 302 L70 140 Z" fill="${c}" ${st}/>`
        + shade('M180 186 L204 186 L204 322 Q192 326 180 327 Z')
        + `<path d="M120 106 Q108 58 150 52 Q192 58 180 106 Q150 122 120 106 Z" fill="${c}" ${st}/>`
        + `<path d="M132 103 Q132 72 150 70 Q168 72 168 103 Q150 112 132 103 Z" fill="${d}"/>`
        + `<path d="M114 252 L186 252 L196 300 L104 300 Z" fill="none" stroke="${ln}" stroke-width="1.8" opacity=".7"/>`
        + `<path d="M48 302 L72 310 L70 324 L46 316 Z" fill="${d}"/><path d="M252 302 L228 310 L230 324 L254 316 Z" fill="${d}"/>`
        + `<path d="M96 314 Q150 322 204 314 L204 330 Q150 338 96 330 Z" fill="${d}"/>`
        + line('M142 110 L140 158', 3, 0.9) + line('M158 110 L160 158', 3, 0.9)
        + `<circle cx="140" cy="160" r="3" fill="${ln}"/><circle cx="160" cy="160" r="3" fill="${ln}"/>`;
      break;
    case 'shirt':
      g = `<path d="M100 104 L130 88 L170 88 L200 104 L232 140 L250 302 L228 308 L212 186 L204 186 L204 326 Q150 334 96 326 L96 186 L88 186 L72 308 L50 302 L68 140 Z" fill="${c}" ${st}/>`
        + shade('M180 186 L204 186 L204 326 Q192 330 180 331 Z')
        + `<path d="M130 88 L150 116 L136 126 L120 97 Z" fill="${lt}" ${st}/><path d="M170 88 L150 116 L164 126 L180 97 Z" fill="${lt}" ${st}/>`
        + line('M150 116 L150 326', 1.6)
        + [0, 1, 2, 3, 4, 5].map((i) => `<circle cx="150" cy="${142 + i * 30}" r="2.6" fill="${ln}"/>`).join('')
        + `<path d="M164 150 L188 150 L188 174 Q176 178 164 174 Z" fill="none" stroke="${ln}" stroke-width="1.6" opacity=".7"/>`
        + `<path d="M50 302 L72 308 L70 322 L48 316 Z" fill="${lt}" ${st}/><path d="M250 302 L228 308 L230 322 L252 316 Z" fill="${lt}" ${st}/>`;
      break;
    case 'pants':
      g = `<path d="M104 70 L196 70 L208 334 L162 334 L151 152 L149 152 L138 334 L92 334 Z" fill="${c}" ${st}/>`
        + shade('M180 88 L197 88 L208 334 L190 334 Z')
        + `<path d="M104 70 L196 70 L197 88 L103 88 Z" fill="${d}"/>`
        + `<rect x="117" y="66" width="5" height="25" rx="1" fill="${d}" ${st}/><rect x="178" y="66" width="5" height="25" rx="1" fill="${d}" ${st}/>`
        + line('M150 88 Q151 118 143 134', 1.8) + line('M108 92 Q124 112 140 92', 1.8) + line('M160 92 Q176 112 192 92', 1.8)
        + line('M93 322 L138 322', 1.6, 0.5) + line('M162 322 L207 322', 1.6, 0.5);
      break;
    case 'dress':
      g = line('M124 101 L130 60', 5, 1).replace(ln, c) + line('M176 101 L170 60', 5, 1).replace(ln, c)
        + `<path d="M114 166 Q150 176 186 166 L232 334 Q150 350 68 334 Z" fill="${c}" ${st}/>`
        + `<path d="M118 100 L138 100 L150 124 L162 100 L182 100 L186 168 Q150 178 114 168 Z" fill="${c}" ${st}/>`
        + shade('M168 172 L186 168 L232 334 Q214 338 200 340 Z')
        + `<path d="M114 162 Q150 172 186 162 L187 176 Q150 186 113 176 Z" fill="${d}"/>`
        + line('M134 190 L116 334', 1.5, 0.35) + line('M150 192 L150 342', 1.5, 0.35) + line('M166 190 L184 334', 1.5, 0.35);
      break;
    case 'puffer':
      g = `<path d="M98 100 L124 84 L176 84 L202 100 L236 136 L254 300 L226 308 L212 184 L208 184 L208 320 Q150 330 92 320 L92 184 L88 184 L74 308 L46 300 L64 136 Z" fill="${c}" ${st}/>`
        + shade('M182 184 L208 184 L208 320 Q196 324 182 325 Z')
        + `<path d="M122 86 L122 60 Q150 52 178 60 L178 86 Q150 96 122 86 Z" fill="${c}" ${st}/>`
        + [136, 176, 216, 256, 296].map((y) => line(`M94 ${y} Q150 ${y + 10} 206 ${y}`, 1.8, 0.45)).join('')
        + [180, 220, 260].map((y) => line(`M${66 - (y - 180) / 10} ${y} L88 ${y - 4}`, 1.8, 0.45) + line(`M${234 + (y - 180) / 10} ${y} L212 ${y - 4}`, 1.8, 0.45)).join('')
        + line('M150 88 L150 324', 3, 0.9)
        + line('M110 246 L114 280', 2, 0.6) + line('M190 246 L186 280', 2, 0.6);
      break;
    case 'sneaker': {
      shadowY = 300;
      const sole = lum(c) > 0.85 ? '#e4e1db' : '#f7f6f2';
      g = `<path d="M50 262 Q48 222 84 214 L128 206 Q150 184 178 186 L206 200 Q226 222 252 230 Q266 236 264 262 Z" fill="${c}" ${st}/>`
        + `<path d="M140 200 Q160 188 186 192 L182 201 Q160 198 146 207 Z" fill="${d}"/>`
        + `<path d="M50 262 Q48 232 70 222 L88 230 Q72 240 72 262 Z" fill="#000" opacity=".08"/>`
        + `<path d="M92 252 Q150 228 214 238 L218 248 Q150 240 96 262 Z" fill="${dark ? lt : d}"/>`
        + `<path d="M250 232 Q262 236 264 250 L256 252 Q254 240 246 236 Z" fill="${d}"/>`
        + line('M148 210 L172 222', 3, 0.9) + line('M138 216 L162 229', 3, 0.9) + line('M128 222 L152 236', 3, 0.9)
        + `<path d="M44 262 L268 262 Q272 284 250 290 L64 290 Q42 288 44 262 Z" fill="${sole}" stroke="#cfcac2" stroke-width="1.6"/>`
        + `<path d="M50 272 L266 272" stroke="#d8d3cb" stroke-width="1.6"/>`;
      break;
    }
    case 'cap':
      shadowY = 284;
      g = `<path d="M84 250 Q86 160 160 156 Q232 160 234 250 Z" fill="${c}" ${st}/>`
        + `<path d="M190 244 Q262 234 282 262 Q244 276 186 258 Z" fill="${d}" ${st}/>`
        + line('M160 158 Q150 204 152 250', 1.8, 0.5) + line('M160 158 Q198 196 208 250', 1.8, 0.5) + line('M160 158 Q120 196 112 250', 1.8, 0.5)
        + `<circle cx="160" cy="157" r="6" fill="${d}"/>`
        + `<circle cx="132" cy="196" r="2.2" fill="${ln}" opacity=".6"/><circle cx="186" cy="196" r="2.2" fill="${ln}" opacity=".6"/>`;
      break;
  }
  if (worn) { g = `${PERSON}<g transform="translate(60 62) scale(.6)">${g}</g>`; shadowY = 392; }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><rect width="300" height="400" fill="${bg}"/><ellipse cx="150" cy="${shadowY}" rx="100" ry="9" fill="#000" opacity=".07"/>${g}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// ---------- sample catalogue ----------
const C = {
  black: { hex: '#1f1f22', name_uz: 'Qora', name_ru: 'Чёрный' },
  white: { hex: '#f7f6f2', name_uz: 'Oq', name_ru: 'Белый' },
  grey: { hex: '#a7a9ac', name_uz: 'Kulrang', name_ru: 'Серый' },
  navy: { hex: '#26324f', name_uz: 'To‘q ko‘k', name_ru: 'Тёмно-синий' },
  sage: { hex: '#9caf94', name_uz: 'Shalfey', name_ru: 'Шалфей' },
  beige: { hex: '#d9c7ae', name_uz: 'Bej', name_ru: 'Бежевый' },
  olive: { hex: '#6f7552', name_uz: 'Zaytun', name_ru: 'Оливковый' },
  denim: { hex: '#4a6a94', name_uz: 'Ko‘k', name_ru: 'Синий' },
  khaki: { hex: '#b8a47e', name_uz: 'Xaki', name_ru: 'Хаки' },
  cream: { hex: '#efe6d2', name_uz: 'Krem', name_ru: 'Кремовый' },
  sky: { hex: '#bfd4e8', name_uz: 'Havorang', name_ru: 'Голубой' },
};
const BG = ['#ece8e1', '#e4e8eb', '#eae5e9', '#e6eae2', '#efe8df'];
const ALPHA = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));

const SAMPLE = [
  [1, 'tee', 'Oversize futbolka «Basic»', 'Футболка оверсайз «Basic»', 129000, null, [C.white, C.black, C.sage], ALPHA.slice(1, 5), true,
    'Qalin 100% paxta (220 g/m²), keng bichim. 40° da yuving, teskarisiga dazmollang.',
    'Плотный хлопок 100% (220 г/м²), свободный крой. Стирка при 40°, гладить с изнанки.'],
  [2, 'hoodie', 'Xudi «Cloud»', 'Худи «Cloud»', 289000, 349000, [C.grey, C.navy], ALPHA.slice(1), false,
    'Ichi yumshoq tukli futer, kapyushon va kenguru cho‘ntak. Erkaklar va ayollar uchun.',
    'Футер с мягким начёсом, капюшон и карман-кенгуру. Унисекс.'],
  [3, 'pants', 'Jinsi «Straight 90s»', 'Джинсы «Straight 90s»', 319000, null, [C.denim, C.black], range(28, 36).filter((s) => s !== '35'), false,
    'To‘g‘ri bichim, o‘rta beli. 100% paxta denim, yuvilganda kirishmaydi.',
    'Прямой крой, средняя посадка. Деним 100% хлопок, не садится после стирки.'],
  [4, 'shirt', 'Ko‘ylak «Oxford»', 'Рубашка «Oxford»', 219000, null, [C.white, C.sky], ALPHA.slice(1, 5), false,
    'Klassik oxford mato, tugmali yoqa. Ishga ham, sayrga ham.',
    'Классическая ткань оксфорд, воротник на пуговицах. И в офис, и на прогулку.'],
  [2, 'puffer', 'Kurtka «Puffer»', 'Пуховик «Puffer»', 549000, 690000, [C.black, C.cream], ALPHA.slice(1, 5), true,
    'Yengil va issiq, −15° gacha. Suv o‘tkazmaydigan mato, baland yoqa.',
    'Лёгкий и тёплый, до −15°. Водоотталкивающая ткань, высокий воротник.'],
  [5, 'dress', 'Ko‘ylak «Midi Linen»', 'Платье «Midi Linen»', 359000, null, [C.beige, C.olive], ALPHA.slice(0, 4), true,
    'Zig‘ir va paxta, midi uzunlik, belbog‘ bilan. Yoz uchun yengil.',
    'Лён с хлопком, длина миди, с поясом. Лёгкое, для лета.'],
  [6, 'sneaker', 'Krossovka «Run Lite»', 'Кроссовки «Run Lite»', 459000, null, [C.white, C.black], range(36, 45), false,
    'Yengil taglik, nafas oladigan to‘r mato. Har kuni kiyish uchun.',
    'Лёгкая подошва, дышащая сетка. На каждый день.'],
  [7, 'cap', 'Kepka «Logo»', 'Кепка «Logo»', 89000, null, [C.black, C.beige, C.navy], [], false,
    'Paxta, orqasida o‘lchamni sozlash tasmasi. Yagona o‘lcham.',
    'Хлопок, регулируемый ремешок сзади. Единый размер.'],
  [1, 'polo', 'Polo «Pique»', 'Поло «Pique»', 179000, null, [C.navy, C.white], ALPHA.slice(1), false,
    'Pike to‘qima, ikki tugmali yoqa.', 'Трикотаж пике, воротник на двух пуговицах.'],
  [3, 'pants', 'Shim «Chino»', 'Брюки «Chino»', 249000, 299000, [C.khaki, C.beige, C.black], range(28, 36).filter((s) => s !== '35'), false,
    'Elastan qo‘shilgan paxta, toraygan bichim.', 'Хлопок с эластаном, зауженный крой.'],
];

const WORN = ['tee', 'hoodie', 'shirt', 'polo', 'puffer', 'dress'];
const FIT = { puffer: 'small', sneaker: 'small', hoodie: 'large' };

function defaults() {
  const categories = [
    ['Futbolkalar', 'Футболки'], ['Xudi va kurtkalar', 'Худи и куртки'], ['Shimlar', 'Брюки и джинсы'],
    ['Ko‘ylaklar', 'Рубашки'], ['Ayollar uchun', 'Для женщин'], ['Poyabzal', 'Обувь'], ['Aksessuarlar', 'Аксессуары'],
  ].map(([name_uz, name_ru], i) => ({ id: i + 1, name_uz, name_ru, sort: i, visible: true, size_chart: DEMO_CHARTS[i + 1] || '' }));
  const products = SAMPLE.map(([cat, type, name_uz, name_ru, price, old_price, colors, sizes, is_new, desc_uz, desc_ru], i) => {
    const bg = BG[i % BG.length];
    const flat = colors.map((col) => garment(type, col.hex, bg));
    const worn = WORN.includes(type) ? colors.map((col) => garment(type, col.hex, bg, true)) : [];
    const p = {
      id: SAMPLE.length - i, category_id: cat, name_uz, name_ru, desc_uz, desc_ru, price, old_price,
      colors: colors.map((col, k) => ({ ...col, photos: [flat[k], worn[k]].filter(Boolean) })), sizes, is_new,
      in_stock: type !== 'polo', visible: true, sort: 0, photos: flat.flatMap((u, k) => [u, worn[k]].filter(Boolean)),
      track_stock: type !== 'polo' && type !== 'cap', stock: {}, version: 1,
      fit: FIT[type] || '', model_photos: worn,
    };
    // Varied sample stock: some variants sold out, some with 1–2 left.
    if (p.track_stock) variantKeys(p).forEach((k, n) => { p.stock[k] = [6, 0, 2, 9, 1, 4, 12, 3][(n + i) % 8]; });
    return p;
  });
  const settings = {
    shop_name: 'LIBOS',
    tagline_uz: 'Kiyim va poyabzal · Toshkent bo‘ylab yetkazib berish',
    tagline_ru: 'Одежда и обувь · Доставка по Ташкенту',
    delivery_price: 25000, free_from: 500000,
    pickup_address: 'Toshkent, Chilonzor tumani',
    card_number: '8600 0000 0000 0000', card_owner: 'DEMO',
    channel: '', contact: '', orders_chat: '', post_lang: 'uz', admin_lang: 'uz',
    pay_click: true, pay_payme: true, seller_info: '', remind_hours: 3, digest_hour: 9, low_stock: 2, pay_hours: 24,
    zones: clone(DEMO_ZONES), gifts: clone(DEMO_GIFTS), looks: clone(DEMO_LOOKS),
    showroom: {
      on: true, addr_uz: 'Toshkent, Chilonzor tumani', addr_ru: 'Ташкент, Чиланзарский район', hours: '11:00–20:00',
      text_uz: 'Hamma narsani ko‘rib, kiyib ko‘rish mumkin.', text_ru: 'Все вещи можно посмотреть и примерить.', map: '', photos: [],
    },
  };
  return {
    categories, products, settings, orders: [], staff: [], seq: { product: 100, category: 100, order: 1000, broadcast: 0 },
    promos: clone(DEMO_PROMOS), waits: [], broadcasts: [], news: true, v3: true,
  };
}

// Delivery zones of the demo: the city with a day and time to choose, the region and other regions with a term.
const DEMO_ZONES = [
  { id: 'z1', name_uz: 'Toshkent shahri', name_ru: 'Ташкент', price: 25000, free_from: 500000, slots: true, days_min: 0, days_max: 0 },
  { id: 'z2', name_uz: 'Toshkent viloyati', name_ru: 'Ташкентская область', price: 35000, free_from: 0, slots: false, days_min: 1, days_max: 2 },
  { id: 'z3', name_uz: 'Boshqa viloyatlar', name_ru: 'Другие регионы', price: 45000, free_from: 0, slots: false, days_min: 2, days_max: 4 },
];

// Gifts of the demo: a name without stock, and a product (the cap).
const DEMO_GIFTS = [
  { id: 'g1', from: 300000, product_id: null, name_uz: 'Paypoq, 1 juft', name_ru: 'Носки, 1 пара' },
  { id: 'g2', from: 800000, product_id: 3, name_uz: '', name_ru: '' },
];

// Ready looks of the demo.
const DEMO_LOOKS = [
  { id: 'l1', name_uz: 'Har kunlik', name_ru: 'На каждый день', photo: '', pct: 10, visible: true, items: [{ id: 9, color: '#a7a9ac' }, { id: 8, color: '#4a6a94' }, { id: 4, color: '#f7f6f2' }] },
  { id: 'l2', name_uz: 'Yengil klassika', name_ru: 'Лёгкая классика', photo: '', pct: 0, visible: true, items: [{ id: 7, color: '#bfd4e8' }, { id: 1, color: '#d9c7ae' }] },
];

// ---------- localStorage "database" ----------
const KEY = 'shop_demo_db_v2';
let db;
function load() {
  if (db) return db;
  try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; }
  if (!db?.products) db = defaults();
  if (!db.v3) {
    // A demo saved before v3: add the new parts, keep everything else.
    db.categories.forEach((c) => { c.size_chart ??= DEMO_CHARTS[c.id] || ''; });
    Object.assign(db, { promos: clone(DEMO_PROMOS), waits: [], broadcasts: [], news: true, v3: true });
    db.settings.remind_hours ??= 3;
    db.seq.broadcast ??= 0;
  }
  if (db.settings && db.settings.digest_hour === undefined) {
    // A demo saved before the morning summary.
    db.settings.digest_hour = 9;
    db.settings.low_stock = 2;
  }
  if (db.settings && db.settings.zones === undefined) db.settings.zones = clone(DEMO_ZONES); // saved before the zones
  if (db.settings) db.settings.pay_hours ??= 24; // saved before the time to pay
  if (db.settings) db.settings.gifts ??= clone(DEMO_GIFTS); // saved before the gifts
  if (db.settings) db.settings.looks ??= clone(DEMO_LOOKS); // saved before the looks
  db.products.forEach((p) => { p.fit ??= ''; p.model_photos ??= []; });
  db.posts ??= []; // posts in the channel by a schedule
  db.seq.post ??= 0;
  db.sales ??= []; // sold in the shop itself
  db.seq.sale ??= 0;
  db.orders.forEach((o) => { o.rev ??= 0; }); // saved before the shop could change an order
  return db;
}
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full (big photos) */ }
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Sales whose last day has passed (shop_end_sales).
function endSales(d) {
  d.products = d.products.map((p) => { const x = endSale(p); return x === p ? p : { ...x, version: (p.version || 0) + 1 }; });
}
// Sold in the shop: shop_store_sale and shop_store_undo.
function storeSale(d, b) {
  const qty = Math.floor(Number(b.qty));
  const price = Math.round(Number(b.price));
  if (!(qty >= 1 && qty <= 999)) fail('bad_amount');
  if (!(price >= 1 && price <= 1e9)) fail('bad_price');
  const p = d.products.find((x) => x.id === Number(b.id)) || fail('not_found');
  const dup = d.sales.find((x) => x.nonce === b.nonce);
  if (dup) return { sale: dup, product: p };
  const key = String(b.key ?? '|');
  if (p.track_stock) {
    if (!(key in p.stock)) fail('stale');
    if (p.stock[key] < qty) fail('unavailable');
    p.stock[key] -= qty;
    p.version = (p.version || 0) + 1;
  }
  const [hex, size] = key.split('|');
  const c = (p.colors || []).find((x) => x.hex === hex);
  const sale = {
    id: ++d.seq.sale, created_at: new Date().toISOString(), product_id: p.id, name_uz: p.name_uz, name_ru: p.name_ru, vkey: key,
    color: c ? { hex: c.hex, name_uz: c.name_uz, name_ru: c.name_ru } : null, size: size || null, qty, price,
    took_stock: !!p.track_stock, sold_by: 1, nonce: b.nonce, canceled_at: null,
  };
  d.sales.unshift(sale);
  return { sale, product: p };
}
function undoSale(d, id) {
  const sale = d.sales.find((x) => x.id === Number(id)) || fail('not_found');
  if (sale.canceled_at) return { sale, product: null };
  const p = d.products.find((x) => x.id === sale.product_id);
  const back = !!(sale.took_stock && p?.track_stock && sale.vkey in p.stock);
  if (back) { p.stock[sale.vkey] += sale.qty; p.version = (p.version || 0) + 1; takeWaits(d); }
  sale.canceled_at = new Date().toISOString();
  return { sale, product: back ? p : null };
}

export async function demoCatalog() {
  const d = load();
  endSales(d);
  await wait(250);
  return clone({
    categories: d.categories.filter((c) => c.visible).sort((a, b) => a.sort - b.sort),
    products: d.products.filter((p) => p.visible),
    settings: d.settings,
  });
}

// The demo backend copies the database functions in supabase/schema.sql (shop_place_order, shop_set_status…).
const fail = (code) => { throw new Error(code); };
const orderBy = (d, id) => d.orders.find((x) => x.id === Number(id)) || fail('not_found');

// The trigger shop_order_guard: the time to pay starts, stops or goes on after a change of the order.
function payClock(d, o, waited) {
  const waits = payWaits(o);
  if (waits && waited) return;
  const hours = Number(d.settings.pay_hours) || 0;
  const x = waits && hours ? payTimes(Date.now(), hours) : null;
  o.pay_due = x ? new Date(x.due).toISOString() : null;
  o.pay_remind_at = x ? new Date(x.remind).toISOString() : null;
  o.pay_reminded_at = null;
}
// What the timer does on the server (shop_take_pay_reminder, shop_cancel_unpaid); the demo has no messages.
function chasePayments(d) {
  if (!Number(d.settings.pay_hours)) return;
  const now = Date.now();
  for (const o of d.orders) {
    if (!o.pay_due) continue;
    const due = Date.parse(o.pay_due);
    if (o.pay_reminded_at && due <= now) {
      setStatus(d, { id: o.id, status: 'canceled' });
      o.canceled_by = 'unpaid';
    } else if (!o.pay_reminded_at && Date.parse(o.pay_remind_at) <= now) {
      o.pay_reminded_at = new Date(now).toISOString();
      o.pay_due = new Date(Math.max(due, now + due - Date.parse(o.pay_remind_at))).toISOString();
    }
  }
}

function placeOrder(d, o, me) {
  const dup = o.nonce && d.orders.find((x) => x.tg_user_id === me.id && x.nonce === o.nonce);
  if (dup) return { order: dup, stock: [], duplicate: true };
  if (d.orders.filter((x) => x.tg_user_id === me.id && x.status === 'new').length >= 3) fail('too_many_open');
  const moves = [];
  for (const it of o.items) {
    const p = d.products.find((x) => x.id === it.id);
    if (!p || !p.visible || p.price !== it.price || !!p.track_stock !== it.tracked) fail('stale');
    if (it.tracked) {
      const before = Number(p.stock?.[it.key]) || 0;
      if (!(it.key in p.stock) || before < it.qty) fail('unavailable');
      moves.push({ p, key: it.key, before, after: before - it.qty });
    } else if (!p.in_stock) fail('unavailable');
  }
  const g = o.gift?.product_id ? d.products.find((x) => x.id === o.gift.product_id) : null;
  if (o.gift?.product_id) {
    if (!g || !g.visible || !!g.track_stock !== o.gift.tracked) fail('stale');
    if (o.gift.tracked) {
      const had = moves.filter((m) => m.p === g && m.key === o.gift.key).pop();
      const before = had ? had.after : Number(g.stock?.[o.gift.key]) || 0;
      if (before < 1) fail('stale');
      moves.push({ p: g, key: o.gift.key, before, after: before - 1 });
    } else if (!g.in_stock) fail('stale');
  }
  let pr = null;
  if (o.promo_code) {
    pr = (d.promos || []).find((x) => x.code === o.promo_code);
    if (!pr || promoProblem(pr, o.subtotal - o.look_discount) === 'promo') fail('promo');
    if (pr.once_per_user && d.orders.some((x) => x.tg_user_id === me.id && x.promo_code === pr.code && x.status !== 'canceled')) fail('promo_used');
    if (o.subtotal - o.look_discount < pr.min_total) fail('promo_min');
  } else if (o.discount) fail('stale');
  moves.forEach((m) => { m.p.stock[m.key] = m.after; m.p.version = (m.p.version || 0) + 1; });
  if (pr) pr.used += 1;
  const order = {
    id: ++d.seq.order, created_at: new Date().toISOString(), tg_user_id: me.id, tg_username: 'demo', ...o,
    paid: false, paid_at: null, courier: null, admin_notice: 'sent', status_notice: 'sent', payment_notice: null, stock_returned: false,
    rating: null, rating_comment: '', rated_at: null, pay_hold: false,
    rev: 0, edited_at: null, edit_notice: null, paid_total: null, promo_batch: pr?.batch || null, promo_name: pr?.batch_name || '',
  };
  payClock(d, order, false);
  d.orders.unshift(order);
  return { order, stock: moves.map((m) => ({ id: m.p.id, key: m.key, before: m.before, after: m.after })), duplicate: false };
}

function setStatus(d, b) {
  if (!STATUSES.includes(b.status)) fail('bad_status');
  const o = orderBy(d, b.id);
  if (b.from && o.status !== b.from) fail('stale');
  if (o.status === 'canceled') return b.status === 'canceled' ? { order: o, changed: false } : fail('closed');
  const courier = b.status === 'shipping' && b.courier ? cleanCourier(b.courier) || fail('courier') : null;
  if (o.status === b.status && (b.status !== 'shipping' || !courier)) return { order: o, changed: false };
  const waited = payWaits(o);
  o.courier = b.status === 'shipping' ? courier || (o.status === 'shipping' ? o.courier : null) : null;
  o.status = b.status;
  o.status_notice = 'sent';
  payClock(d, o, waited);
  if (o.status === 'canceled' && !o.stock_returned) {
    for (const it of [...o.items, ...(o.gift?.product_id ? [{ ...o.gift, id: o.gift.product_id, qty: 1 }] : [])]) {
      const p = d.products.find((x) => x.id === it.id);
      if (it.tracked && p?.track_stock && it.key in p.stock) p.stock[it.key] += it.qty;
    }
    const pr = o.promo_code && (d.promos || []).find((x) => x.code === o.promo_code);
    if (pr) pr.used = Math.max(0, pr.used - 1);
    o.stock_returned = true;
    takeWaits(d);
  }
  return { order: o, changed: true };
}

// shop_edit_order: only the difference between the old and the new order moves in the stock.
function changeOrder(d, b) {
  const o = orderBy(d, b.id);
  if (o.status === 'done' || o.status === 'canceled') fail('closed');
  if (o.rev !== Number(b.rev)) fail('stale');
  const next = editOrder(o, d.products, d.settings, b, (d.promos || []).find((x) => x.code === o.promo_code) || null);
  if (next.total !== Number(b.total)) fail('stale');
  if (!orderChanges(o, next).length) return { order: o, changed: false };
  const moves = new Map();
  const put = (id, key, n) => moves.set(`${id}/${key}`, { id, key, n: (moves.get(`${id}/${key}`)?.n || 0) + n });
  for (const [x, k] of [[o, 1], [next, -1]]) {
    for (const i of x.items) if (i.tracked) put(i.id, i.key, k * i.qty);
    if (x.gift?.tracked) put(x.gift.product_id, x.gift.key, k);
  }
  const todo = [...moves.values()].map((m) => ({ ...m, p: d.products.find((x) => x.id === m.id) })).filter((m) => m.n && m.p?.track_stock && m.key in m.p.stock);
  if (todo.some((m) => m.p.stock[m.key] + m.n < 0)) fail('unavailable');
  todo.forEach((m) => { m.p.stock[m.key] += m.n; m.p.version = (m.p.version || 0) + 1; });
  const was = o.paid ? o.paid_total ?? o.total : null;
  Object.assign(o, next, { rev: o.rev + 1, edited_at: new Date().toISOString(), edit_notice: 'sent', paid_total: was === next.total ? null : was });
  takeWaits(d);
  return { order: o, changed: true };
}
// shop_bulk: one action for the marked products.
function bulk(d, b) {
  const ids = [...new Set((b.ids || []).map(Number))].filter((n) => n > 0);
  if (!ids.length || ids.length > LIMITS.bulk) fail('bad_op');
  const rows = d.products.filter((p) => ids.includes(p.id));
  if (b.op === 'delete') {
    d.products = d.products.filter((p) => !ids.includes(p.id));
    return { deleted: rows.map((p) => p.id) };
  }
  const change = (list, patch) => list.map((p) => Object.assign(p, patch(p), { version: (p.version || 0) + 1 }));
  if (b.op === 'hide' || b.op === 'show') return { products: change(rows.filter((p) => p.visible !== (b.op === 'show')), () => ({ visible: b.op === 'show' })) };
  if (b.op === 'sale') {
    const pct = Math.round(Number(b.pct)) || 0;
    const until = cleanDay(b.until);
    if (until && until < deliveryClock().today) fail('sale_date');
    if (pct < 1 || pct > 90) fail('bad_pct');
    return { products: change(rows.filter((p) => p.price > 0), (p) => ({ old_price: regularPrice(p), price: salePrice(regularPrice(p), pct), sale_until: until })) };
  }
  if (b.op === 'sale_off') return { products: change(rows.filter((p) => p.old_price > p.price), (p) => ({ price: p.old_price, old_price: null, sale_until: null })) };
  return fail('bad_op');
}
// shop_promo_report: what each code (or a set of codes) brought.
function promoReport(d, since = 0) {
  const rows = {};
  for (const o of d.orders) {
    if (!o.promo_code || Date.parse(o.created_at) < since) continue;
    const key = o.promo_batch || o.promo_code;
    const r = (rows[key] ||= { key, batch: o.promo_batch || null, name: o.promo_name || '', code: o.promo_code, orders: 0, canceled: 0, buyers: 0, new_buyers: 0, revenue: 0, discounts: 0, who: new Set(), fresh: new Set() });
    if (o.status === 'canceled') { r.canceled++; continue; }
    r.orders++;
    r.revenue += o.total;
    r.discounts += o.discount || 0;
    r.who.add(o.tg_user_id);
    if (!d.orders.some((x) => x.tg_user_id === o.tg_user_id && x.id < o.id && x.status !== 'canceled')) r.fresh.add(o.tg_user_id);
  }
  return Object.values(rows).map(({ who, fresh, ...r }) => ({ ...r, buyers: who.size, new_buyers: fresh.size }))
    .sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
}

// shop_news_groups: the demo has one subscriber, the visitor.
function newsGroups(d) {
  const on = d.news ? 1 : 0;
  const live = d.orders.filter((o) => o.status !== 'canceled');
  const last = Math.max(0, ...live.map((o) => Date.parse(o.created_at)));
  const sizes = [...new Set(live.flatMap((o) => o.items.map((i) => i.size)).filter(Boolean))].sort();
  return {
    all: on, bought: live.length ? on : 0, never: live.length ? 0 : on,
    idle: Object.fromEntries(IDLE_DAYS.map((n) => [n, last && last < Date.now() - n * 86400000 ? on : 0])),
    sizes: on ? sizes.map((size) => ({ size, n: 1 })) : [],
  };
}
// The posts of the plan. In the demo the time of a post simply passes.
const waitingPosts = (d) => d.posts.filter((x) => x.status === 'waiting').sort((a, b) => a.due_at.localeCompare(b.due_at));
function listPosts(d) {
  for (const x of d.posts) if (x.status === 'waiting' && Date.parse(x.due_at) <= Date.now()) Object.assign(x, { status: 'posted', posted_at: x.due_at });
  d.posts = d.posts.filter((x) => d.products.some((p) => p.id === x.product_id));
  return clone({ posts: waitingPosts(d), log: d.posts.filter((x) => x.status !== 'waiting').sort((a, b) => b.due_at.localeCompare(a.due_at)).slice(0, 30) });
}

// Back-in-stock requests whose variant can be bought again are "sent" (dropped) in the demo.
function takeWaits(d) {
  d.waits = (d.waits || []).filter((w) => {
    const p = d.products.find((x) => x.id === w.id);
    if (!p) return false;
    const [hex, size] = w.key.split('|');
    return !(p.track_stock ? variantQty(p, hex || null, size || null) > 0 : p.in_stock);
  });
}

function boughtTogether(d) {
  const since = Date.now() - 180 * 86400000;
  const pairs = {};
  for (const o of d.orders) {
    if (o.status === 'canceled' || Date.parse(o.created_at) < since) continue;
    const ids = [...new Set(o.items.map((i) => i.id))];
    for (const a of ids) for (const b of ids) if (a !== b) ((pairs[a] ||= {})[b] = (pairs[a][b] || 0) + 1);
  }
  const out = {};
  for (const [a, m] of Object.entries(pairs)) {
    out[a] = Object.entries(m).sort((x, y) => y[1] - x[1] || Number(x[0]) - Number(y[0])).slice(0, 6).map(([b]) => Number(b));
  }
  return out;
}

// Sample product views: the live shop counts real buyers, the demo has only you.
const DEMO_VIEWS = [[64, 9, 3], [48, 14, 0], [37, 2, 0], [26, 5, 2], [19, 1, 0], [12, 3, 1], [7, 1, 0]];
function viewStats(d, period) {
  const k = { today: 0.15, '7d': 0.6 }[period] || 1;
  const n = (x) => Math.round(x * k);
  const items = d.products.slice(0, DEMO_VIEWS.length)
    .map((p, i) => ({ id: p.id, viewers: n(DEMO_VIEWS[i][0]), carted: n(DEMO_VIEWS[i][1]), buyers: n(DEMO_VIEWS[i][2]) }))
    .filter((x) => x.viewers);
  const back = { today: 0, '7d': 6 }[period] ?? 29;
  return {
    since: new Date(Date.now() + 5 * 3600000 - back * 86400000).toISOString().slice(0, 10),
    viewers: n(118), carted: n(29), buyers: n(6), items,
  };
}

function periodSince(period) {
  const day = 86400000;
  const midnight = Date.parse(`${new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)}T00:00:00+05:00`);
  return period === 'today' ? midnight : period === '7d' ? midnight - 6 * day : period === '30d' ? midnight - 29 * day : 0;
}
function report(d, period) {
  const since = periodSince(period);
  const os = d.orders.filter((o) => Date.parse(o.created_at) >= since);
  const live = os.filter((o) => o.status !== 'canceled');
  const sum = (xs) => xs.reduce((a, o) => a + o.total, 0);
  const sales = (d.sales || []).filter((v) => !v.canceled_at && Date.parse(v.created_at) >= since);
  const store_revenue = sales.reduce((a, v) => a + v.price * v.qty, 0);
  const top = {};
  for (const o of live) for (const i of o.items) {
    const x = (top[i.id] ||= { id: i.id, name_uz: i.name_uz, name_ru: i.name_ru, qty: 0, amount: 0 });
    x.qty += i.qty;
    x.amount += i.qty * i.price;
  }
  for (const v of sales) {
    const x = (top[v.product_id] ||= { id: v.product_id, name_uz: v.name_uz, name_ru: v.name_ru, qty: 0, amount: 0 });
    x.qty += v.qty;
    x.amount += v.qty * v.price;
  }
  const by = {};
  os.forEach((o) => { by[o.status] = (by[o.status] || 0) + 1; });
  const rated = os.filter((o) => o.rating).sort((a, b) => String(b.rated_at).localeCompare(String(a.rated_at)));
  return {
    discounts: live.reduce((a, o) => a + (o.discount || 0) + (o.look_discount || 0), 0),
    rating_n: rated.length,
    rating_avg: rated.length ? Math.round((rated.reduce((a, o) => a + o.rating, 0) / rated.length) * 10) / 10 : null,
    reviews: rated.slice(0, 10).map((o) => ({ id: o.id, customer_name: o.customer_name, rating: o.rating, rating_comment: o.rating_comment, rated_at: o.rated_at })),
    orders: os.length, canceled: os.length - live.length, revenue: sum(live) + store_revenue,
    paid: live.filter((o) => o.paid).reduce((a, o) => a + (o.paid_total ?? o.total), 0) + store_revenue, store_n: sales.length, store_revenue,
    store_items: sales.reduce((a, v) => a + v.qty, 0),
    store: sales.slice(0, 20).map(({ id, created_at, product_id, name_uz, name_ru, color, size, qty, price, took_stock }) =>
      ({ id, created_at, product_id, name_uz, name_ru, color, size, qty, price, amount: price * qty, took_stock })),
    delivered: sum(live.filter((o) => o.status === 'done')), items: Object.values(top).reduce((a, x) => a + x.qty, 0),
    by_status: by, top: Object.values(top).sort((a, b) => b.qty - a.qty || b.amount - a.amount).slice(0, 5),
  };
}

export async function demoCall(action, b) {
  const d = load();
  endSales(d);
  chasePayments(d);
  await wait(300);
  const me = { id: 1, first_name: 'Demo' };
  switch (action) {
    case 'me':
      return { admin: true, role: 'owner', news: d.news !== false };
    case 'order': {
      const code = cleanCode(b.customer?.promo);
      const promo = code ? (d.promos || []).find((x) => x.code === code) || null : null;
      const r = placeOrder(d, buildOrder(d.products, d.settings, b, deliveryClock(), promo), me);
      persist();
      return { id: r.order.id, total: r.order.total, pay_due: r.order.pay_due, gift: r.order.gift };
    }
    case 'cart':
      return { ok: true };
    case 'cancel': {
      const o = orderBy(d, b.id);
      if (o.tg_user_id !== me.id) fail('not_found');
      if (o.status !== 'new' && o.status !== 'canceled') fail('confirmed');
      if (o.status === 'new' && o.paid) fail('paid_order');
      if (o.status === 'new') { setStatus(d, { id: o.id, status: 'canceled' }); o.canceled_by = 'buyer'; }
      persist();
      return { id: o.id, status: o.status };
    }
    case 'receipt': {
      const o = orderBy(d, b.id);
      if (o.tg_user_id !== me.id) fail('not_found');
      if (o.status === 'canceled') fail('closed');
      if (o.paid) fail('receipt_paid');
      if ((o.receipt_n || 0) >= LIMITS.receipts) fail('receipt_limit');
      Object.assign(o, { receipt: `data:image/jpeg;base64,${b.data}`, receipt_at: new Date().toISOString(), receipt_n: (o.receipt_n || 0) + 1 });
      payClock(d, o, true);
      persist();
      return { id: o.id, receipt_at: o.receipt_at };
    }
    case 'news':
      d.news = b.on === true;
      persist();
      return { news: d.news };
    case 'bought_together':
      return boughtTogether(d);
    case 'wait_stock': {
      const p = d.products.find((x) => x.id === Number(b.id));
      if (!p || !p.visible) fail('unavailable');
      const keys = p.track_stock ? variantKeys(p) : ['|'];
      if (!keys.includes(b.key)) fail('stale');
      const [hex, size] = String(b.key).split('|');
      if (p.track_stock ? variantQty(p, hex || null, size || null) > 0 : p.in_stock) fail('in_stock');
      if (d.waits.length >= LIMITS.waits) fail('limit');
      if (!d.waits.some((w) => w.id === p.id && w.key === b.key)) d.waits.push({ id: p.id, key: b.key });
      persist();
      return { ok: true };
    }
    case 'promo': {
      const code = cleanCode(b.code);
      const pr = PROMO_RE.test(code) && (d.promos || []).find((x) => x.code === code);
      const why = promoProblem(pr || null, Math.max(0, Number(b.subtotal) || 0));
      if (!pr || why === 'promo') fail('promo');
      if (pr.once_per_user && d.orders.some((x) => x.tg_user_id === me.id && x.promo_code === code && x.status !== 'canceled')) fail('promo_used');
      return { promo: { code: pr.code, kind: pr.kind, value: pr.value, min_total: pr.min_total, active: true }, problem: why || null };
    }
    case 'rate': {
      const o = orderBy(d, b.id);
      const n = Math.floor(Number(b.rating));
      if (!(n >= 1 && n <= 5)) fail('bad_rating');
      if (o.tg_user_id !== me.id || o.status !== 'done' || o.rating) fail('rated');
      Object.assign(o, { rating: n, rating_comment: String(b.comment || '').trim().slice(0, 1000), rated_at: new Date().toISOString() });
      persist();
      return { rating: o.rating, rating_comment: o.rating_comment };
    }
    case 'admin.marketing':
      return clone({
        promos: d.promos, broadcasts: d.broadcasts.slice(0, 10), subscribers: d.news ? 1 : 0, waits: d.waits.length,
        carts: 0, promo_stats: promoReport(d), groups: newsGroups(d),
        posts: { n: waitingPosts(d).length, next: waitingPosts(d)[0]?.due_at || null },
      });
    case 'admin.save_promo': {
      const pr = cleanPromo(b.promo || {});
      if (!PROMO_RE.test(pr.code)) fail('promo_code');
      if (!pr.value) fail('promo_value');
      const row = d.promos.find((x) => x.code === pr.code);
      if (row && b.fresh) fail('promo_exists');
      if (row) Object.assign(row, pr);
      else d.promos.unshift({ ...pr, used: 0, created_at: new Date().toISOString() });
      persist();
      return { promo: clone(d.promos.find((x) => x.code === pr.code)) };
    }
    case 'admin.promo_batch': {
      const pr = cleanPromo({ ...(b.promo || {}), max_uses: 1, once_per_user: true, active: true });
      if (!pr.value) fail('promo_value');
      const n = Math.floor(Number(b.count));
      if (!(n >= 1 && n <= LIMITS.promoBatch)) fail('batch_count');
      if (d.promos.length + n > LIMITS.promos) fail('promo_limit');
      const batch = crypto.randomUUID();
      const batch_name = String(b.name || '').trim().slice(0, 40);
      const made = newCodes(d.settings.shop_name, n).map((code) => ({ ...pr, code, batch, batch_name, used: 0, created_at: new Date().toISOString() }));
      d.promos.unshift(...made);
      persist();
      return { promos: clone(made) };
    }
    case 'admin.delete_batch':
      if (!b.batch) fail('not_found');
      d.promos = d.promos.filter((x) => x.batch !== b.batch);
      persist();
      return { ok: true };
    case 'admin.delete_promo':
      d.promos = d.promos.filter((x) => x.code !== cleanCode(b.code));
      persist();
      return { ok: true };
    case 'admin.broadcast': {
      const text = String(b.text || '').trim().slice(0, LIMITS.news);
      if (text.length < 2) fail('news_text');
      if (b.test) return { test: true };
      const audience = cleanAudience(b.audience);
      if (!audience) fail('bad_audience');
      const recent = d.broadcasts.filter((x) => Date.parse(x.created_at) > Date.now() - 86400000);
      if (recent.length >= 4 || (audience.kind === 'all' && recent.filter((x) => (x.audience?.kind || 'all') === 'all').length >= 2)) fail('news_limit');
      const g = newsGroups(d);
      const total = audience.kind === 'idle' ? g.idle[audience.days] : audience.kind === 'size' ? g.sizes.find((z) => z.size === audience.size)?.n || 0 : g[audience.kind];
      if (!total) fail('news_empty');
      const bc = {
        id: ++d.seq.broadcast, text, product_id: b.product_id || null, created_at: new Date().toISOString(), audience,
        status: 'done', total, sent: total, failed: 0, finished_at: new Date().toISOString(),
      };
      d.broadcasts.unshift(bc);
      persist();
      return { broadcast: clone(bc) };
    }
    case 'admin.broadcast_stop':
      fail('stale');
      break;
    case 'admin.export':
      throw new Error('demo_export');
    case 'admin.digest':
      throw new Error('demo_digest');
    case 'my_orders':
      return { orders: clone(d.orders.filter((o) => o.tg_user_id === me.id).map((o) => ({ ...o, receipt: undefined }))) };
    case 'admin.data':
      return clone({
        categories: [...d.categories].sort((a, b) => a.sort - b.sort), products: d.products, settings: d.settings,
        staff: d.staff || [], role: 'owner', owners: [me.id],
      });
    case 'admin.orders': {
      const f = b.filter || 'all';
      const q = String(b.q || '').trim().toLowerCase().replace(/^@/, '');
      const digits = q.replace(/\D/g, '');
      let os = d.orders.filter((o) => (f === 'new' ? o.status === 'new'
        : f === 'active' ? ['accepted', 'shipping'].includes(o.status)
        : f === 'done' || f === 'canceled' ? o.status === f
        : f === 'unpaid' ? !o.paid && o.status !== 'canceled' : true));
      if (b.before) os = os.filter((o) => o.id < Number(b.before));
      if (q) {
        os = os.filter((o) => o.customer_name.toLowerCase().includes(q) || (o.tg_username || '').toLowerCase().includes(q)
          || (digits.length >= 3 && o.phone.includes(digits)) || String(o.id) === digits);
      }
      return { orders: clone(os.slice(0, 50)), more: os.length > 50, new_count: d.orders.filter((o) => o.status === 'new').length };
    }
    case 'admin.order':
      return {
        order: { ...clone(orderBy(d, b.id)), receipt_url: orderBy(d, b.id).receipt || null },
        promo: clone((d.promos || []).find((x) => x.code === orderBy(d, b.id).promo_code) || null),
      };
    case 'admin.set_status': {
      const r = setStatus(d, b);
      persist();
      return clone(r);
    }
    case 'admin.set_paid': {
      const o = orderBy(d, b.id);
      const paid = b.paid === true;
      if (o.paid === paid || (paid && o.status === 'canceled')) fail('stale');
      const waited = payWaits(o);
      Object.assign(o, { paid, paid_at: paid ? new Date().toISOString() : null, payment_notice: paid ? 'sent' : null, paid_total: null });
      payClock(d, o, waited);
      persist();
      return { order: clone(o) };
    }
    case 'admin.edit_order': {
      const r = changeOrder(d, b);
      persist();
      return clone(r);
    }
    case 'admin.settle': {
      const o = orderBy(d, b.id);
      if (!o.paid || o.paid_total == null || o.total !== Number(b.total)) fail('stale');
      o.paid_total = null;
      persist();
      return { order: clone(o) };
    }
    case 'admin.bulk_products': {
      const r = bulk(d, b);
      takeWaits(d);
      persist();
      return clone(r);
    }
    case 'admin.pay_hold': {
      const o = orderBy(d, b.id);
      const on = b.on === true;
      if (!!o.pay_hold === on || o.paid || !['new', 'accepted'].includes(o.status)) fail('stale');
      const waited = payWaits(o);
      o.pay_hold = on;
      payClock(d, o, waited);
      persist();
      return { order: clone(o) };
    }
    case 'admin.retry_notice': {
      const o = orderBy(d, b.id);
      o[b.kind === 'admin' ? 'admin_notice' : b.kind === 'payment' ? 'payment_notice' : b.kind === 'edit' ? 'edit_notice' : 'status_notice'] = 'sent';
      persist();
      return { notice: 'sent' };
    }
    case 'admin.restock': {
      const amount = Math.floor(Number(b.amount));
      if (!(amount >= 1 && amount <= 100000)) fail('bad_amount');
      const p = d.products.find((x) => x.id === Number(b.id));
      if (!p?.track_stock || !(b.key in p.stock)) fail('stale');
      p.stock[b.key] += amount;
      p.version = (p.version || 0) + 1;
      takeWaits(d);
      persist();
      return { qty: p.stock[b.key], before: p.stock[b.key] - amount, version: p.version };
    }
    case 'admin.store_sale':
    case 'admin.store_undo': {
      const r = action === 'admin.store_sale' ? storeSale(d, b) : undoSale(d, b.id);
      persist();
      return clone(r);
    }
    case 'admin.save_product': {
      const p = cleanProduct(b.product || {});
      if (p.sale_until && p.sale_until < deliveryClock().today) fail('sale_date');
      const base = b.base || {};
      let row = d.products.find((x) => x.id === Number(b.product?.id));
      if (row) {
        const old = row.stock || {};
        for (const k of Object.keys(p.stock)) {
          if (k in base && k in old) p.stock[k] = Math.max(0, old[k] + p.stock[k] - base[k]);
        }
        Object.assign(row, p, { version: (row.version || 0) + 1 });
      } else {
        row = { id: ++d.seq.product, sort: 0, version: 1, ...p };
        d.products.unshift(row);
      }
      takeWaits(d);
      persist();
      return { product: clone(row) };
    }
    case 'admin.staff_add': {
      const id = Number(b.tg_user_id);
      if (!Number.isSafeInteger(id) || id <= 0) fail('bad_id');
      if (id === me.id) fail('is_owner');
      d.staff = [...(d.staff || []).filter((m) => m.tg_user_id !== id), { tg_user_id: id, name: String(b.name || '').slice(0, 60), created_at: new Date().toISOString() }];
      persist();
      return { member: clone(d.staff[d.staff.length - 1]) };
    }
    case 'admin.staff_remove':
      d.staff = (d.staff || []).filter((m) => m.tg_user_id !== Number(b.tg_user_id));
      persist();
      return { ok: true };
    case 'admin.report':
      return { report: report(d, b.period), views: viewStats(d, b.period), promos: promoReport(d, periodSince(b.period)) };
    case 'admin.delete_product':
      d.products = d.products.filter((x) => x.id !== Number(b.id));
      persist();
      return { ok: true };
    case 'admin.save_category': {
      const c = cleanCategory(b.category || {});
      let row = d.categories.find((x) => x.id === Number(b.category?.id));
      if (row) Object.assign(row, c);
      else { row = { id: ++d.seq.category, sort: d.categories.length, ...c }; d.categories.push(row); }
      persist();
      return { category: clone(row) };
    }
    case 'admin.delete_category':
      d.categories = d.categories.filter((x) => x.id !== Number(b.id));
      d.products.forEach((p) => { if (p.category_id === Number(b.id)) p.category_id = null; });
      persist();
      return { ok: true };
    case 'admin.sort_categories':
      (b.ids || []).forEach((id, i) => { const c = d.categories.find((x) => x.id === Number(id)); if (c) c.sort = i; });
      persist();
      return { ok: true };
    case 'admin.save_settings':
      d.settings = cleanSettings(b.settings || {});
      if (!d.settings.pay_hours) d.orders.forEach((o) => Object.assign(o, { pay_due: null, pay_remind_at: null, pay_reminded_at: null }));
      persist();
      return { settings: clone(d.settings) };
    case 'admin.upload':
      return { url: `data:${b.type || 'image/jpeg'};base64,${b.data}` };
    // The demo has no channel, but the plan can be made and looked at.
    case 'admin.posts':
      return listPosts(d);
    case 'admin.plan_posts': {
      const ids = [...new Set((b.ids || []).map(Number))].filter((id) => d.products.some((p) => p.id === id && p.visible));
      const was = waitingPosts(d);
      if (!ids.length) fail('not_found');
      if (was.length + ids.length > LIMITS.posts) fail('post_limit');
      const start = cleanDay(b.start);
      const due = start && start >= deliveryClock().today ? planPosts(ids.length, start, b.times, was.map((x) => x.due_at)) : [];
      if (due.length < ids.length) fail('post_plan');
      ids.forEach((product_id, i) => d.posts.push({ id: ++d.seq.post, product_id, due_at: due[i], status: 'waiting', error: '', posted_at: null }));
      persist();
      return { ...listPosts(d), added: ids.length };
    }
    case 'admin.drop_posts':
      d.posts = d.posts.filter((x) => (b.all === true ? x.status !== 'waiting' : x.id !== Number(b.id)));
      persist();
      return listPosts(d);
    case 'admin.post_again':
    case 'admin.post_product':
    case 'admin.post_shop':
      throw new Error('demo_post');
    default:
      throw new Error('unknown_action');
  }
}
