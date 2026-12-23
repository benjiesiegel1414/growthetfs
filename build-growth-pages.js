#!/usr/bin/env node
/**
 * build-growth-pages.js
 * GrowthETFs.com programmatic page generator.
 *
 * Sheet columns: Symbol | Name | AUM | Total Returns | Votes | Price
 * Price comes from GOOGLEFINANCE in the sheet (delayed up to ~20 min). It is baked in
 * at build time as a fallback, then refreshed in the browser from the published CSV.
 * There is no expense ratio column, so expense ratio is not referenced anywhere.
 *
 * Outputs:
 *   /etf/TICKER-growth-etf.html   one static page per ETF
 *   /all-growth-etfs.html         hub page linking every generated page
 *   /sitemap.xml                  regenerated from static pages + generated pages
 *
 * Run:  node build-growth-pages.js
 * Node 18+ (uses global fetch).
 */

const fs = require('fs');
const path = require('path');

// ─── CONFIG ────────────────────────────────────────────────
const CSV_URL =
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vQgB3eBiOxZ6CoBjVvi9Rm3PmJDssWCsHWuVG4YgCPnXLG02u0tQxoR055J-e21MYbXJES1UpPTy7h9/pub?gid=0&single=true&output=csv';

const SITE     = 'https://growthetfs.com';
const ROOT     = process.cwd();
const ETF_DIR  = path.join(ROOT, 'etf');
const GA_ID    = 'G-YP7X02DW6C';
const ADSENSE  = 'ca-pub-9929351005136304';
const OG_IMAGE = SITE + '/growth1.png';
const SIGNUP = '<div class="etf-signup" data-variant="featured" data-color="#002D22" data-accent="#c9a94e" data-source="growthetfs"></div>\n<script src="/email-signup.js" defer></script>';

const STATIC_PAGES = [
  { loc: SITE + '/' },
  { loc: SITE + '/all-growth-etfs.html' },
  { loc: SITE + '/swipe.html' },
  { loc: SITE + '/growth-etfs-watchlist-builder.html' },
  { loc: SITE + '/advertise.html' },
  { loc: SITE + '/privacy-policy.html' },
  { loc: SITE + '/terms.html' },
  { loc: SITE + '/blog.html' },
  { loc: SITE + '/vug-vs-vong-vs-mgk-vs-voog.html' },
  { loc: SITE + '/jgro-vs-fbcg-vs-cggr-vs-tchp-active-growth-etfs.html' }
];

const TODAY = new Date().toISOString().slice(0, 10);

// ─── HELPERS ───────────────────────────────────────────────
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function parseNum(str) {
  if (str === undefined || str === null) return null;
  const s = String(str).trim();
  if (!s || s === '-' || s === '\u2014' || s.toUpperCase() === 'N/A') return null;
  const n = parseFloat(s.replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? null : n;
}

// "$1.2B" -> 1200 (millions).  "$450M" -> 450.
function parseAUM(str) {
  if (!str) return null;
  const s = String(str).trim().toUpperCase();
  const n = parseFloat(s.replace(/[^0-9.\-]/g, ''));
  if (isNaN(n)) return null;
  if (s.includes('B')) return n * 1000;
  if (s.includes('K')) return n / 1000;
  return n;
}

function slug(sym) {
  return String(sym).trim().toUpperCase().replace(/[^A-Z0-9]/g, '').toLowerCase();
}

function parseCSV(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim().split('\n').map(line => {
    const out = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; continue; }
        inQ = !inQ; continue;
      }
      if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  });
}

function getColIndex(headers, keywords) {
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i].toLowerCase().trim();
    if (keywords.some(k => h.includes(k))) return i;
  }
  return -1;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/* ─── FUND TYPE DETECTION ───────────────────────────────────
   Reads the fund name and ticker to work out what kind of product it is.
   With only four columns in the sheet, this is what keeps 125 pages from
   reading identically. */
