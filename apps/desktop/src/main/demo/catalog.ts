import { makeEan13, type UnitCode } from '@grocerypos/shared';

/**
 * A realistic Algerian grocery catalogue, generated deterministically.
 *
 * Used by: the seed script (~500 products), the performance test (20 000), and
 * later by Demo mode (P1-M8). It is FAKE data — brand names are common ones so
 * the screens look like a real shop, but barcodes, prices and stock are invented.
 *
 * Deterministic on purpose: the same `seed` always yields the same products, so
 * tests and screenshots are repeatable.
 */

export interface CatalogRow {
  barcode: string;
  nameAr: string;
  nameFr: string;
  categoryAr: string;
  categoryFr: string;
  unit: UnitCode;
  priceDzd: number;
  costDzd: number;
  stock: number;
  minStock: number;
  /** Days from "today" until the batch expires; `null` for non-perishables. */
  expiresInDays: number | null;
  taxPercent: number;
  quickPick: boolean;
}

/** mulberry32: tiny, fast, good enough for fake data. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Category {
  ar: string;
  fr: string;
  perishableDays: [number, number] | null;
  tax: number;
}

const CATEGORIES: Record<string, Category> = {
  dairy: { ar: 'ألبان ومشتقاتها', fr: 'Produits laitiers', perishableDays: [4, 60], tax: 9 },
  staples: { ar: 'مواد أساسية', fr: 'Épicerie de base', perishableDays: null, tax: 9 },
  oil: { ar: 'زيوت ودهون', fr: 'Huiles et graisses', perishableDays: null, tax: 9 },
  drinks: { ar: 'مشروبات', fr: 'Boissons', perishableDays: [90, 300], tax: 19 },
  juice: { ar: 'عصائر', fr: 'Jus', perishableDays: [30, 200], tax: 19 },
  coffee: { ar: 'قهوة وشاي', fr: 'Café et thé', perishableDays: null, tax: 9 },
  canned: { ar: 'معلبات', fr: 'Conserves', perishableDays: null, tax: 9 },
  biscuits: { ar: 'حلويات وبسكويت', fr: 'Biscuits et confiserie', perishableDays: [60, 240], tax: 19 },
  cleaning: { ar: 'منظفات', fr: 'Entretien', perishableDays: null, tax: 19 },
  hygiene: { ar: 'عناية شخصية', fr: 'Hygiène', perishableDays: null, tax: 19 },
  produce: { ar: 'خضر وفواكه', fr: 'Fruits et légumes', perishableDays: null, tax: 0 },
  bakery: { ar: 'مخبوزات', fr: 'Boulangerie', perishableDays: [1, 3], tax: 0 },
  spices: { ar: 'توابل', fr: 'Épices', perishableDays: null, tax: 9 },
};

type Base = [category: keyof typeof CATEGORIES, ar: string, fr: string, unit: UnitCode, price: number, margin: number, sizes?: [string, string, number][], brands?: [string, string][]];

const SIZE_1L: [string, string, number][] = [['1 لتر', '1L', 1], ['1.5 لتر', '1.5L', 1.4], ['2 لتر', '2L', 1.8]];

const BRANDS_DAIRY: [string, string][] = [['صومام', 'Soummam'], ['كانديا', 'Candia'], ['دانون جرجرة', 'Danone Djurdjura'], ['تشين لي', 'Tchin-Lait']];
const BRANDS_DRINK: [string, string][] = [['حمود بوعلام', 'Hamoud Boualem'], ['إفري', 'Ifri'], ['كوكا كولا', 'Coca-Cola'], ['سيدي علي', 'Sidi Ali']];
const BRANDS_JUICE: [string, string][] = [['رامي', 'Ramy'], ['روييبة', 'Rouiba'], ['نقاوس', "N'gaous"]];

const BASES: Base[] = [
  // dairy
  ['dairy', 'حليب كامل الدسم', 'Lait entier', 'piece', 140, 0.82, SIZE_1L.slice(0, 1), BRANDS_DAIRY],
  ['dairy', 'حليب مجفف', 'Lait en poudre', 'piece', 480, 0.84, [['400 غ', '400g', 1], ['900 غ', '900g', 2.1]], BRANDS_DAIRY],
  ['dairy', 'لبن', "Lben", 'piece', 120, 0.8, [['1 لتر', '1L', 1]], BRANDS_DAIRY],
  ['dairy', 'ياغورت طبيعي', 'Yaourt nature', 'piece', 35, 0.78, undefined, BRANDS_DAIRY],
  ['dairy', 'ياغورت بالفواكه', 'Yaourt aux fruits', 'piece', 45, 0.78, undefined, BRANDS_DAIRY],
  ['dairy', 'جبن مثلثات', 'Fromage portions', 'piece', 260, 0.8, [['8 قطع', '8p', 1], ['16 قطعة', '16p', 1.9]], [['لا فاش كيري', 'La Vache qui rit'], ['بيل', 'Bel']]],
  ['dairy', 'جبن شرائح', 'Fromage tranches', 'piece', 310, 0.8, undefined, BRANDS_DAIRY],
  ['dairy', 'زبدة', 'Beurre', 'piece', 290, 0.82, [['250 غ', '250g', 1], ['500 غ', '500g', 1.9]], BRANDS_DAIRY],
  ['dairy', 'كريمة طازجة', 'Crème fraîche', 'piece', 180, 0.8, undefined, BRANDS_DAIRY],
  // staples
  ['staples', 'سكر أبيض', 'Sucre blanc', 'kg', 100, 0.88],
  ['staples', 'سكر مكعبات', 'Sucre en morceaux', 'piece', 190, 0.85],
  ['staples', 'دقيق', 'Farine', 'kg', 55, 0.88],
  ['staples', 'سميد متوسط', 'Semoule moyenne', 'kg', 60, 0.88],
  ['staples', 'سميد رقيق', 'Semoule fine', 'kg', 62, 0.88],
  ['staples', 'أرز', 'Riz', 'kg', 150, 0.85],
  ['staples', 'عدس', 'Lentilles', 'kg', 220, 0.84],
  ['staples', 'حمص', 'Pois chiches', 'kg', 240, 0.84],
  ['staples', 'فاصوليا بيضاء', 'Haricots blancs', 'kg', 260, 0.84],
  ['staples', 'ملح', 'Sel', 'piece', 40, 0.8],
  ['staples', 'خميرة', 'Levure', 'piece', 25, 0.75],
  ['staples', 'معكرونة', 'Pâtes', 'piece', 70, 0.84, [['500 غ', '500g', 1]], [['صومام', 'Soummam'], ['بيمو', 'Bimo'], ['لا بيل', 'La Belle'], ['أمور بن عمر', 'Amor Benamor']]],
  ['staples', 'كسكس', 'Couscous', 'piece', 95, 0.84, [['1 كغ', '1kg', 1]], [['صومام', 'Soummam'], ['دوبليكس', 'Dobleks'], ['أمور بن عمر', 'Amor Benamor']]],
  ['staples', 'شعيرية', 'Vermicelle', 'piece', 65, 0.84],
  // oil
  ['oil', 'زيت المائدة', 'Huile de table', 'piece', 330, 0.9, [['1 لتر', '1L', 1], ['2 لتر', '2L', 1.9], ['5 لتر', '5L', 4.6]], [['إيليو', 'Elio'], ['فلوريال', 'Fleurial'], ['صافية', 'Safia']]],
  ['oil', 'زيت الزيتون', "Huile d'olive", 'piece', 900, 0.85, [['0.5 لتر', '0.5L', 1], ['1 لتر', '1L', 1.9]], [['لالة خديجة', 'Lalla Khedidja'], ['صافية', 'Safia']]],
  ['oil', 'سمن', 'Smen', 'piece', 380, 0.84],
  ['oil', 'مارغرين', 'Margarine', 'piece', 150, 0.82, [['250 غ', '250g', 1], ['500 غ', '500g', 1.9]], [['صافية', 'Safia'], ['سيم', 'Sim']]],
  // drinks
  ['drinks', 'مشروب غازي ليمون', 'Limonade', 'piece', 90, 0.78, SIZE_1L, BRANDS_DRINK],
  ['drinks', 'مشروب غازي برتقال', 'Soda orange', 'piece', 90, 0.78, SIZE_1L, BRANDS_DRINK],
  ['drinks', 'ماء معدني', 'Eau minérale', 'piece', 30, 0.72, [['0.5 لتر', '0.5L', 0.7], ['1.5 لتر', '1.5L', 1], ['5 لتر', '5L', 2.6]], [['إفري', 'Ifri'], ['سعيدة', 'Saida'], ['لالة خديجة', 'Lalla Khedidja'], ['منصورة', 'Mansourah']]],
  ['drinks', 'مشروب طاقة', "Boisson énergisante", 'piece', 160, 0.8],
  // juice
  ['juice', 'عصير برتقال', "Jus d'orange", 'piece', 110, 0.78, SIZE_1L.slice(0, 2), BRANDS_JUICE],
  ['juice', 'عصير أناناس', "Jus d'ananas", 'piece', 110, 0.78, SIZE_1L.slice(0, 2), BRANDS_JUICE],
  ['juice', 'عصير تفاح', 'Jus de pomme', 'piece', 110, 0.78, SIZE_1L.slice(0, 2), BRANDS_JUICE],
  ['juice', 'عصير فراولة', 'Jus de fraise', 'piece', 110, 0.78, SIZE_1L.slice(0, 2), BRANDS_JUICE],
  // coffee & tea
  ['coffee', 'قهوة مطحونة', 'Café moulu', 'piece', 380, 0.84, [['250 غ', '250g', 1], ['500 غ', '500g', 1.9]], [['دليس', 'Delice'], ['بن علي', 'Bin Ali'], ['نسكافيه', 'Nescafé']]],
  ['coffee', 'شاي أخضر', 'Thé vert', 'piece', 210, 0.84, [['125 غ', '125g', 1], ['250 غ', '250g', 1.9]], [['الجمل', 'El Djamel'], ['ليبتون', 'Lipton']]],
  ['coffee', 'شاي أسود أكياس', 'Thé noir sachets', 'piece', 230, 0.84, undefined, [['ليبتون', 'Lipton'], ['ليبتون يلو', 'Lipton Yellow']]],
  ['coffee', 'كاكاو', 'Cacao', 'piece', 190, 0.82],
  // canned
  ['canned', 'طماطم معلبة', 'Tomate concentrée', 'piece', 80, 0.82, [['200 غ', '200g', 1], ['400 غ', '400g', 1.8], ['800 غ', '800g', 3.3]], [['صومام', 'Soummam'], ['لا فيرمي', 'La Fermière'], ['كوكب', 'Koukab']]],
  ['canned', 'تونة', 'Thon', 'piece', 250, 0.82, [['160 غ', '160g', 1], ['80 غ', '80g', 0.6]], [['ريو ماري', 'Rio Mare'], ['سمك الجزائر', 'Poisson DZ']]],
  ['canned', 'سردين', 'Sardines', 'piece', 150, 0.82],
  ['canned', 'ذرة معلبة', 'Maïs en boîte', 'piece', 130, 0.82],
  ['canned', 'زيتون معلب', 'Olives en boîte', 'piece', 210, 0.82],
  ['canned', 'هريسة', 'Harissa', 'piece', 90, 0.8, [['200 غ', '200g', 1], ['400 غ', '400g', 1.8]], [['صومام', 'Soummam'], ['لا فيرمي', 'La Fermière']]],
  // biscuits
  ['biscuits', 'بسكويت', 'Biscuit', 'piece', 60, 0.78, undefined, [['لو', 'Lu'], ['بيفا', 'Bifa'], ['ساندي', 'Sandy'], ['بيسكو', 'Bisco']]],
  ['biscuits', 'شوكولاطة', 'Chocolat', 'piece', 120, 0.8, undefined, [['ناتيسيا', 'Natisia'], ['كاندي', 'Candy'], ['كيندر', 'Kinder']]],
  ['biscuits', 'رقائق البطاطا', 'Chips', 'piece', 50, 0.76, undefined, [['شيبس', 'Chips'], ['تيفا', 'Tifa']]],
  ['biscuits', 'علكة', 'Chewing-gum', 'piece', 20, 0.7],
  ['biscuits', 'حلوى', 'Bonbons', 'piece', 15, 0.7],
  ['biscuits', 'كاكاو بالحليب', 'Pâte à tartiner', 'piece', 350, 0.82],
  // cleaning
  ['cleaning', 'مسحوق غسيل', 'Lessive en poudre', 'piece', 380, 0.82, [['1 كغ', '1kg', 1], ['3 كغ', '3kg', 2.8]], [['إيزيس', 'Isis'], ['أومو', 'Omo'], ['أريال', 'Ariel']]],
  ['cleaning', 'سائل غسيل الأواني', 'Liquide vaisselle', 'piece', 160, 0.8, [['500 مل', '500ml', 1], ['1 لتر', '1L', 1.8]], [['إيزيس', 'Isis'], ['فيري', 'Fairy']]],
  ['cleaning', 'ماء جافيل', 'Eau de Javel', 'piece', 70, 0.76, SIZE_1L.slice(0, 2), [['لاكروا', 'La Croix'], ['خضراء', 'Khadra']]],
  ['cleaning', 'منظف أرضيات', 'Nettoyant sols', 'piece', 190, 0.8],
  ['cleaning', 'إسفنج', 'Éponge', 'piece', 40, 0.7],
  // hygiene
  ['hygiene', 'صابون', 'Savon', 'piece', 60, 0.76, undefined, [['باملوليف', 'Palmolive'], ['دوف', 'Dove'], ['لوكس', 'Lux']]],
  ['hygiene', 'شامبو', 'Shampooing', 'piece', 320, 0.8, [['250 مل', '250ml', 1], ['400 مل', '400ml', 1.5]], [['هيد آند شولدرز', 'Head & Shoulders'], ['إيزيس', 'Isis']]],
  ['hygiene', 'معجون أسنان', 'Dentifrice', 'piece', 160, 0.8, undefined, [['سيجنال', 'Signal'], ['كولغيت', 'Colgate']]],
  ['hygiene', 'ورق صحي', 'Papier toilette', 'piece', 220, 0.82, [['4 لفات', '4r', 1], ['12 لفة', '12r', 2.8]], [['نيل', 'Nil'], ['سوفت', 'Soft']]],
  ['hygiene', 'مناديل ورقية', 'Mouchoirs', 'piece', 60, 0.76],
  ['hygiene', 'حفاضات', 'Couches', 'piece', 900, 0.84, [['مقاس 3', 'T3', 1], ['مقاس 4', 'T4', 1.05]], [['بامبرز', 'Pampers'], ['مولفيكس', 'Molfix']]],
  // produce (weighed)
  ['produce', 'طماطم', 'Tomates', 'kg', 90, 0.7],
  ['produce', 'بطاطا', 'Pommes de terre', 'kg', 70, 0.72],
  ['produce', 'بصل', 'Oignons', 'kg', 60, 0.72],
  ['produce', 'جزر', 'Carottes', 'kg', 80, 0.72],
  ['produce', 'فلفل حلو', 'Poivrons', 'kg', 140, 0.7],
  ['produce', 'خيار', 'Concombres', 'kg', 100, 0.7],
  ['produce', 'ليمون', 'Citrons', 'kg', 220, 0.72],
  ['produce', 'تفاح', 'Pommes', 'kg', 280, 0.74],
  ['produce', 'موز', 'Bananes', 'kg', 320, 0.74],
  ['produce', 'برتقال', 'Oranges', 'kg', 180, 0.72],
  ['produce', 'ثوم', 'Ail', 'kg', 600, 0.78],
  // bakery
  ['bakery', 'خبز', 'Pain', 'piece', 10, 0.7],
  ['bakery', 'خبز مطلوع', 'Pain maison', 'piece', 15, 0.7],
  ['bakery', 'كرواسون', 'Croissant', 'piece', 30, 0.65],
  ['bakery', 'مسمن', 'Msemen', 'piece', 20, 0.65],
  // spices
  ['spices', 'فلفل أسود', 'Poivre noir', 'piece', 80, 0.78],
  ['spices', 'كمون', 'Cumin', 'piece', 70, 0.78],
  ['spices', 'كركم', 'Curcuma', 'piece', 60, 0.78],
  ['spices', 'قرفة', 'Cannelle', 'piece', 90, 0.78],
  ['spices', 'رأس الحانوت', 'Ras el hanout', 'piece', 110, 0.78],
  ['spices', 'كزبرة', 'Coriandre', 'piece', 65, 0.78],
];

// Words for the synthetic tail (scale tests): realistic enough to exercise Arabic search.
const NOUNS: [string, string][] = [
  ['بسكويت', 'Biscuit'], ['عصير', 'Jus'], ['شوكولاطة', 'Chocolat'], ['مربى', 'Confiture'], ['صلصة', 'Sauce'], ['حلوى', 'Dessert'], ['شاي', 'Thé'], ['قهوة', 'Café'],
  ['منظف', 'Nettoyant'], ['صابون', 'Savon'], ['كريمة', 'Crème'], ['جبن', 'Fromage'], ['معكرونة', 'Pâtes'], ['حبوب', 'Céréales'], ['زيت', 'Huile'], ['خل', 'Vinaigre'],
  ['عسل', 'Miel'], ['تمر', 'Dattes'], ['لوز', 'Amandes'], ['فول سوداني', 'Cacahuètes'], ['شمع', 'Bougie'], ['منديل', 'Serviette'], ['كيس', 'Sachet'], ['علبة', 'Boîte'],
];
const ADJECTIVES: [string, string][] = [
  ['ممتاز', 'Premium'], ['عائلي', 'Familial'], ['اقتصادي', 'Éco'], ['طبيعي', 'Nature'], ['بالفانيليا', 'Vanille'], ['بالشوكولاطة', 'Chocolat'], ['بالليمون', 'Citron'], ['بالفراولة', 'Fraise'],
  ['خفيف', 'Light'], ['بدون سكر', 'Sans sucre'], ['بالحليب', 'Au lait'], ['مالح', 'Salé'], ['حار', 'Piquant'], ['عضوي', 'Bio'], ['كلاسيكي', 'Classique'], ['ذهبي', 'Doré'],
];
const LINES: [string, string][] = [
  ['الأمل', 'Amel'], ['النخبة', 'Elite'], ['الواحة', 'Oasis'], ['الريف', 'Terroir'], ['الهضاب', 'Hauts Plateaux'], ['تاسيلي', 'Tassili'], ['الأوراس', 'Aurès'], ['جرجرة', 'Djurdjura'],
  ['الساحل', 'Sahel'], ['القصبة', 'Casbah'], ['الهقار', 'Hoggar'], ['الزيبان', 'Ziban'], ['ميزاب', 'Mzab'], ['تيبازة', 'Tipaza'], ['وهران', 'Oran'], ['قسنطينة', 'Constantine'],
  ['عنابة', 'Annaba'], ['بجاية', 'Béjaïa'], ['تلمسان', 'Tlemcen'], ['سطيف', 'Sétif'], ['البليدة', 'Blida'], ['غرداية', 'Ghardaïa'], ['الجزائر', 'Alger'], ['الشلف', 'Chlef'],
  ['المدية', 'Médéa'], ['باتنة', 'Batna'], ['بسكرة', 'Biskra'], ['سكيكدة', 'Skikda'], ['جيجل', 'Jijel'], ['مستغانم', 'Mostaganem'], ['تيارت', 'Tiaret'], ['الأغواط', 'Laghouat'],
  ['النور', 'Ennour'], ['السلام', 'Essalam'], ['الفجر', 'El Fadjr'], ['الربيع', 'Printemps'], ['الصحراء', 'Sahara'], ['الشروق', 'Chourouk'], ['الهلال', 'Hilal'], ['النجمة', 'Étoile'],
];
const SIZES: [string, string][] = [['100 غ', '100g'], ['200 غ', '200g'], ['250 غ', '250g'], ['400 غ', '400g'], ['500 غ', '500g'], ['750 غ', '750g'], ['1 كغ', '1kg'], ['330 مل', '330ml'], ['500 مل', '500ml'], ['1 لتر', '1L']];
const TAIL_CATEGORIES = ['staples', 'biscuits', 'canned', 'drinks', 'cleaning', 'hygiene', 'coffee'] as const;

function barcodeFor(index: number): string {
  // 613 = GS1 Algeria. 9 digits from the index, then the real check digit.
  const body = `613${String((index * 7919 + 100_000) % 1_000_000_000).padStart(9, '0')}`;
  return makeEan13(body);
}

const round5 = (dzd: number): number => (dzd < 20 ? Math.round(dzd) : Math.round(dzd / 5) * 5);

export interface CatalogOptions {
  /** How many products to produce (the base list gives ~450, the rest is synthetic). */
  count?: number;
  seed?: number;
}

