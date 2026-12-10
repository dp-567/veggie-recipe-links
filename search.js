// Netlify function: fetches vegetarian/vegan recipe links from Edamam (hides your API keys)
// Tuned for Edamam Free Tier (10 req/min) + 7-day CDN edge caching for high scale.
const ID = process.env.EDAMAM_APP_ID, KEY = process.env.EDAMAM_APP_KEY;
const USER = process.env.EDAMAM_ACCOUNT_USER;
const MAX_PAGES = parseInt(process.env.MAX_PAGES || "1", 10);       // 1 page = ~20 primary recipes
const SYN_PAGES = parseInt(process.env.SYN_PAGES || "1", 10);       // 1 page per synonym
const MAX_SYNONYMS = parseInt(process.env.MAX_SYNONYMS || "3", 10); // 3 synonyms = 4 total calls/search

const GROUPS = require("./synonyms.js").map(line =>
  line.split(";").map(x => {
    const [term, lang] = x.trim().split("@");
    return [term, lang || "English"];
  })
);

const norm = t => t.toLowerCase().replace(/\s+/g, " ").trim();
function variants(k) {
  const v = [k];
  if (k.endsWith("ies")) v.push(k.slice(0, -3) + "y");
  if (k.endsWith("ves")) v.push(k.slice(0, -3) + "f");
  if (k.endsWith("es")) v.push(k.slice(0, -2));
  if (k.endsWith("s")) v.push(k.slice(0, -1));
  return v;
}

function lookup(q) {
  const vs = variants(norm(q));
  const same = t => variants(norm(t)).some(x => vs.includes(x));
  const group = GROUPS.find(g => g.some(([t]) => same(t)));
  if (!group) return [];
  const rank = lang => lang === "English" ? 0 : /Hindi|Tamil|Telugu|Kannada|Malayalam|Marathi|Gujarati|Bengali|Punjabi|Indian/.test(lang) ? 1 : 2;
  return group.filter(([t]) => !same(t)).sort((a, b) => rank(a[1]) - rank(b[1]));
}

async function searchTerm(term, pages, diet, headers, matched) {
  let url = "https://edamam.com" + encodeURIComponent(term) +
    "&health=" + diet + "&app_id=" + ID + "&app_key=" + KEY +
    ["label", "source", "url", "image"].map(f => "&field=" + f).join("");
  const items = [];
  for (let i = 0; i < pages && url; i++) {
    const res = await fetch(url, { headers });
    if (!res.ok) return { status: res.status, items };
    const data = await res.json();
    for (const h of data.hits || []) {
      const r = h.recipe;
      if (r && r.url) {
        const item = { title: r.label, source: r.source, url: r.url, image: r.image };
        if (matched) item.matched = matched;
        items.push(item);
      }
    }
    url = data._links && data._links.next ? data._links.next.href : null;
  }
  return { status: 200, items };
}

exports.handler = async (event) => {
  const params = event.queryStringParameters || {};
  const q = (params.q || "").trim();
  const diet = params.vegan === "1" ? "vegan" : "vegetarian";
  if (!q) return { statusCode: 400, body: JSON.stringify({ error: "Missing q" }) };
  if (!ID || !KEY) return { statusCode: 500, body: JSON.stringify({ error: "API keys not set" }) };

  const headers = { Accept: "application/json" };
  if (USER) headers["Edamam-Account-User"] = USER;
  const seen = new Set(), results = [], searched = [];

  const addUnique = (items) => {
    for (const item of items) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        results.push(item);
      }
    }
  };

  try {
    // 1. Fetch primary term first
    const primary = await searchTerm(q, MAX_PAGES, diet, headers, null);
    addUnique(primary.items);

    if (primary.status !== 200 && !results.length) {
      return { statusCode: primary.status, body: JSON.stringify({ error: "Recipe API error " + primary.status }) };
    }

    // 2. Fetch top synonyms in parallel
    if (primary.status === 200) {
      const synonyms = lookup(q).slice(0, MAX_SYNONYMS);
      const settled = await Promise.allSettled(
        synonyms.map(([term, lang]) => {
          const label = term + " (" + lang + ")";
          searched.push(label);
          return searchTerm(term, SYN_PAGES, diet, headers, label);
        })
      );

      for (const outcome of settled) {
        if (outcome.status === "fulfilled") {
          addUnique(outcome.value.items);
        }
      }
    }
  } catch (e) {
    if (!results.length) return { statusCode: 502, body: JSON.stringify({ error: "Could not reach recipe API" }) };
  }

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=604800, s-maxage=604800"
    },
    body: JSON.stringify({ q, diet, searched, results })
  };
};