function classify(etf) {
  const n = (etf.name + ' ' + etf.symbol).toLowerCase();

  const leveraged =
    /\b3x\b|\b2x\b|ultrapro|ultra\s|leveraged|daily\s+(bull|bear)/.test(n) ||
    /^(TQQQ|SOXL|NVD3|TSL3|MST3|GDX3|XLE3|SLV3|GLD5|QQQ5|PLT3|TLT5|VT3|SP5Y)$/.test(etf.symbol);
  const inverse = /inverse|\bbear\b|\bshort\s/.test(n);

  let cap = null;
  if (/small.?cap|russell 2000|s&p 600|smallcap/.test(n)) cap = 'small-cap';
  else if (/mid.?cap|s&p 400|russell mid|midcap/.test(n)) cap = 'mid-cap';
  else if (/mega.?cap/.test(n)) cap = 'mega-cap';
  else if (/large.?cap|russell 1000|s&p 500|largecap/.test(n)) cap = 'large-cap';

  let geo = null;
  if (/emerging/.test(n)) geo = 'emerging markets';
  else if (/international|\bglobal\b|world|ex.?u\.?s|eafe|japan|china|europe/.test(n)) geo = 'international';

  let sector = null;
  if (/semiconduct|\bchip/.test(n)) sector = 'semiconductors';
  else if (/technolog|software|artificial intelligence|innovat/.test(n)) sector = 'technology';
  else if (/nasdaq/.test(n)) sector = 'the Nasdaq-100';
  else if (/health|biotech/.test(n)) sector = 'healthcare';
  else if (/energy/.test(n)) sector = 'energy';
  else if (/gold|silver|platinum/.test(n)) sector = 'precious metals';

  return { cap, geo, sector, leveraged, inverse };
}

function typeSentence(etf, cls) {
  const bits = [];
  if (cls.cap) bits.push(cls.cap);
  if (cls.geo) bits.push(cls.geo);
  if (bits.length) {
    return `Judging by its fund name, ${esc(etf.symbol)} is a ${bits.join(' ')} strategy` +
      (cls.sector ? ` with exposure concentrated in ${cls.sector}.` : '.');
  }
  if (cls.sector) {
    return `Judging by its fund name, ${esc(etf.symbol)} concentrates its exposure in ${cls.sector}.`;
  }
  return `${esc(etf.symbol)} sits on the broad growth side of this list rather than targeting a single sector or market-cap band.`;
}

const LEVERAGE_WARNING = `<div class="warn">
  <strong>This is a leveraged or inverse product.</strong> Funds like this reset their exposure
  daily. Over any period longer than a single trading session, returns compound in a way that can
  differ sharply from the stated multiple of the underlying index, and volatility alone can erode
  value even when the index finishes flat. They are built as short-term trading instruments, not
  buy-and-hold investments. Read the issuer's prospectus before going anywhere near one.
</div>`;

// ─── SHARED CHROME ─────────────────────────────────────────
const HEAD_COMMON = `
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&family=Merriweather:wght@700;900&display=swap" rel="stylesheet">
<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${GA_ID}');
</script>
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE}" crossorigin="anonymous"></script>`;

