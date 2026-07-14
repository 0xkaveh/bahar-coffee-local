const MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const STALE_AFTER_DAYS = 7;

export const PRICE_SOURCE_DIRECTORY = Object.freeze([
  {
    id: "mooud-telegram",
    name: "موعود کافی",
    sourceStatus: "active",
    kind: "telegram",
    url: "https://t.me/s/mooudcoffee",
    publicLink: "https://t.me/mooudcoffee",
    handle: "@mooudcoffee",
    contactName: "عابدین مرادی",
    phones: ["09903019297", "09185007505"],
  },
  {
    id: "velvo-telegram",
    name: "قهوه وِلوو",
    sourceStatus: "active",
    kind: "telegram",
    url: "https://t.me/s/velvo_coffee",
    publicLink: "https://t.me/velvo_coffee",
    handle: "@velvo_coffee",
    phones: ["09369960158"],
  },
  {
    id: "cafe-pakhsh",
    name: "کافه پخش",
    sourceStatus: "active",
    kind: "woocommerce",
    url: "https://cafe-pakhsh.com/product-category/green-coffee-beans/",
    publicLink: "https://cafe-pakhsh.com/product-category/green-coffee-beans/",
    handle: "@jeddi_sadegh",
    phones: ["09125656124", "02125917170"],
  },
  {
    id: "tejaratkhane-arad",
    name: "تجارتخانه / آراد",
    sourceStatus: "candidate/contact-only",
    kind: "directory",
    url: "https://tejaratkhane.com/price-list/tag/danh-khoh",
    publicLink: "https://tejaratkhane.com/consultant/799",
    contactName: "علیرضا جوادی",
    handle: "",
    phones: ["09133346484"],
  },
  {
    id: "arman-tejarat-amin",
    name: "آرمان تجارت امین",
    sourceStatus: "contact-only",
    kind: "directory",
    url: "https://armantejaratamin.com/green-coffee-beans/",
    publicLink: "https://armantejaratamin.com/green-coffee-beans/",
    handle: "",
    phones: ["02632713347", "09121122584", "09351122584"],
  },
]);

const ACTIVE_SOURCES = PRICE_SOURCE_DIRECTORY.filter(
  (source) => source.sourceStatus === "active",
);
const ALLOWED_HOSTS = new Set(["t.me", "cafe-pakhsh.com", "www.cafe-pakhsh.com"]);

const monitorError = (code) => Object.assign(new Error(code), { code });

const assertAllowedUrl = (value) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw monitorError("INVALID_URL");
  }
  if (url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname.toLowerCase()))
    throw monitorError("URL_NOT_ALLOWED");
  return url;
};

export async function fetchTextStrict(
  inputUrl,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = MAX_BYTES,
  } = {},
) {
  if (typeof fetchImpl !== "function") throw monitorError("FETCH_UNAVAILABLE");
  let current = assertAllowedUrl(inputUrl);
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let redirect = 0; redirect <= 3; redirect += 1) {
      let response;
      try {
        response = await fetchImpl(current, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8",
            "user-agent": "BaharCoffee-Local/0.1 price-monitor",
          },
        });
      } catch (error) {
        if (controller.signal.aborted || error?.name === "AbortError")
          throw monitorError("FETCH_TIMEOUT");
        throw monitorError("FETCH_FAILED");
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location || redirect === 3) throw monitorError("REDIRECT_REJECTED");
        current = assertAllowedUrl(new URL(location, current).href);
        continue;
      }
      if (!response.ok) throw monitorError(`HTTP_${response.status}`);
      const contentType = response.headers.get("content-type") || "";
      if (
        contentType &&
        !contentType.includes("text/html") &&
        !contentType.includes("text/plain") &&
        !contentType.includes("application/xhtml+xml")
      )
        throw monitorError("UNSUPPORTED_CONTENT_TYPE");
      const announced = Number(response.headers.get("content-length"));
      if (Number.isFinite(announced) && announced > maxBytes)
        throw monitorError("RESPONSE_TOO_LARGE");
      if (!response.body) return { text: "", finalUrl: current.href };
      const reader = response.body.getReader(),
        decoder = new TextDecoder(),
        chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw monitorError("RESPONSE_TOO_LARGE");
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return { text: chunks.join(""), finalUrl: current.href };
    }
    throw monitorError("REDIRECT_REJECTED");
  } finally {
    clearTimeout(timer);
  }
}

