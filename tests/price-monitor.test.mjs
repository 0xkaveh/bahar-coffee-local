import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeSupplierQuotes,
  sanitizeSupplierQuotes,
} from "../app/lib/finance.mjs";
import {
  PRICE_SOURCE_DIRECTORY,
  fetchTextStrict,
  parseCafePakhshPage,
  parseTelegramPricePage,
  syncPublicPriceSources,
} from "../desktop/price-monitor.mjs";
import { enqueueRecoveringOperation } from "../desktop/operation-queue.mjs";

const mooud = PRICE_SOURCE_DIRECTORY.find((source) => source.id === "mooud-telegram"),
  velvo = PRICE_SOURCE_DIRECTORY.find((source) => source.id === "velvo-telegram"),
  cafePakhsh = PRICE_SOURCE_DIRECTORY.find((source) => source.id === "cafe-pakhsh"),
  telegramMessage = (post, datetime, text) => `
    <div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="${post}">
      <div class="tgme_widget_message_text js-message_text">${text}</div>
      <time datetime="${datetime}"></time>
    </div>`;

test("keeps the queue tail alive after returning a rejected operation to its caller", async () => {
  let tail = Promise.resolve(),
    ranSecond = false;
  const first = enqueueRecoveringOperation(tail, async () => {
    throw new Error("first failed");
  });
  tail = first.tail;
  await assert.rejects(first.operation, /first failed/);
  const second = enqueueRecoveringOperation(tail, async () => {
    ranSecond = true;
    return "ok";
  });
  tail = second.tail;
  assert.equal(await second.operation, "ok");
  await tail;
  assert.equal(ranSecond, true);
});

const mooudFixture = telegramMessage(
  "mooudcoffee/124",
  "2026-06-17T08:51:57+00:00",
  `دان سبز قهوه موعود کافی<br>ویتنام 1,050<br>اوگاندا 1,440<br>پی بی هند 1,290<br>چری 1,450<br>پودریجات<br>گلد هند 2,860`,
);

const velvoFixture = [
  telegramMessage(
    "velvo_coffee/283",
    "2026-06-03T12:16:26+00:00",
    `لیست قیمت دان سبز ۱۴۰۵/۰۳/۱۳<br>ویتنام ۱۱۲۰<br>اوگاندا ۱۴۵۰<br>پی بی ۱۳۴۰<br>اندونزی ای پی وان ۱۴۶۰<br>برزیل ریو ۱۹۵۰`,
  ),
  telegramMessage(
    "velvo_coffee/295",
    "2026-07-11T17:55:01+00:00",
    `تک دان های ربوستا<br>ویتنام ۱۳۵۰<br>اوگاندا ۱۸۴۵<br>چری دبل ای ۱۸۴۵<br>پی بی ۱۶۰۰<br>میکس های بازاری<br>رست تمامی دان‌ها مدیوم و شکلاتی`,
  ),
  telegramMessage(
    "velvo_coffee/296",
    "2026-07-11T17:55:18+00:00",
    `لیست قیمت قهوه فوری و پودری<br>گلد هند ۲۷۹۰<br>کلاسیک ۲۲۰۰`,
  ),
].join("\n");

const cafeFixture = `
  <h2 class="rbt-wc-product-title"><a href="https://cafe-pakhsh.com/product/vietnam/">دان سبز ربوستا ویتنام</a></h2>
  <span class="price"><span class="woocommerce-Price-amount amount"><bdi>470,000&nbsp;<span>تومان</span></bdi></span></span>
  <h2 class="rbt-wc-product-title"><a href="https://cafe-pakhsh.com/product/uganda/">دان سبز ربوستا اوگاندا AA</a></h2>
  <span class="price"><span class="woocommerce-Price-amount amount"><bdi>555,000&nbsp;<span>تومان</span></bdi></span></span>
  <h2 class="rbt-wc-product-title"><a href="https://cafe-pakhsh.com/product/cherry/">دان سبز ربوستا چری AA</a></h2>
  <span class="price"><span class="woocommerce-Price-amount amount"><bdi>565,000&nbsp;<span>تومان</span></bdi></span></span>`;