const STYLES = `
:root{--brand:#002D22;--brand-dark:#001a14;--brand-mid:#003d2e;--gold:#c9a94e;--gold2:#e8c96a;
--green-pos:#2ecc8f;--green-deep:#1a8c52;--red:#e74c3c;--bg:#f2f4f0;--text:#222;--muted:#666;--line:#e8e8e0}
*{margin:0;padding:0;box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{font-family:'Lato',Arial,sans-serif;background:var(--bg);color:var(--text);line-height:1.6}
a{color:var(--brand)}
.site-header{background:var(--brand);display:flex;align-items:center;justify-content:space-between;gap:10px;
padding:12px 16px;position:sticky;top:0;z-index:200;border-bottom:3px solid var(--gold);box-shadow:0 4px 12px rgba(0,0,0,.3)}
.header-logo{color:var(--gold);font-family:'Merriweather',Georgia,serif;font-weight:900;
font-size:clamp(15px,4.6vw,22px);text-decoration:none;letter-spacing:-.5px;white-space:nowrap}
.header-cta{background:rgba(201,169,78,.18);color:var(--gold);border:2px solid var(--gold);padding:8px 14px;
border-radius:999px;font-weight:700;font-size:13px;text-decoration:none;white-space:nowrap}
.site-network-bar{background:#fff;border-bottom:1px solid #ddd;padding:6px 0}
.site-network-track{max-width:1400px;margin:0 auto;padding:0 12px;display:flex;align-items:center;gap:6px;
overflow-x:auto;white-space:nowrap;scrollbar-width:none}
.site-network-track::-webkit-scrollbar{display:none}
.site-network-label{font-size:9px;text-transform:uppercase;letter-spacing:.5px;color:#999;font-weight:900;flex-shrink:0}
.site-pill{display:inline-flex;align-items:center;gap:4px;padding:5px 9px;border-radius:999px;border:1px solid var(--brand);
background:#fff;color:var(--brand);font-size:11px;font-weight:700;text-decoration:none;flex-shrink:0}
.site-pill.current{background:var(--brand);color:var(--gold2)}
.wrap{max-width:900px;margin:0 auto;padding:0 18px}
.crumbs{font-size:12.5px;color:var(--muted);padding:14px 0 0}
.crumbs a{color:var(--muted)}
.hero{background:linear-gradient(135deg,var(--brand) 0%,var(--brand-mid) 100%);color:#fff;
border-radius:20px;border:3px solid var(--brand);padding:26px 22px;margin:14px 0 22px}
.hero .ticker{font-family:'Merriweather',Georgia,serif;font-weight:900;color:var(--gold);
font-size:clamp(38px,11vw,60px);line-height:1;letter-spacing:-2px}
.hero h1{font-size:clamp(17px,4.4vw,22px);font-weight:700;margin-top:8px;line-height:1.35}
.badges{margin-top:14px;display:flex;flex-wrap:wrap;gap:6px}
.badge{background:rgba(201,169,78,.2);border:1px solid var(--gold);color:var(--gold2);
border-radius:999px;padding:4px 12px;font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:.5px}
.focus-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:18px 0}
.price-note{font-size:11px;color:var(--muted);margin:-8px 0 14px;text-align:center}
.focus-box{background:#fff;border:2px solid var(--brand);border-radius:14px;padding:16px 10px;text-align:center}
.focus-box.growth{border-color:var(--green-pos);background:#f0fdf4}
.focus-val{font-family:'Merriweather',Georgia,serif;font-weight:900;font-size:clamp(22px,6.4vw,32px);
color:var(--brand);line-height:1.05;overflow-wrap:anywhere}
.focus-box.growth .focus-val{color:var(--green-deep)}
.focus-val.negative{color:var(--red)}
.focus-label{font-size:10px;font-weight:900;color:var(--muted);text-transform:uppercase;letter-spacing:1px;margin-top:7px}
.warn{background:#fff6f5;border:2px solid var(--red);border-left-width:6px;border-radius:10px;
padding:16px 18px;margin:20px 0;font-size:14.5px;line-height:1.65;color:#5a2a25}
.warn strong{color:var(--red);display:block;margin-bottom:6px}
h2{font-family:'Merriweather',Georgia,serif;font-size:clamp(19px,5.2vw,25px);color:var(--brand);margin:30px 0 12px}
h3{font-size:clamp(15px,4.2vw,18px);color:var(--brand);margin:22px 0 8px;font-weight:900}
p{margin-bottom:14px;color:#3a3a3a}
table{width:100%;border-collapse:collapse;background:#fff;border:3px solid var(--brand);
border-radius:8px;overflow:hidden;margin:14px 0 22px;font-size:14px}
th{background:var(--brand);color:var(--gold2);text-align:left;padding:11px 12px;font-size:12px;
text-transform:uppercase;letter-spacing:.5px}
td{padding:11px 12px;border-bottom:1px solid var(--line)}
tbody tr:nth-child(even){background:#f7f9f6}
tbody tr:hover{background:#eaf3ec}
td.pos{color:var(--green-deep);font-weight:800}
td.neg{color:var(--red);font-weight:800}
td a{font-weight:800;text-decoration:none}
.cta-row{display:flex;flex-wrap:wrap;gap:10px;margin:22px 0}
.cta{display:inline-flex;align-items:center;justify-content:center;padding:13px 20px;border-radius:999px;
font-weight:900;font-size:14px;text-decoration:none;min-height:46px}
.cta-gold{background:var(--gold);color:var(--brand)}
.cta-outline{background:#fff;color:var(--brand);border:2px solid var(--brand)}
.related{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:14px 0 22px}
.related a{display:block;background:#fff;border:2px solid var(--brand);border-radius:12px;padding:12px;
text-decoration:none;text-align:center}
.related .r-sym{font-family:'Merriweather',Georgia,serif;font-weight:900;font-size:18px;color:var(--brand)}
.related .r-ret{font-size:13px;font-weight:800;color:var(--green-deep);margin-top:3px}
.faq-q{font-weight:900;color:var(--brand);margin-top:18px}
.fine{font-size:13px;color:#777;line-height:1.7;margin-top:26px;border-top:1px solid #ddd;padding-top:18px}
footer{text-align:center;padding:30px 18px 40px;color:var(--muted);font-size:12.5px;line-height:1.8;
border-top:1px solid #ddd;margin-top:26px}
footer a{color:var(--brand);text-decoration:none;font-weight:700}
@media(max-width:520px){
  table{font-size:13px}
  th,td{padding:9px 8px}
  table.hub{font-size:12.5px;table-layout:auto}
  table.hub th,table.hub td{padding:8px 5px}
  table.hub th{font-size:10.5px;letter-spacing:0}
  table.hub th:nth-child(6),table.hub td:nth-child(6){display:none}
  table.hub td:nth-child(3){overflow-wrap:anywhere}
}`;

