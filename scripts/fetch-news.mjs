#!/usr/bin/env node
/**
 * Fetches UAE news from trusted UAE publishers' official RSS feeds, keeps the
 * stories that help make the case for Dubai / UAE property, and merges them into
 * a news.json file that the dashboard's News tab reads.
 *
 * Usage: node scripts/fetch-news.mjs <previous.json> <output.json>
 *
 * Runs in GitHub Actions (.github/workflows/update-news.yml). No dependencies.
 */
import { readFile, writeFile } from 'node:fs/promises';

const [, , PREV_PATH = 'news-prev.json', OUT_PATH = 'news.json'] = process.argv;

/** How long a story stays in the feed, and how many are kept in total. */
const MAX_AGE_DAYS = 45;
const MAX_ITEMS = 400;
const SUMMARY_MAX = 320;

// ---------------------------------------------------------------------------
// Sources: only UAE-based, established newsrooms. Every story's link must be
// on one of these hosts, or it is dropped.
// ---------------------------------------------------------------------------

const SOURCES = [
  {
    name: 'Gulf News',
    host: 'gulfnews.com',
    feeds: ['https://gulfnews.com/feed'],
  },
  {
    name: 'The National',
    host: 'thenationalnews.com',
    feeds: [
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/?outputType=xml',
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/category/business/property/?outputType=xml',
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/category/news/uae/?outputType=xml',
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/category/business/?outputType=xml',
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/category/business/economy/?outputType=xml',
      'https://www.thenationalnews.com/arc/outboundfeeds/rss/category/future/technology/?outputType=xml',
    ],
  },
  {
    name: 'Khaleej Times',
    host: 'khaleejtimes.com',
    feeds: [
      'https://www.khaleejtimes.com/arc/outboundfeeds/rss/?outputType=xml',
      'https://www.khaleejtimes.com/arc/outboundfeeds/rss/category/business/realty/?outputType=xml',
      'https://www.khaleejtimes.com/arc/outboundfeeds/rss/category/uae/?outputType=xml',
    ],
  },
];

// Sections that never belong in a client-facing feed (sport, celebrity,
// opinion, world news, paid/company press releases, shopping guides...).
const BLOCKED_PATHS = [
  /^\/sport/, /^\/entertainment/, /^\/world/, /^\/opinion/, /^\/best-buys/,
  /^\/the-kurator/, /^\/podcasts/, /^\/arts-culture/, /^\/advertorial/,
  /^\/gn-focus/, /^\/business\/company-releases/, /^\/business\/corporate-news/,
  /^\/news\/(us|uk|europe|asia|mena|world|africa|americas)/, /^\/videos?\//,
  /^\/lifestyle\/(celebrity|fashion|food|motoring|horoscope)/, /^\/living-in-uae\/ask-us/,
];

// The story must be about the UAE.
const UAE_RE = /\b(UAE|U\.A\.E|Dubai|Abu Dhabi|Sharjah|Ajman|Ras Al Khaimah|Fujairah|Umm Al Quwain|Emirat(?:es|i|is))\b/i;

// Stories a client should not be shown when we are making the case for the market.
const NEGATIVE_RE = /\b(dies|died|death|dead|killed|kills|murder|crash(?:es|ed)?|arrest(?:ed)?|jailed|prison|sentenced|fraud|scam|war|missile|attack|explosion|fire breaks|blaze|flood(?:s|ing)?|lawsuit|sued|plunge[sd]?|slump[sd]?|crisis|recession|bankrupt|layoffs?|evict(?:ed|ion)|warning|warns|bubble|police|stolen|theft|outages?|disrupt(?:ed|ion|ions)?|injur(?:ed|ies|y)|collapse[sd]?)\b/i;

/**
 * Categories, checked in order: the first that matches wins. `paths` match the
 * story's URL path; `words` match its title + summary.
 */