test("parses the latest relevant Mooud Telegram price list and applies the x1000 assumption", () => {
  const rows = parseTelegramPricePage(
    mooudFixture,
    mooud,
    "2026-07-12T10:00:00.000Z",
  );
  assert.equal(rows.length, 4);
  const vietnam = rows.find((row) => row.bean === "روبوستا ویتنام");
  assert.equal(vietnam.priceTomanPerKg, 1_050_000);
  assert.equal(vietnam.unitUnconfirmed, true);
  assert.equal(vietnam.observedAt, "2026-06-17T08:51:57+00:00");
  assert.equal(vietnam.stale, true);
  assert.equal(vietnam.link, "https://t.me/mooudcoffee/124");
});

test("rejects newer roasted posts and parses Velvo's explicit green-bean list", () => {
  const rows = parseTelegramPricePage(
    velvoFixture,
    velvo,
    "2026-07-12T10:00:00.000Z",
  );
  assert.equal(rows.length, 5);
  assert.equal(
    rows.find((row) => row.bean === "PB").priceTomanPerKg,
    1_340_000,
  );
  assert.equal(
    rows.find((row) => row.bean === "روبوستا اندونزی AP1").priceTomanPerKg,
    1_460_000,
  );
  assert.ok(rows.every((row) => row.link.endsWith("/283")));
  assert.ok(rows.every((row) => row.stage === "green"));
  assert.deepEqual(
    parseTelegramPricePage(
      telegramMessage(
        "velvo_coffee/295",
        "2026-07-11T17:55:01+00:00",
        `تک دان های ربوستا<br>ویتنام ۱۳۵۰<br>اوگاندا ۱۸۴۵<br>پی بی ۱۶۰۰<br>رست تمامی دان‌ها مدیوم`,
      ),
      velvo,
      "2026-07-12T10:00:00.000Z",
    ),
    [],
  );
});

test("parses nearby WooCommerce prices while keeping source date unknown", () => {
  const rows = parseCafePakhshPage(
    cafeFixture,
    cafePakhsh,
    "2026-07-12T10:00:00.000Z",
  );
  assert.equal(rows.length, 3);
  const uganda = rows.find((row) => row.bean === "روبوستا اوگاندا");
  assert.equal(uganda.priceTomanPerKg, 555_000);
  assert.equal(uganda.observedAt, null);
  assert.equal(uganda.stale, null);
  assert.equal(uganda.confidence, "review");
  assert.equal(uganda.unitUnconfirmed, true);
  const cherry = rows.find((row) => row.bean === "Cherry AA");
  assert.equal(cherry.grade, "AA");
  assert.match(cherry.rawName, /چری AA/);
});

test("enforces HTTPS allowlisting and the two-megabyte response ceiling", async () => {
  await assert.rejects(
    fetchTextStrict("http://t.me/s/mooudcoffee", {
      fetchImpl: async () => new Response("never"),
    }),
    (error) => error.code === "URL_NOT_ALLOWED",
  );
  await assert.rejects(
    fetchTextStrict("https://example.com/prices", {
      fetchImpl: async () => new Response("never"),
    }),
    (error) => error.code === "URL_NOT_ALLOWED",
  );
  await assert.rejects(
    fetchTextStrict("https://t.me/s/mooudcoffee", {
      fetchImpl: async () =>
        new Response("x", {
          headers: {
            "content-type": "text/html",
            "content-length": String(2 * 1024 * 1024 + 1),
          },
        }),
    }),
    (error) => error.code === "RESPONSE_TOO_LARGE",
  );
});

test("keeps per-source failures isolated during a sync", async () => {
  const result = await syncPublicPriceSources({
    now: new Date("2026-07-12T10:00:00.000Z"),
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes("velvo_coffee")) throw new Error("offline");
      return new Response(value.includes("cafe-pakhsh") ? cafeFixture : mooudFixture, {
        headers: { "content-type": "text/html" },
      });
    },
  });
  assert.equal(result.results.find((row) => row.sourceId === "velvo-telegram").status, "error");
  assert.equal(result.results.filter((row) => row.status === "ok").length, 2);
  assert.ok(result.quotes.some((row) => row.sourceId === "mooud-telegram"));
  assert.ok(result.quotes.some((row) => row.sourceId === "cafe-pakhsh"));
});