function header() {
  return `<header class="site-header">
  <a href="${SITE}" class="header-logo">GrowthETFs.com</a>
  <a href="${SITE}/swipe.html" class="header-cta">\u{1F4C8} Swipe ETFs</a>
</header>
<div class="site-network-bar">
  <div class="site-network-track">
    <span class="site-network-label">Our Sites:</span>
    <a href="https://topdividendetfs.com/" class="site-pill">\u{1F4B5} TopDividendETFs.com</a>
    <a href="https://weeklyetfs.com/" class="site-pill">\u{1F4C5} WeeklyETFs.com</a>
    <a href="https://monthlyetfs.com/" class="site-pill">\u{1F5D3}\uFE0F MonthlyETFs.com</a>
    <span class="site-pill current">\u{1F4C8} GrowthETFs.com</span>
    <a href="https://topspaceetfs.com/" class="site-pill">\u{1F680} TopSpaceETFs.com</a>
    <a href="https://etftotalreturns.com/" class="site-pill">\u{1F4CA} ETFTotalReturns.com</a>
    <a href="https://topdividendtools.com/" class="site-pill">\u{1F6E0}\uFE0F TopDividendTools.com</a>
    <a href="https://topetfs.com/" class="site-pill">📰 TopETFs.com</a>
    <a href="https://everythingetfs.com/" class="site-pill">🌐 EverythingETFs.com</a><a href="https://everystocktool.com/" class="site-pill">🧰 EveryStockTool.com</a>
  </div>
</div>`;
}

const FOOTER = `<footer>
  <a href="${SITE}">GrowthETFs.com</a> &bull;
  <a href="${SITE}/all-growth-etfs.html">All Growth ETFs</a> &bull;
  <a href="${SITE}/swipe.html">Swipe Tool</a> &bull;
  <a href="${SITE}/terms.html">Terms</a> &bull;
  <a href="${SITE}/privacy-policy.html">Privacy</a><br><br>
  Data sourced from public information &bull; Updated regularly &bull; <strong>Not financial advice</strong><br>
  GrowthETFs.com is for entertainment &amp; educational purposes ONLY.
</footer>`;

const DISCLAIMER = `<p class="fine"><strong>Disclaimer:</strong> GrowthETFs.com is for informational and educational
purposes only. Nothing on this page constitutes investment advice or a recommendation to buy or sell any security.
ETF data may be inaccurate or outdated and is sourced from public information. Investing carries risk, including
loss of principal. We are not financial advisors. Always consult a licensed financial advisor before making
investment decisions. <strong>This site is for entertainment purposes ONLY.</strong></p>`;

