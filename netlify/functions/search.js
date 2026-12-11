let synonyms = {};
try {
  synonyms = require('./synonyms.js');
} catch (e) {
  synonyms = {};
}

const API = ['https:', '', 'https://themealdb.com', 'api', 'json', 'v1', '1'].join('/');

exports.handler = async function (event) {
  const params = event.queryStringParameters || {};
  const rawQuery = (params.q || '').trim();
  const veganOnly = params.vegan === '1';
  const diet = veganOnly ? 'vegan' : 'vegetarian';

  if (!rawQuery) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Please enter an ingredient or recipe name.' }),
    };
  }

  try {
    const key = rawQuery.toLowerCase();
    const extraTerms = Array.isArray(synonyms[key]) ? synonyms[key] : [];
    const termsToSearch = [rawQuery, ...extraTerms];

    const [vegRes, veganRes] = await Promise.all([
      fetch(`${API}/filter.php?c=Vegetarian`),
      fetch(`${API}/filter.php?c=Vegan`),
    ]);
    const vegData = await vegRes.json();
    const veganData = await veganRes.json();

    const veganIds = new Set((veganData.meals || []).map((m) => m.idMeal));
    const allowedIds = new Set(
      veganOnly
        ? veganIds
        : [...veganIds, ...(vegData.meals || []).map((m) => m.idMeal)]
    );

    const seenIds = new Set();
    const results = [];

    for (const term of termsToSearch) {
      const encoded = encodeURIComponent(term);
      const [byNameRes, byIngRes] = await Promise.all([
        fetch(`${API}/search.php?s=${encoded}`),
        fetch(`${API}/filter.php?i=${encoded}`),
      ]);

      const byName = await byNameRes.json();
      const byIng = await byIngRes.json();

      const candidates = [
        ...(byName.meals || []),
        ...(byIng.meals || []),
      ];

      for (const meal of candidates) {
        if (!allowedIds.has(meal.idMeal) || seenIds.has(meal.idMeal)) continue;
        seenIds.add(meal.idMeal);

        let fullMeal = meal;
        if (!meal.strCategory) {
          const detailRes = await fetch(`${API}/lookup.php?i=${meal.idMeal}`);
          const detailData = await detailRes.json();
          if (detailData.meals && detailData.meals[0]) {
            fullMeal = detailData.meals[0];
          }
        }

        const recipeUrl =
          fullMeal.strSource ||
          fullMeal.strYoutube ||
          ['https:', '', 'https://themealdb.com', 'meal', fullMeal.idMeal].join('/');

        let hostname = 'themealdb.com';
        try {
          hostname = new URL(recipeUrl).hostname.replace(/^www\./, '');
        } catch (e) {}

        results.push({
          title: fullMeal.strMeal,
          url: recipeUrl,
          image: fullMeal.strMealThumb || '',
          source: hostname,
          matched: term.toLowerCase() !== key ? term : '',
        });
      }
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        results,
        diet,
        searched: extraTerms,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Failed to fetch recipes. Please try again.' }),
    };
  }
};