const CATEGORIES = [
  {
    key: 'real-estate',
    paths: [/\/business\/property/, /\/business\/realty/, /\/property\//],
    words: /\b(real estate|property|properties|off-plan|villas?|apartments?|townhouses?|penthouses?|(?:new|luxury|family|affordable|branded) (?:homes|residences)|homebuyers?|home ?owners?|housing|freehold|mortgages?|rents?|rental|landlords?|tenants?|(?:property|real estate|master) developers?|master ?plan(?:ned)?|Emaar|Nakheel|DAMAC|Sobha|Aldar|Meraas|Dubai Holding|Binghatti|Ellington|Danube|Azizi|Omniyat|Select Group|Land Department|DLD|RERA|Ejari|square feet|sq ft)\b/i,
  },
  {
    key: 'visas',
    paths: [/\/visa/, /\/residency/],
    words: /\b(golden visa|green visa|visas?|residency|residence permit|citizenship|nationality|expats? (?:can|will|now)|retirement visa|freelance permit)\b/i,
  },
  {
    key: 'infrastructure',
    paths: [/\/transport/],
    words: /\b(metro|tram|RTA|Etihad Rail|rail(?:way)?|roads?|bridges?|tunnels?|airport|DXB|DWC|Al Maktoum International|Blue Line|Gold Line|flying taxis?|air taxis?|infrastructure|highway|interchange)\b/i,
  },
  {
    key: 'economy',
    paths: [/\/business\/economy/, /\/business\/markets/, /\/business\/banking/],
    words: /\b(economy|economic|GDP|growth|investments?|investors?|FDI|trade|Cepa|non-oil|IPO|DFM|ADX|stock market|banks?|banking|interest rates?|inflation|tax|corporate tax|VAT|jobs?|employment|startups?|SMEs?|billionaires?|millionaires?|wealth|family offices?|free zones?|licen[cs]es?)\b/i,
  },
  {
    key: 'technology',
    paths: [/\/technology/, /\/future\//],
    words: /\b(AI|artificial intelligence|tech(?:nology)?|digital|smart city|data cent(?:re|er)s?|robots?|robotics|autonomous|driverless|blockchain|crypto|fintech|5G|space|satellite|innovation)\b/i,
  },
  {
    key: 'education',
    paths: [/\/education/],
    words: /\b(schools?|universit(?:y|ies)|education|students?|KHDA|ADEK|curriculum|campus|graduates?|scholarships?)\b/i,
  },
  {
    key: 'health',
    paths: [/\/health/],
    words: /\b(health|healthcare|hospitals?|medical|clinics?|doctors?|DHA|patients?|wellness|vaccines?|surgery)\b/i,
  },
  {
    key: 'tourism',
    paths: [/\/travel/, /\/tourism/, /\/things-to-do/],
    words: /\b(touris[mt]s?|visitors?|hotels?|hospitality|Expo|attractions?|events?|Global Village|Museum of the Future|Burj Khalifa|beach(?:es)?|cruise|record number)\b/i,
  },
  {
    key: 'quality-of-life',
    paths: [/\/environment/, /\/community/],
    words: /\b(safest|safety|quality of life|liveab(?:le|ility)|happiest|ranked|rankings?|index|parks?|green spaces?|sustainab(?:le|ility)|clean energy|solar)\b/i,
  },
];

// ---------------------------------------------------------------------------
// Small XML / text helpers (feeds are simple RSS 2.0, so no parser needed)
// ---------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function unwrapCdata(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? unwrapCdata(m[1]).trim() : '';
}

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|figure|figcaption)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|h\d|li|div)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** The story's opening, cut at a sentence end, without the "Dubai: " dateline. */
function makeSummary(description, content) {
  const source = htmlToText(description) || htmlToText(content);
  const paragraphs = source
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 40 && !/^(also read|read more|related|click here|follow us)/i.test(p));
  let text = paragraphs.slice(0, 2).join(' ').replace(/^[A-Z][A-Za-z .]{1,30}:\s+/, '');
  if (text.length <= SUMMARY_MAX) return text;
  const cut = text.slice(0, SUMMARY_MAX);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.” '), cut.lastIndexOf('." '));
  return end > 120 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