test("deduplicates source/bean/day, retains 180 days, and flags a >25% median outlier", () => {
  const base = {
      bean: "روبوستا ویتنام",
      observedAt: "2026-07-11T10:00:00.000Z",
      observedDay: "2026-07-11",
      fetchedAt: "2026-07-12T10:00:00.000Z",
    },
    rows = mergeSupplierQuotes(
      [
        { ...base, sourceId: "a", priceTomanPerKg: 900_000 },
        {
          ...base,
          sourceId: "velvo-telegram",
          link: "https://t.me/velvo_coffee/295",
          priceTomanPerKg: 1_350_000,
        },
        {
          ...base,
          sourceId: "expired",
          observedAt: "2025-01-01T00:00:00.000Z",
          observedDay: "2025-01-01",
          priceTomanPerKg: 1,
        },
      ],
      [
        { ...base, sourceId: "a", priceTomanPerKg: 1_000_000 },
        { ...base, sourceId: "b", priceTomanPerKg: 1_100_000 },
        { ...base, sourceId: "c", priceTomanPerKg: 2_000_000 },
      ],
      { nowIso: "2026-07-12T10:00:00.000Z", retentionDays: 180 },
    );
  assert.equal(rows.length, 3);
  assert.equal(rows.some((row) => row.sourceId === "velvo-telegram"), false);
  assert.equal(rows.find((row) => row.sourceId === "a").priceTomanPerKg, 1_000_000);
  assert.equal(rows.find((row) => row.sourceId === "c").medianTomanPerKg, 1_100_000);
  assert.equal(rows.find((row) => row.sourceId === "c").status, "needs_inquiry");
  assert.equal(rows.find((row) => row.sourceId === "c").outlier, true);
});

test("purges legacy Velvo roasted observations during migration and merge", () => {
  const rows = sanitizeSupplierQuotes([
    {
      sourceId: "velvo-telegram",
      link: "https://t.me/velvo_coffee/295",
      bean: "روبوستا ویتنام",
    },
    {
      sourceId: "velvo-telegram",
      link: "https://t.me/velvo_coffee/283",
      bean: "روبوستا ویتنام",
      stage: "green",
    },
    { sourceId: "mooud-telegram", bean: "روبوستا ویتنام" },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows.some((row) => row.link?.endsWith("/295")), false);
});

test("excludes stale and unit-unconfirmed quotes from the median but marks them for review", () => {
  const base = {
      bean: "PB",
      observedAt: "2026-07-11T10:00:00.000Z",
      observedDay: "2026-07-11",
      fetchedAt: "2026-07-12T10:00:00.000Z",
    },
    rows = mergeSupplierQuotes(
      [],
      [
        { ...base, sourceId: "confirmed-a", priceTomanPerKg: 1_000_000 },
        { ...base, sourceId: "confirmed-b", priceTomanPerKg: 1_100_000 },
        {
          ...base,
          sourceId: "uncertain",
          priceTomanPerKg: 5_000_000,
          unitUnconfirmed: true,
        },
        {
          ...base,
          sourceId: "stale",
          observedAt: "2026-01-20T10:00:00.000Z",
          observedDay: "2026-01-20",
          priceTomanPerKg: 9_000_000,
        },
      ],
      { nowIso: "2026-07-12T10:00:00.000Z", retentionDays: 180 },
    );
  assert.ok(rows.every((row) => row.medianTomanPerKg === 1_050_000));
  assert.equal(rows.find((row) => row.sourceId === "uncertain").status, "needs_inquiry");
  assert.equal(rows.find((row) => row.sourceId === "stale").status, "needs_inquiry");
});

test("separates median groups by stage, bean, and grade", () => {
  const base = {
      bean: "روبوستا اوگاندا",
      stage: "green",
      observedAt: "2026-07-11T10:00:00.000Z",
      observedDay: "2026-07-11",
      fetchedAt: "2026-07-12T10:00:00.000Z",
    },
    rows = mergeSupplierQuotes(
      [],
      [
        { ...base, sourceId: "generic-a", priceTomanPerKg: 1_000_000 },
        { ...base, sourceId: "generic-b", priceTomanPerKg: 1_100_000 },
        { ...base, sourceId: "aa-a", grade: "AA", priceTomanPerKg: 2_000_000 },
        { ...base, sourceId: "aa-b", grade: "AA", priceTomanPerKg: 2_200_000 },
      ],
      { nowIso: "2026-07-12T10:00:00.000Z" },
    );
  assert.equal(rows.find((row) => row.sourceId === "generic-a").medianTomanPerKg, 1_050_000);
  assert.equal(rows.find((row) => row.sourceId === "aa-a").medianTomanPerKg, 2_100_000);
});
