const https = require("https");
let synonyms = {};
try { synonyms = require("./synonyms.js"); } catch (e) {}

const API = ["https:", "", "www.themealdb.com", "api", "json", "v1", "1"].join("/");

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error("Invalid JSON from " + url + ": " + data.slice(0, 80))); }
      });
    }).on("error", reject);
  });
}

exports.handler = async function (event) {
  const params = event.queryStringParameters || {};
  const rawQuery = (params.q || "").trim();
  const veganOnly = params.vegan === "1";
  const diet = veganOnly ? "vegan" : "vegetarian";

  if (!rawQuery) {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Please enter an ingredient or recipe name." }),
    };
  }

  try {
    const key = rawQuery.toLowerCase();
    const extraTerms = Array.isArray(synonyms[key]) ? synonyms[key] : [];
    const termsToSearch = [rawQuery, ...extraTerms];

    const [vegData, veganData] = await Promise.all([
      getJson(API + "/filter.php?c=Vegetarian"),
      getJson(API + "/filter.php?c=Vegan"),
    ]);

    const veganIds = new Set((veganData.meals || []).map((m) => m.idMeal));
    const allowedIds = new Set(
      veganOnly ? veganIds : [...veganIds, ...(vegData.meals || []).map((m) => m.idMeal)]
    );

    const seenIds = new Set();
    const results = [];

    for (const term of termsToSearch) {
      const encoded = encodeURIComponent(term);
      const [byName, byIng] = await Promise.all([
        getJson(API + "/search.php?s=" + encoded),
        getJson(API + "/filter.php?i=" + encoded),
      ]);

      const candidates = [...(byName.meals || []), ...(byIng.meals || [])];

      for (const meal of candidates) {
        if (!allowedIds.has(meal.idMeal) || seenIds.has(meal.idMeal)) continue;
        seenIds.add(meal.idMeal);

        let fullMeal = meal;
        if (!meal.strCategory) {
          const detailData = await getJson(API + "/lookup.php?i=" + meal.idMeal);
          if (detailData.meals && detailData.meals[0]) {
            fullMeal = detailData.meals[0];
          }
        }

        const recipeUrl =
          fullMeal.strSource ||
          fullMeal.strYoutube ||
          ["https:", "", "www.themealdb.com", "meal", fullMeal.idMeal].join("/");

        let hostname = "www.themealdb.com";
        try {
          hostname = new URL(recipeUrl).hostname.replace(/^www\./, "");
        } catch (e) {}

        results.push({
          title: fullMeal.strMeal,
          url: recipeUrl,
          image: fullMeal.strMealThumb || "",
          source: hostname,
          matched: term.toLowerCase() !== key ? term : "",
        });
      }
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ results, diet, searched: extraTerms }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Function error: " + (err && err.message ? err.message : String(err)) }),
    };
  }
};