export function generateCatalog(options: CatalogOptions = {}): CatalogRow[] {
  const count = options.count ?? 500;
  const rand = prng(options.seed ?? 20_260_314);
  const rows: CatalogRow[] = [];
  const used = new Set<string>();

  const push = (categoryKey: string, ar: string, fr: string, unit: UnitCode, priceDzd: number, margin: number): void => {
    if (rows.length >= count) return;
    const key = `${ar}|${fr}`;
    if (used.has(key)) return;
    used.add(key);
    const cat = CATEGORIES[categoryKey] as Category;
    const price = round5(priceDzd);
    const cost = Math.max(1, Math.round(price * (margin - 0.04 + rand() * 0.08)));
    const weighed = unit === 'kg';
    const stockRoll = rand();
    // ~6% out of stock, ~10% low, rest healthy.
    const base = weighed ? 5 + Math.floor(rand() * 60) : 6 + Math.floor(rand() * 90);
    const min = weighed ? 10 : Math.max(4, Math.round(base / 5));
    const stock = stockRoll < 0.06 ? 0 : stockRoll < 0.16 ? Math.max(1, Math.floor(min * rand())) : base;
    let expiresInDays: number | null = null;
    if (cat.perishableDays !== null && stock > 0) {
      const [lo, hi] = cat.perishableDays;
      // A few already expired / about to, so the alerts screen has something to show.
      const roll = rand();
      expiresInDays = roll < 0.03 ? -Math.ceil(rand() * 10) : roll < 0.1 ? Math.floor(rand() * 14) : lo + Math.floor(rand() * (hi - lo));
    }
    rows.push({
      barcode: barcodeFor(rows.length),
      nameAr: ar,
      nameFr: fr,
      categoryAr: cat.ar,
      categoryFr: cat.fr,
      unit,
      priceDzd: price,
      costDzd: cost,
      stock,
      minStock: min,
      expiresInDays,
      taxPercent: cat.tax,
      quickPick: rows.length < 12,
    });
  };

  for (const [categoryKey, ar, fr, unit, price, margin, sizes, brands] of BASES) {
    const sizeList = sizes ?? [['', '', 1]];
    const brandList = brands ?? [['', '']];
    for (const [brandAr, brandFr] of brandList) {
      for (const [sizeAr, sizeFr, factor] of sizeList) {
        push(
          categoryKey,
          [ar, brandAr, sizeAr].filter((p) => p !== '').join(' '),
          [fr, brandFr, sizeFr].filter((p) => p !== '').join(' '),
          unit,
          price * factor * (0.92 + rand() * 0.16),
          margin,
        );
      }
    }
  }

  // Synthetic tail: 24 nouns × 40 lines × 16 adjectives × 10 sizes = 153 600 distinct names.
  let n = 0;
  while (rows.length < count && n < 200_000) {
    const [nounAr, nounFr] = NOUNS[Math.floor(rand() * NOUNS.length)] as [string, string];
    const [lineAr, lineFr] = LINES[Math.floor(rand() * LINES.length)] as [string, string];
    const [adjAr, adjFr] = ADJECTIVES[Math.floor(rand() * ADJECTIVES.length)] as [string, string];
    const [sizeAr, sizeFr] = SIZES[Math.floor(rand() * SIZES.length)] as [string, string];
    const categoryKey = TAIL_CATEGORIES[Math.floor(rand() * TAIL_CATEGORIES.length)] as string;
    push(categoryKey, `${nounAr} ${lineAr} ${adjAr} ${sizeAr}`, `${nounFr} ${lineFr} ${adjFr} ${sizeFr}`, 'piece', 30 + rand() * 600, 0.8);
    n += 1;
  }
  return rows.slice(0, count);
}