// ─── PER-ETF PAGE ──────────────────────────────────────────
function etfPage(etf, all) {
  const ogFile = String(etf.symbol).toLowerCase() + '-etf-wide.png';
  const ogImg = fs.existsSync(path.join(__dirname, 'etf-images', ogFile)) ? `${SITE}/etf-images/${ogFile}` : OG_IMAGE;
  const url   = `${SITE}/etf/${etf.slug}-growth-etf`;
  const rank  = etf.rank;
  const total = all.length;
  const cls   = etf.cls;
  const rc    = etf.returnNum === null ? '' : (etf.returnNum >= 0 ? '' : 'negative');

  const ranked = all.filter(e => e.returnNum !== null);
  const medianRet = ranked.length ? ranked[Math.floor(ranked.length / 2)].returnNum : null;
  const topRet = ranked.length ? ranked[0] : null;

  let placement;
  if (rank === null) {
    placement = `${esc(etf.symbol)} does not currently have a return figure in our data, so it is not ranked against the rest of the list.`;
  } else {
    placement = `${esc(etf.symbol)} currently sits ${ordinal(rank)} out of ${total} funds on the GrowthETFs list when sorted by total return.`;
    if (medianRet !== null && etf.returnNum !== null) {
      placement += etf.returnNum >= medianRet
        ? ` That is above the median for the list.`
        : ` That is below the median for the list.`;
    }
    if (topRet && topRet.symbol !== etf.symbol) {
      placement += ` For reference, the strongest performer on the list right now is ${esc(topRet.symbol)} at ${esc(topRet.returnVal)}.`;
    }
  }

  let sizeNote;
  if (etf.aumNum === null) {
    sizeNote = `Assets under management are not listed for ${esc(etf.symbol)} in our current data.`;
  } else if (etf.aumNum >= 10000) {
    sizeNote = `At ${esc(etf.aum)} in assets, ${esc(etf.symbol)} is one of the largest funds on this list. Size at that level usually means tight bid-ask spreads and deep daily volume.`;
  } else if (etf.aumNum >= 1000) {
    sizeNote = `With ${esc(etf.aum)} in assets, ${esc(etf.symbol)} clears the $1B mark used by the "Big AUM" filter on the main GrowthETFs list.`;
  } else if (etf.aumNum >= 100) {
    sizeNote = `${esc(etf.symbol)} holds ${esc(etf.aum)} in assets, mid-sized by the standards of this list.`;
  } else {
    sizeNote = `${esc(etf.symbol)} holds ${esc(etf.aum)} in assets, small relative to most funds here. Smaller funds can carry wider spreads and a higher chance of being closed or merged away.`;
  }

  const idx = all.indexOf(etf);
  const related = all
    .slice(Math.max(0, idx - 3), idx)
    .concat(all.slice(idx + 1, idx + 4))
    .slice(0, 6);

  const relatedHtml = related.map(r =>
    `<a href="${SITE}/etf/${r.slug}-growth-etf">
      <div class="r-sym">${esc(r.symbol)}</div>
      <div class="r-ret">${esc(r.returnVal)}</div>
    </a>`).join('\n      ');

  const badges = [];
  if (cls.leveraged) badges.push('Leveraged');
  if (cls.inverse) badges.push('Inverse');
  if (cls.cap) badges.push(cls.cap);
  if (cls.geo) badges.push(cls.geo);
  if (cls.sector) badges.push(cls.sector);
  const badgeHtml = badges.length
    ? `<div class="badges">${badges.map(b => `<span class="badge">${esc(b)}</span>`).join('')}</div>`
    : '';

  const faq = [
    {
      q: `What is ${etf.symbol}?`,
      a: `${etf.symbol} is ${etf.name}. It is one of ${total} growth-focused ETFs tracked on the GrowthETFs.com curated list.`
    },
    {
      q: `How large is ${etf.symbol}?`,
      a: `Our data lists assets under management for ${etf.symbol} as ${etf.aum}. Fund size moves daily with investor flows and market performance, so treat this as a snapshot rather than a fixed figure.`
    },
    {
      q: `Where does ${etf.symbol} rank against other growth ETFs?`,
      a: rank === null
        ? `${etf.symbol} is currently unranked on our list because no return figure is available for it.`
        : `${etf.symbol} ranks ${ordinal(rank)} of ${total} on our list by total return, at ${etf.returnVal}.`
    },
    (cls.leveraged || cls.inverse)
      ? {
          q: `Is ${etf.symbol} suitable for long-term holding?`,
          a: `${etf.symbol} appears to be a leveraged or inverse product. These reset exposure daily and are designed for short holding periods. Over longer stretches their returns can diverge substantially from the underlying index. They are not typically used as buy-and-hold positions.`
        }
      : {
          q: `Is ${etf.symbol} a good investment?`,
          a: `We don't answer that. GrowthETFs.com is an informational and entertainment site and publishes no buy or sell signals. Whether any fund suits you depends on your own goals, time horizon and risk tolerance. Speak with a licensed financial advisor.`
        }
  ];

  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a }
    }))
  };

  const crumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'GrowthETFs.com', item: SITE + '/' },
      { '@type': 'ListItem', position: 2, name: 'All Growth ETFs', item: SITE + '/all-growth-etfs.html' },
      { '@type': 'ListItem', position: 3, name: etf.symbol, item: url }
    ]
  };

  const title = `${etf.symbol} ETF: Total Return, AUM & Rank (${new Date().getFullYear()}) | ${etf.name}`;
  const descStats = [etf.returnNum !== null ? `Total return ${etf.returnVal}` : '', etf.aumNum !== null ? `AUM ${etf.aum}` : '', rank !== null ? `ranked ${ordinal(rank)} of ${total} growth ETFs` : ''].filter(Boolean).join(', ');
  const desc  = `${etf.symbol} ETF is the ${etf.name}.${descStats ? ` ${descStats.charAt(0).toUpperCase() + descStats.slice(1)} on GrowthETFs.com.` : ''} Free, updated daily.`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:type" content="article">