const toLatinDigits = (value) =>
  String(value || "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));

const decodeEntities = (value) =>
  String(value || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(nbsp|amp|quot|apos|lt|gt);/gi, (entity, name) =>
      ({ nbsp: " ", amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" })[
        name.toLowerCase()
      ] || entity,
    );

const htmlToText = (html) =>
  decodeEntities(
    String(html || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\r/g, "")
    .replace(/[\t\u00a0 ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();

const canonicalBeanName = (rawName) => {
  const value = String(rawName || "").replace(/ي/g, "ی").replace(/ك/g, "ک");
  if (/(?:چری|cherry)/i.test(value)) {
    const grade = /(?:تریپل\s*ای|AAA)/i.test(value)
      ? "AAA"
      : /(?:دبل\s*ای|AA)/i.test(value)
        ? "AA"
        : /\bAB\b/i.test(value)
          ? "AB"
          : "";
    return `Cherry${grade ? ` ${grade}` : ""}`;
  }
  if (/(?:پی\s*بی|P\s*B)/i.test(value)) {
    const origin = /هند/i.test(value) ? " هند" : "",
      grade = /(?:دبل\s*ای|AA)/i.test(value) ? " AA" : "";
    return `PB${origin}${grade}`;
  }
  const aliases = [
    [/ویتنام\s*دارک/i, "روبوستا ویتنام دارک"],
    [/ویتنام/i, "روبوستا ویتنام"],
    [/اندونزی.*(?:ای\s*پی\s*(?:1|وان)|AP\s*1)/i, "روبوستا اندونزی AP1"],
    [/اندونزی.*(?:ای\s*کی|E\s*K)/i, "روبوستا اندونزی EK"],
    [/اندونزی/i, "روبوستا اندونزی"],
    [/اوگاندا/i, "روبوستا اوگاندا"],
    [/برزیل.*ریو/i, "عربیکا برزیل ریو"],
    [/برزیل.*سانتوس/i, "عربیکا برزیل سانتوس"],
    [/(?:سرادو|cerrado)/i, "عربیکا برزیل سرادو"],
    [/برزیل.*ربوستا/i, "روبوستا برزیل"],
    [/سوماترا/i, "سوماترا"],
    [/تانزانیا/i, "عربیکا تانزانیا"],
    [/کنیا.*ام\s*اچ/i, "کنیا MH"],
    [/کنیا/i, "عربیکا کنیا"],
    [/کلمبیا/i, "عربیکا کلمبیا"],
    [/اتیوپی.*گوجی/i, "عربیکا اتیوپی گوجی"],
    [/اتیوپی.*لکمپتی/i, "عربیکا اتیوپی لکمپتی"],
    [/اتیوپی.*لیمو/i, "عربیکا اتیوپی لیمو"],
    [/پلنتیشن/i, "عربیکا هند Plantation"],
  ];
  return aliases.find(([pattern]) => pattern.test(value))?.[1] || null;
};

const gradeFromRawName = (rawName) => {
  const value = String(rawName || "");
  if (/(?:تریپل\s*ای|AAA)/i.test(value)) return "AAA";
  if (/(?:دبل\s*ای|AA)/i.test(value)) return "AA";
  if (/اندونزی.*(?:ای\s*پی\s*(?:1|وان)|AP\s*1)/i.test(value)) return "AP1";
  if (/اندونزی.*(?:ای\s*کی|E\s*K)/i.test(value)) return "EK";
  if (/(?:پی\s*بی|P\s*B)/i.test(value)) return "PB";
  return "";
};

const quoteId = (sourceId, bean, observedDay) =>
  `${sourceId}|${bean}|${observedDay}`;

const staleAt = (observedAt, fetchedAt) => {
  if (!observedAt) return null;
  const age = new Date(fetchedAt).getTime() - new Date(observedAt).getTime();
  return Number.isFinite(age) ? age > STALE_AFTER_DAYS * 86_400_000 : null;
};

const telegramMessages = (html) => {
  const marker = /<div class="tgme_widget_message text_not_supported_wrap js-widget_message"/g,
    starts = [...String(html || "").matchAll(marker)].map((match) => match.index),
    messages = [];
  for (let index = 0; index < starts.length; index += 1) {
    const chunk = String(html).slice(starts[index], starts[index + 1]),
      post = chunk.match(/data-post="([^"]+)"/i)?.[1],
      observedAt = chunk.match(/<time\b[^>]*datetime="([^"]+)"/i)?.[1],
      textHtml = chunk.match(
        /class="[^"]*tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
      )?.[1];
    if (post && textHtml) messages.push({ post, observedAt, text: htmlToText(textHtml) });
  }
  return messages;
};

const telegramBeanRows = (text, sourceId) => {
  const normalized = toLatinDigits(text).replace(/ي/g, "ی").replace(/ك/g, "ک");
  if (sourceId === "mooud-telegram" && !/دان\s*سبز/.test(normalized)) return [];
  if (
    sourceId === "velvo-telegram" &&
    (!/دان\s*سبز/.test(normalized) ||
      /رست\s*تمامی\s*دان|مدیوم|دارک|میکس/.test(normalized))
  )
    return [];
  let section = normalized;
  if (sourceId === "mooud-telegram") section = section.slice(section.search(/دان\s*سبز/));
  if (sourceId === "velvo-telegram") section = section.slice(section.search(/دان\s*سبز/));
  const stop =
    sourceId === "mooud-telegram"
      ? section.search(/\n\s*پودریجات/i)
      : section.search(/\n\s*.*میکس\s*(?:های|ها)/i);
  if (stop >= 0) section = section.slice(0, stop);
  const rows = new Map();
  for (const line of section.split("\n")) {
    const match = line.trim().match(/([0-9][0-9,.٬،]*)\s*(?:تومان)?\s*$/);
    if (!match) continue;
    const rawNumber = Number(match[1].replace(/\D/g, "")),
      rawName = line.slice(0, match.index).trim(),
      bean = canonicalBeanName(rawName);
    if (!bean || !(rawNumber >= 100 && rawNumber <= 99_999)) continue;
    rows.set(bean, { bean, rawName, rawNumber });
  }
  return [...rows.values()];
};

export function parseTelegramPricePage(html, source, fetchedAt = new Date().toISOString()) {
  const messages = telegramMessages(html);
  for (const message of [...messages].reverse()) {
    const rows = telegramBeanRows(message.text, source.id);
    if (rows.length < 3) continue;
    const observedDay = String(message.observedAt || fetchedAt).slice(0, 10);
    return rows.map((row) => ({
      id: quoteId(source.id, row.bean, observedDay),
      sourceId: source.id,
      sourceName: source.name,
      bean: row.bean,
      rawName: row.rawName,
      grade: gradeFromRawName(row.rawName),
      rawPrice: row.rawNumber,
      priceTomanPerKg: row.rawNumber * 1_000,
      unit: "تومان/کیلو (تبدیل‌شده از منبع)",
      unitUnconfirmed: true,
      confidence: "review",
      observedAt: message.observedAt || null,
      observedDay,
      fetchedAt,
      stale: staleAt(message.observedAt, fetchedAt),
      sourceDateAvailable: Boolean(message.observedAt),
      link: `https://t.me/${message.post}`,
      status: "ok",
      stage: "green",
    }));
  }
  return [];
}

export function parseCafePakhshPage(html, source, fetchedAt = new Date().toISOString()) {
  const titlePattern = /<h2\b[^>]*class="[^"]*(?:rbt-wc-product-title|woocommerce-loop-product__title)[^"]*"[^>]*>[\s\S]*?<\/h2>/gi,
    titles = [...String(html || "").matchAll(titlePattern)],
    rows = [];
  for (let index = 0; index < titles.length; index += 1) {
    const titleMatch = titles[index],
      titleHtml = titleMatch[0],
      rawName = htmlToText(titleHtml),
      bean = canonicalBeanName(rawName);
    if (!bean) continue;
    const segment = String(html).slice(
        titleMatch.index,
        titles[index + 1]?.index ?? Math.min(String(html).length, titleMatch.index + 8_000),
      ),
      priceHtml = segment.match(
        /woocommerce-Price-amount[^>]*>\s*<bdi[^>]*>([\s\S]*?)<\/bdi>/i,
      )?.[1],
      price = Number(toLatinDigits(htmlToText(priceHtml)).replace(/\D/g, ""));
    if (!(price > 10_000)) continue;
    const link = titleHtml.match(/href="(https:[^"]+)"/i)?.[1] || source.publicLink,
      observedDay = fetchedAt.slice(0, 10);
    rows.push({
      id: quoteId(source.id, bean, observedDay),
      sourceId: source.id,
      sourceName: source.name,
      bean,
      rawName,
      grade: gradeFromRawName(rawName),
      rawPrice: price,
      priceTomanPerKg: price,
      unit: "تومان (وزن بسته نامشخص)",
      unitUnconfirmed: true,
      confidence: "review",
      observedAt: null,
      observedDay,
      fetchedAt,
      stale: null,
      sourceDateAvailable: false,
      link,
      status: "ok",
      stage: "green",
    });
  }
  return rows;
}

const parserFor = (source) =>
  source.kind === "telegram" ? parseTelegramPricePage : parseCafePakhshPage;

export async function syncPublicPriceSources({
  fetchImpl = globalThis.fetch,
  now = new Date(),
} = {}) {
  const fetchedAt = new Date(now).toISOString(),
    results = await Promise.all(
      ACTIVE_SOURCES.map(async (source) => {
        try {
          const { text } = await fetchTextStrict(source.url, { fetchImpl }),
            quotes = parserFor(source)(text, source, fetchedAt);
          if (!quotes.length) throw monitorError("NO_QUOTES_FOUND");
          return { sourceId: source.id, status: "ok", count: quotes.length, quotes };
        } catch (error) {
          return {
            sourceId: source.id,
            status: "error",
            count: 0,
            error: error?.code || "FETCH_FAILED",
            quotes: [],
          };
        }
      }),
    );
  return {
    fetchedAt,
    sources: PRICE_SOURCE_DIRECTORY.map((source) => ({ ...source })),
    quotes: results.flatMap((result) => result.quotes),
    results: results.map((result) => ({
      sourceId: result.sourceId,
      status: result.status,
      count: result.count,
      ...(result.error ? { error: result.error } : {}),
    })),
  };
}
