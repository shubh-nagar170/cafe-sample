import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CONFIG = {
  apiUrl: '',
  upiId: '',
  whatsapp: '',
  cafeName: 'Sage & Spoon',
  cafeSubtitle: 'Cafe',
  address: '14 Botanical Lane, Indiranagar, Bengaluru 560038',
  phone: '+91 80 4123 7890',
  email: 'hello@sageandspoon.cafe',
  openHour: 8,
  closeHour: 22,
  hoursLabel: 'Open daily, 8 am to 10 pm',
  maxTable: 50,
  fallbackMenu: [
    {
      c: 'bowls',
      n: 'Green garden bowl',
      d: 'Crisp baby greens layered with fanned ripe avocado, shelled edamame, shaved cucumber ribbons, charred zucchini rounds, toasted pumpkin seeds, fresh lemon and house herb vinaigrette.',
      short: 'Avocado, edamame & herb vinaigrette',
      p: 260,
      i: '🥗',
      img: 'assets/images/green-garden-bowl.jpg',
      alt: 'Green garden bowl with avocado, edamame, cucumber ribbons, charred zucchini and lemon wedge',
      badge: 'House Special',
      veg: true,
      tags: ['Fresh Avocado', 'Roasted Zucchini', 'Gluten-Free']
    },
    {
      c: 'bowls',
      n: 'Chickpea rice bowl',
      d: 'Fluffy herb-infused basmati rice topped with golden roasted spiced chickpeas, charred zucchini, crisp cucumber, pickled red onion ribbons, cilantro and creamy sesame tahini drizzle.',
      short: 'Spiced chickpeas, rice & tahini',
      p: 240,
      i: '🍛',
      img: 'assets/images/chickpea-rice-bowl.jpg',
      alt: 'Chickpea rice bowl with herbed basmati rice, roasted chickpeas, charred zucchini and tahini',
      badge: 'Bestseller',
      veg: true,
      tags: ['High Protein', 'Herbed Rice', 'House Tahini']
    },
    {
      c: 'bowls',
      n: 'Avocado toast',
      d: 'Two thick slices of toasted country sourdough generously topped with smashed ripe avocado, thin pink radish slices, delicate microgreens, toasted sesame seeds and flaky sea salt.',
      short: 'Smashed avocado on crisp sourdough',
      p: 220,
      i: '🥑',
      img: 'assets/images/avocado-toast.jpg',
      alt: 'Toasted country sourdough slices topped with smashed avocado, pink radish and microgreens',
      badge: '',
      veg: true,
      tags: ['Artisan Sourdough', 'Microgreens', 'Freshly Smashed']
    },
    {
      c: 'bowls',
      n: 'Grilled paneer sandwich',
      d: 'Golden-seared spiced paneer folded with fresh mint-coriander chutney, caramelized onions, crisp baby spinach and lightly melted cheese, pressed crisp on rustic sourdough.',
      short: 'Spiced paneer & mint chutney press',
      p: 190,
      i: '🥪',
      img: 'assets/images/grilled-paneer-sandwich.jpg',
      alt: 'Grilled paneer sourdough sandwich with mint chutney, spinach and caramelized onions',
      badge: '',
      veg: true,
      tags: ['Pressed Warm', 'Mint Chutney', 'Spiced Paneer']
    },
    {
      c: 'coffee',
      n: 'Cappuccino',
      d: 'Balanced double espresso pulled from freshly roasted small-batch beans, topped with glossy, silky-sweet steamed microfoam and rosetta latte art in stoneware.',
      short: 'Double espresso & silky microfoam',
      p: 150,
      i: '☕',
      img: 'assets/images/cappuccino.jpg',
      alt: 'Hot cappuccino with silky rosetta latte art in a speckled stoneware cup and saucer',
      badge: 'Signature',
      veg: true,
      tags: ['Small-Batch Roast', 'Hot 180ml', 'Freshly Pulled']
    },
    {
      c: 'coffee',
      n: 'Cold coffee',
      d: 'Smooth bold espresso swirled generously over chilled creamy milk and crystal-clear ice cubes in a tall fluted glass — refreshing, balanced and gently sweet.',
      short: 'Chilled espresso & creamy milk',
      p: 170,
      i: '🧋',
      img: 'assets/images/cold-coffee.jpg',
      alt: 'Iced cold coffee latte with creamy swirls in a tall fluted clear glass over ice',
      badge: 'Iced',
      veg: true,
      tags: ['Served Chilled', 'Tall Glass', 'Creamy Espresso']
    },
    {
      c: 'sweet',
      n: 'Baked cheesecake',
      d: 'Slow-baked in small batches until delicately caramelized at the edge and velvety smooth through the center. Served chilled with a sprig of fresh mint.',
      short: 'Caramelized Basque custard slice',
      p: 210,
      i: '🍰',
      img: 'assets/images/baked-cheesecake.jpg',
      alt: 'Slice of golden caramelized baked Basque cheesecake with creamy center on speckled plate',
      badge: 'Fresh Bake',
      veg: true,
      tags: ['Small Batch', 'Eggless Available', 'Silky Finish']
    },
    {
      c: 'sweet',
      n: 'Banana pancakes',
      d: 'Three fluffy golden pancakes stacked high with caramelized banana slices, crushed roasted walnuts, a pat of cultured butter and glossy amber maple drizzle.',
      short: 'Caramelized banana, walnuts & maple',
      p: 200,
      i: '🥞',
      img: 'assets/images/banana-pancakes.jpg',
      alt: 'Stack of three fluffy golden banana pancakes with caramelized bananas, walnuts and maple syrup',
      badge: 'Morning Fav',
      veg: true,
      tags: ['Stack of 3', 'Roasted Walnuts', 'Pure Maple']
    }
  ]
};

export function sanitizeApiUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    return '';
  }
  return '';
}

export function buildConfig(env = process.env) {
  return {
    ...DEFAULT_CONFIG,
    apiUrl: sanitizeApiUrl(env.API_URL ?? DEFAULT_CONFIG.apiUrl),
    upiId: String(env.UPI_ID ?? DEFAULT_CONFIG.upiId).trim(),
    whatsapp: String(env.WHATSAPP ?? DEFAULT_CONFIG.whatsapp).replace(/\D+/g, ''),
    cafeName: String(env.CAFE_NAME ?? DEFAULT_CONFIG.cafeName).trim() || DEFAULT_CONFIG.cafeName
  };
}

export function renderConfigModule(config) {
  return [
    '/* Auto-generated by scripts/build-config.mjs — do not put secrets here. */',
    `window.CAFE_CONFIG = ${JSON.stringify(config, null, 2)};`,
    ''
  ].join('\n');
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const projectRoot = path.resolve(path.dirname(currentFile), '..');
  const outPath = path.join(projectRoot, 'js', 'config.js');
  const config = buildConfig(process.env);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderConfigModule(config), 'utf8');
  process.stdout.write(`Generated ${path.relative(projectRoot, outPath)} (${config.apiUrl ? 'Live API' : 'Demo Mode'})\n`);
}
