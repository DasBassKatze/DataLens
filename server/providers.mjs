import { fail, readBytes, safeSourceURL } from "./security.mjs";
const SEARCH_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
export async function searchEvidence(query, env, fetcher = fetch) {
  if (env.WEB_SEARCH_ENABLED !== "true")
    fail(403, "search_disabled", "Веб-поиск отключён администратором");
  if (!env.BRAVE_SEARCH_API_KEY)
    fail(503, "search_not_configured", "Поисковый API не настроен");
  if (query.length > 250)
    fail(400, "query_limit", "Слишком длинный поисковый запрос");
  const url = new URL(SEARCH_ENDPOINT);
  url.searchParams.set("q", query);
  url.searchParams.set("count", "8");
  let response;
  try {
    response = await fetcher(url.href, {
      headers: {
        "X-Subscription-Token": env.BRAVE_SEARCH_API_KEY,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    fail(502, "search_failed", "Поиск не ответил. Повторите позже");
  }
  if (!response.ok)
    fail(502, "search_failed", "Поисковый провайдер отклонил запрос");
  let json;
  try {
    json = JSON.parse(
      new TextDecoder().decode(await readBytes(response, 256 * 1024)),
    );
  } catch {
    fail(
      502,
      "search_invalid",
      "Поисковый провайдер вернул недопустимый ответ",
    );
  }
  if (!Array.isArray(json?.web?.results))
    fail(502, "search_invalid", "Недопустимый формат результатов поиска");
  const seen = new Set();
  return json.web.results
    .flatMap((r) => {
      if (!r || typeof r !== "object") return [];
      const url = safeSourceURL(r.url);
      if (!url || typeof r.description !== "string") return [];
      const domain = new URL(url).hostname.replace(/^www\./, "");
      if (seen.has(domain)) return [];
      seen.add(domain);
      return [
        {
          url,
          domain,
          title: String(r.title || "").slice(0, 200),
          excerpt: r.description.replace(/<[^>]*>/g, "").slice(0, 1600),
        },
      ];
    })
    .slice(0, 8);
}
export function buildConsensus(sources, characteristic, identity) {
  const token = characteristic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    token +
      "[^\\d]{0,25}([0-9]+(?:[.,][0-9]+)?)\\s*(мм|mm|см|cm|кг|kg|г|g|м|m|w|вт)?",
    "i",
  );
  const candidates = [];
  for (const source of sources) {
    if (
      !source.excerpt.toLocaleLowerCase().includes(identity.toLocaleLowerCase())
    )
      continue;
    const match = source.excerpt.match(re);
    if (!match) continue;
    let value = Number(match[1].replace(",", "."));
    const unit = (match[2] || "").toLowerCase();
    const units = {
      mm: ["mm", 1],
      мм: ["mm", 1],
      cm: ["mm", 10],
      см: ["mm", 10],
      kg: ["kg", 1],
      кг: ["kg", 1],
      g: ["kg", 0.001],
      г: ["kg", 0.001],
      m: ["mm", 1000],
      м: ["mm", 1000],
      w: ["W", 1],
      вт: ["W", 1],
    };
    const u = units[unit];
    if (!u) continue;
    value *= u[1];
    if (!Number.isFinite(value) || value < 0) continue;
    candidates.push({
      ...source,
      value: Number(value.toPrecision(12)),
      unit: u[0],
      quote: match[0],
      evidence: "search_excerpt",
    });
  }
  const groups = new Map();
  for (const c of candidates) {
    const key = c.unit + ":" + c.value;
    groups.set(key, [...(groups.get(key) || []), c]);
  }
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length);
  const winner = sorted[0];
  const agreed =
    !!winner &&
    winner.length >= 2 &&
    (!sorted[1] || winner.length > sorted[1].length);
  return {
    status: agreed ? "agreement_in_excerpts" : "needs_review",
    value: agreed ? String(winner[0].value) : null,
    unit: agreed ? winner[0].unit : null,
    sources: candidates,
    warning:
      "Согласие поисковых выдержек не подтверждает независимость каталогов и точную модификацию. Проверьте первоисточники.",
  };
}