<meta property="og:image" content="${ogImg}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${ogImg}">
<meta name="twitter:site" content="@TopDividendETFs">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<script type="application/ld+json">${JSON.stringify(crumbSchema)}</script>
<script type="application/ld+json">${JSON.stringify(faqSchema)}</script>${HEAD_COMMON}
<style>${STYLES}</style>
</head>
<body>
${header()}
<main class="wrap">
  <div class="crumbs"><a href="${SITE}/">Home</a> &rsaquo; <a href="${SITE}/all-growth-etfs.html">All Growth ETFs</a> &rsaquo; ${esc(etf.symbol)}</div>

  <section class="hero">
    <div class="ticker">${esc(etf.symbol)}</div>
    <h1>${esc(etf.name)}</h1>
    ${badgeHtml}
  </section>

  <div class="focus-grid">
    <div class="focus-box">
      <div class="focus-val" data-live-price>${esc(etf.price)}</div>
      <div class="focus-label">Price</div>
    </div>
    <div class="focus-box growth">
      <div class="focus-val ${rc}">${esc(etf.returnVal)}</div>
      <div class="focus-label">Total Return</div>
    </div>
    <div class="focus-box">
      <div class="focus-val">${esc(etf.aum)}</div>
      <div class="focus-label">AUM</div>
    </div>
  </div>
  <p class="price-note" data-price-note>Price as of ${TODAY}. Quotes may be delayed up to 20 minutes.</p>

  ${SIGNUP}
${(cls.leveraged || cls.inverse) ? '\n  ' + LEVERAGE_WARNING + '\n' : ''}
  <h2>${esc(etf.symbol)} at a glance</h2>
  <table>
    <tbody>
      <tr><th scope="row">Ticker</th><td><strong>${esc(etf.symbol)}</strong></td></tr>
      <tr><th scope="row">Fund name</th><td>${esc(etf.name)}</td></tr>
      <tr><th scope="row">Price</th><td data-live-price>${esc(etf.price)}</td></tr>
      <tr><th scope="row">Total return</th><td class="${etf.returnNum === null ? '' : (etf.returnNum >= 0 ? 'pos' : 'neg')}">${esc(etf.returnVal)}</td></tr>
      <tr><th scope="row">Assets under management</th><td>${esc(etf.aum)}</td></tr>
      <tr><th scope="row">Rank on this list</th><td>${rank === null ? 'Unranked' : ordinal(rank) + ' of ' + total}</td></tr>
    </tbody>
  </table>

  <h2>How ${esc(etf.symbol)} compares</h2>
  <p>${placement}</p>
  <p>${sizeNote}</p>
  <p>${typeSentence(etf, cls)}</p>

  <h3>Reading these numbers</h3>
  <p>The return figure above is backward-looking. A fund near the top of this list has already made
  its move, which tells you about the period behind it and nothing about the period ahead.
  Concentrated growth funds in particular tend to post the largest gains and the largest drawdowns,
  often within the same year. Read the return alongside fund size rather than on its own, and check
  the issuer's own fund page for holdings, fees and the full prospectus before acting on anything here.</p>

  <div class="cta-row">
    <a class="cta cta-gold" href="${SITE}/">See the full ranked list &rarr;</a>
    <a class="cta cta-outline" href="${SITE}/swipe.html">\u{1F4C8} Swipe growth ETFs</a>
  </div>

  <h2>Similar growth ETFs</h2>
  <div class="related">
      ${relatedHtml}
  </div>

  <h2>${esc(etf.symbol)} FAQ</h2>
  ${faq.map(f => `<p class="faq-q">${esc(f.q)}</p>\n  <p>${esc(f.a)}</p>`).join('\n  ')}

  ${DISCLAIMER}
</main>
${FOOTER}
${livePriceScript(etf.symbol)}
<script src="/etf-rails.js" defer></script>
</body>
</html>`;
}

// ─── LIVE PRICE (client-side refresh from the published CSV) ─
function livePriceScript(symbol) {
  return `<script>