function idFor(url) {
  // Stable id: the URL without query string or trailing slash.
  const clean = url.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  let h = 0;
  for (let i = 0; i < clean.length; i++) h = (h * 31 + clean.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '-' + clean.length.toString(36);
}

function normaliseTitle(t) {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function distinctHits(re, text) {
  const hits = text.match(new RegExp(re.source, 'gi')) || [];
  return new Set(hits.map((h) => h.toLowerCase())).size;
}

/**
 * The section in the URL decides first. Otherwise each category is scored:
 * headline keywords count 3, summary keywords 1. A category needs a headline
 * keyword or two different summary keywords; the highest score wins.
 */
function classify(path, title, summary) {
  for (const c of CATEGORIES) if (c.paths.some((re) => re.test(path))) return c.key;
  let best = null;
  let bestScore = 0;
  for (const c of CATEGORIES) {
    const t = distinctHits(c.words, title);
    const s = distinctHits(c.words, summary);
    const score = 3 * t + s;
    if ((t > 0 || s >= 2) && score > bestScore) {
      best = c.key;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Fetch + parse
// ---------------------------------------------------------------------------

async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; NaimatDashboardNews/1.0; RSS reader)',
      Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
    },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  if (!/<rss|<feed/i.test(xml.slice(0, 2000))) throw new Error('not an RSS feed');
  return xml;
}

function parseItems(xml, source, now) {
  const out = [];
  const cutoff = now - MAX_AGE_DAYS * 86400000;
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const raw = m[0];
    const title = decodeEntities(htmlToText(tag(raw, 'title')));
    const link = decodeEntities(tag(raw, 'link'));
    if (!title || !link) continue;

    let url;
    try { url = new URL(link); } catch { continue; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    if (url.hostname !== source.host && !url.hostname.endsWith('.' + source.host)) continue;

    const path = url.pathname.toLowerCase();
    if (BLOCKED_PATHS.some((re) => re.test(path))) continue;

    const published = Date.parse(tag(raw, 'pubDate') || tag(raw, 'dc:date') || '');
    if (!Number.isFinite(published) || published < cutoff || published > now + 86400000) continue;

    const summary = makeSummary(tag(raw, 'description'), tag(raw, 'content:encoded'));
    if (summary.length < 60) continue;

    const text = `${title} ${summary}`;
    const isUaeSection = /^\/(uae|news\/uae|news\/gulf|business\/property|business\/realty|living-in-uae)/.test(path);
    if (!isUaeSection && !UAE_RE.test(text)) continue;
    if (NEGATIVE_RE.test(title)) continue;

    const category = classify(path, title, summary);
    if (!category) continue;

    out.push({
      id: idFor(url.href),
      title,
      summary,
      url: url.href,
      source: source.name,
      category,
      publishedAt: new Date(published).toISOString(),
    });
  }
  return out;
}

async function readPrevious() {
  try {
    const data = JSON.parse(await readFile(PREV_PATH, 'utf8'));
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

async function main() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const previous = await readPrevious();
  const sourceReport = [];
  const fresh = [];

  for (const source of SOURCES) {
    let ok = 0;
    let found = 0;
    const errors = [];
    for (const feed of source.feeds) {
      try {
        const items = parseItems(await fetchFeed(feed), source, now);
        found += items.length;
        fresh.push(...items);
        ok++;
      } catch (e) {
        errors.push(`${feed}: ${e.message}`);
      }
    }
    sourceReport.push({ name: source.name, ok: ok > 0, stories: found });
    console.log(`${source.name}: ${ok}/${source.feeds.length} feeds OK, ${found} stories kept`);
    for (const e of errors) console.log(`  ! ${e}`);
  }

  // Merge: keep when we first saw each story; newer fetch wins for text.
  const byId = new Map();
  const seenTitles = new Set();
  for (const item of previous) byId.set(item.id, item);
  for (const item of fresh) {
    const prev = byId.get(item.id);
    byId.set(item.id, { ...item, firstSeenAt: prev?.firstSeenAt ?? nowIso });
  }

  const cutoff = now - MAX_AGE_DAYS * 86400000;
  const items = [...byId.values()]
    .filter((i) => Date.parse(i.publishedAt) >= cutoff)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .filter((i) => {
      // The same story syndicated under two URLs: keep the newest.
      const key = normaliseTitle(i.title);
      if (seenTitles.has(key)) return false;
      seenTitles.add(key);
      return true;
    })
    .slice(0, MAX_ITEMS);

  const added = items.filter((i) => i.firstSeenAt === nowIso).length;
  await writeFile(
    OUT_PATH,
    JSON.stringify({ updatedAt: nowIso, sources: sourceReport, items }, null, 1) + '\n',
  );
  console.log(`Wrote ${items.length} stories (${added} new) to ${OUT_PATH}`);

  if (!sourceReport.some((s) => s.ok)) {
    console.error('Every source failed; keeping previous stories only.');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