(function () {
  var SYM = ${JSON.stringify(symbol)};
  var URL = ${JSON.stringify(CSV_URL)};
  function parseLine(line) {
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else { q = !q; } continue; }
      if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }
  function load() {
    fetch(URL + '&t=' + Date.now())
      .then(function (r) { return r.ok ? r.text() : Promise.reject(r.status); })
      .then(function (text) {
        var lines = text.split(String.fromCharCode(13)).join('').trim().split(String.fromCharCode(10));
        var head = parseLine(lines[0]).map(function (h) { return h.toLowerCase(); });
        var si = head.findIndex(function (h) { return h === 'symbol' || h === 'ticker'; });
        var pi = head.findIndex(function (h) { return h.indexOf('price') !== -1; });
        if (si < 0 || pi < 0) return;
        for (var i = 1; i < lines.length; i++) {
          var c = parseLine(lines[i]);
          if ((c[si] || '').toUpperCase() !== SYM) continue;
          var p = c[pi];
          if (!p || !/[0-9]/.test(p) || parseFloat(p.replace(/[^0-9.]/g, '')) === 0) return;
          document.querySelectorAll('[data-live-price]').forEach(function (el) { el.textContent = p; });
          var note = document.querySelector('[data-price-note]');
          if (note) note.textContent = 'Price updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '. Quotes may be delayed up to 20 minutes.';
          return;
        }
      })
      .catch(function () { /* keep the baked-in price */ });
  }
  load();
  setInterval(load, 5 * 60 * 1000);
})();
</script>`;
}

// ─── HUB PAGE ──────────────────────────────────────────────
function hubPage(all) {
  const url = `${SITE}/all-growth-etfs.html`;
  const title = `All Growth ETFs: Full List of ${all.length} Funds | GrowthETFs.com`;
  const desc = `Complete list of all ${all.length} growth ETFs tracked on GrowthETFs.com, with total return and AUM for each. Free, updated daily.`;

  const rows = all.map(e => `      <tr>
        <td>${e.rank === null ? '\u2014' : e.rank}</td>
        <td><a href="${SITE}/etf/${e.slug}-growth-etf">${esc(e.symbol)}</a></td>
        <td>${esc(e.name)}</td>
        <td class="${e.returnNum === null ? '' : (e.returnNum >= 0 ? 'pos' : 'neg')}">${esc(e.returnVal)}</td>
        <td>${esc(e.aum)}</td>
        <td>${esc(e.price)}</td>
      </tr>`).join('\n');

  const itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'All Growth ETFs',
    numberOfItems: all.length,
    itemListElement: all.slice(0, 100).map((e, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: e.symbol,
      url: `${SITE}/etf/${e.slug}-growth-etf`
    }))
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:type" content="website">
<meta property="og:image" content="${OG_IMAGE}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@TopDividendETFs">
<script type="application/ld+json">${JSON.stringify(itemList)}</script>${HEAD_COMMON}
<style>${STYLES}</style>
</head>
<body>
${header()}
<main class="wrap">
  <div class="crumbs"><a href="${SITE}/">Home</a> &rsaquo; All Growth ETFs</div>

  <h2 style="margin-top:16px">All ${all.length} growth ETFs we track</h2>
  <p>Every growth ETF on the GrowthETFs.com list, ranked by total return. Each ticker links to its
  own page with full data and context. Rebuilt daily from our public data sheet.</p>

  <div class="cta-row">
    <a class="cta cta-gold" href="${SITE}/">Ranked list with filters &amp; voting &rarr;</a>
    <a class="cta cta-outline" href="${SITE}/swipe.html">\u{1F4C8} Swipe growth ETFs</a>
  </div>

  ${SIGNUP}

  <table class="hub">
    <thead>
      <tr><th>#</th><th>Ticker</th><th>Fund name</th><th>Total return</th><th>AUM</th><th>Price</th></tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>

  ${DISCLAIMER}
</main>
${FOOTER}
<script src="/site-search.js" defer></script>
</body>
</html>`;
}

// ─── SITEMAP ───────────────────────────────────────────────
// Every page linked from blog.html (blog posts and the guides it lists), so new
// posts land in the sitemap automatically without editing this file.
function blogPostUrls(root) {
  const p = path.join(root, 'blog.html');
  if (!fs.existsSync(p)) return [];
  const html = fs.readFileSync(p, 'utf8'), out = new Set();
  for (const m of html.matchAll(/href=["']([^"'#?]+)["']/g)) {
    let h = m[1];
    if (/^https?:\/\//.test(h)) { if (!h.startsWith(SITE)) continue; h = h.slice(SITE.length); }
    h = h.replace(/^\//, '');
    if (!h || h === 'index.html' || h.startsWith('etf/')) continue;
    const file = h.endsWith('.html') ? h : h + '.html';
    const fp = path.join(root, file);
    if (!fs.existsSync(fp)) continue;
    if (/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(fs.readFileSync(fp, 'utf8'))) continue;
    out.add(SITE + '/' + h);
  }
  return [...out];
}

function sitemap(all) {
  const entries = [];
  for (const p of STATIC_PAGES) {
    entries.push(`  <url>\n    <loc>${escXml(p.loc)}</loc>\n    <lastmod>${TODAY}</lastmod>\n  </url>`);
  }
  const have = new Set(STATIC_PAGES.map(p => p.loc.replace(/\.html$/, '')));
  for (const loc of blogPostUrls(ROOT)) {
    if (have.has(loc.replace(/\.html$/, ''))) continue;
    have.add(loc.replace(/\.html$/, ''));
    entries.push(`  <url>\n    <loc>${escXml(loc)}</loc>\n    <lastmod>${TODAY}</lastmod>\n  </url>`);
  }
  for (const e of all) {
    entries.push(`  <url>\n    <loc>${escXml(SITE + '/etf/' + e.slug + '-growth-etf')}</loc>\n    <lastmod>${TODAY}</lastmod>\n  </url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</urlset>
`;
}

// ─── MAIN ──────────────────────────────────────────────────
async function main() {
  console.log('Fetching CSV...');
  const res = await fetch(CSV_URL + '&t=' + Date.now());
  if (!res.ok) throw new Error('CSV fetch failed: ' + res.status);
  const rows = parseCSV(await res.text());
  if (rows.length < 2) throw new Error('CSV has no data rows');

  const headers   = rows[0];
  const tickerIdx = getColIndex(headers, ['ticker', 'symbol']);
  const nameIdx   = getColIndex(headers, ['etf name', 'fund name', 'name']);
  const aumIdx    = getColIndex(headers, ['aum', 'assets']);
  const returnIdx = getColIndex(headers, ['return', 'ytd', 'performance', 'gain']);
  const priceIdx  = getColIndex(headers, ['price']);

  const pick = i => (i >= 0 ? '"' + headers[i] + '"' : '*** NOT FOUND ***');
  console.log('Column mapping:');
  console.log('  Ticker ->', pick(tickerIdx));
  console.log('  Name   ->', pick(nameIdx));
  console.log('  AUM    ->', pick(aumIdx));
  console.log('  Return ->', pick(returnIdx));
  console.log('  Price  ->', pick(priceIdx));

  if (tickerIdx < 0) throw new Error('No ticker/symbol column found. Headers: ' + headers.join(' | '));

  const seen = new Set();
  const all = [];
  for (let i = 1; i < rows.length; i++) {
    const c = rows[i];
    const sym = (tickerIdx >= 0 ? (c[tickerIdx] || '') : '').trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);

    const returnVal = (returnIdx >= 0 && c[returnIdx]) ? c[returnIdx] : '\u2014';
    const aum       = (aumIdx >= 0 && c[aumIdx]) ? c[aumIdx] : '\u2014';
    const priceRaw  = (priceIdx >= 0 && c[priceIdx]) ? c[priceIdx] : '';
    const price     = (/[0-9]/.test(priceRaw) && parseNum(priceRaw)) ? priceRaw : '\u2014';

    const etf = {
      symbol: sym,
      slug: slug(sym),
      name: (nameIdx >= 0 ? c[nameIdx] : '') || 'Growth ETF',
      aum,
      aumNum: parseAUM(aum),
      price,
      returnVal,
      returnNum: parseNum(returnVal)
    };
    etf.cls = classify(etf);
    all.push(etf);
  }

  if (!all.length) throw new Error('No valid rows parsed');

  all.sort((a, b) => {
    if (a.returnNum === null && b.returnNum === null) return a.symbol.localeCompare(b.symbol);
    if (a.returnNum === null) return 1;
    if (b.returnNum === null) return -1;
    return b.returnNum - a.returnNum;
  });
  let r = 0;
  all.forEach(e => { e.rank = e.returnNum === null ? null : ++r; });

  fs.mkdirSync(ETF_DIR, { recursive: true });

  let written = 0;
  for (const etf of all) {
    fs.writeFileSync(path.join(ETF_DIR, `${etf.slug}-growth-etf.html`), etfPage(etf, all), 'utf8');
    written++;
  }

  fs.writeFileSync(path.join(ROOT, 'all-growth-etfs.html'), hubPage(all), 'utf8');
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemap(all), 'utf8');

  const flagged = all.filter(e => e.cls.leveraged || e.cls.inverse).map(e => e.symbol);
  console.log(`Wrote ${written} ETF pages to /etf/`);
  console.log('Wrote all-growth-etfs.html');
  console.log(`Wrote sitemap.xml with ${STATIC_PAGES.length + all.length} URLs`);
  console.log(`Leveraged/inverse warning applied to ${flagged.length} funds: ${flagged.join(', ') || 'none'}`);
}

main().catch(err => {
  console.error('BUILD FAILED:', err.message);
  process.exit(1);
});
