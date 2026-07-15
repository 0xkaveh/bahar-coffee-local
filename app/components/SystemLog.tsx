"use client";
import { useState } from "react";
import "./system-log.css";

type Row = Record<string, any>;

const faDateTime = (value: string) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    timeZone: "Asia/Tehran",
  }).format(date);
};

const actionLabel = (action: string) => ({
  create: "افزودن", update: "ویرایش", delete: "حذف", restore: "بازیابی",
  close: "بستن ماه", reopen: "بازکردن ماه",
} as Row)[action] || action || "تغییر";

const tehranDateKey = (value: Date | string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(value));

export default function SystemLog({
  events = [], trash = [], onRestore,
}: {
  events?: Row[];
  trash?: Row[];
  onRestore?: (row: Row) => void;
}) {
  const [query, setQuery] = useState(""),
    [action, setAction] = useState("all"),
    [section, setSection] = useState("all"),
    [actor, setActor] = useState("all"),
    [showTrash, setShowTrash] = useState(false);
  const sections = [...new Set(events.map((row) => row.collectionLabel).filter(Boolean))],
    actors = [...new Set(events.map((row) => row.actorEmail).filter(Boolean))],
    needle = query.trim().toLocaleLowerCase("fa"),
    filtered = [...events].reverse().filter((row) =>
      (action === "all" || row.action === action) &&
      (section === "all" || row.collectionLabel === section) &&
      (actor === "all" || row.actorEmail === actor) &&
      (!needle || [row.summary, row.entityLabel, row.collectionLabel, row.actorEmail,
        ...(row.changes || []).flatMap((change: Row) => [change.label, change.before, change.after])]
        .some((value) => String(value || "").toLocaleLowerCase("fa").includes(needle)))
    ),
    today = tehranDateKey(new Date()),
    todayCount = events.filter((row) => row.timestamp && tehranDateKey(row.timestamp) === today).length,
    editCount = events.filter((row) => row.action === "update").length,
    deleteCount = events.filter((row) => row.action === "delete").length;

  return <div className="system-log-page">
    <section className="log-hero">
      <div><span>تاریخچه غیرقابل‌پاک‌کردن</span><h2>لاگ خوانای سیستم</h2><p>چه کسی، چه زمانی و دقیقاً کدام اطلاعات را تغییر داده است.</p></div>
      <button type="button" onClick={() => setShowTrash((value) => !value)}>{showTrash ? "نمایش رویدادها" : `سطل بازیابی (${trash.length})`}</button>
    </section>
    <div className="log-kpis">
      <article><span>رویداد امروز</span><b>{todayCount.toLocaleString("fa-IR")}</b></article>
      <article><span>کل ویرایش‌ها</span><b>{editCount.toLocaleString("fa-IR")}</b></article>
      <article><span>کل حذف‌ها</span><b>{deleteCount.toLocaleString("fa-IR")}</b></article>
      <article><span>کاربران ثبت‌شده</span><b>{actors.length.toLocaleString("fa-IR")}</b></article>
    </div>
    {showTrash ? <section className="log-trash">
      <div className="log-section-title"><div><h3>سطل بازیابی دائمی</h3><p>حذف‌ها اینجا می‌مانند و با بازیابی، یک رویداد جدید در لاگ ساخته می‌شود.</p></div></div>
      {trash.length ? [...trash].reverse().map((row) => <article key={row.id}>
        <div><b>{row.entityLabel || "رکورد حذف‌شده"}</b><span>{row.collection} · {faDateTime(row.deletedAt)}</span><small>حذف توسط {row.deletedBy || "سیستم"}</small></div>
        <button type="button" onClick={() => onRestore?.(row)}>بازیابی</button>
      </article>) : <div className="log-empty">سطل بازیابی خالی است.</div>}
    </section> : <>
      <section className="log-filters" aria-label="فیلتر لاگ">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جست‌وجو در شرح، شخص یا تغییرات…" />
        <select value={action} onChange={(event) => setAction(event.target.value)}><option value="all">همه عملیات</option><option value="create">افزودن</option><option value="update">ویرایش</option><option value="delete">حذف</option><option value="restore">بازیابی</option><option value="close">بستن ماه</option><option value="reopen">بازکردن ماه</option></select>
        <select value={section} onChange={(event) => setSection(event.target.value)}><option value="all">همه بخش‌ها</option>{sections.map((value) => <option key={value}>{value}</option>)}</select>
        <select value={actor} onChange={(event) => setActor(event.target.value)}><option value="all">همه کاربران</option>{actors.map((value) => <option key={value}>{value}</option>)}</select>
      </section>
      <section className="log-timeline">
        {filtered.length ? filtered.map((row) => <article className={`log-event action-${row.action}`} key={row.id}>
          <div className="log-event-meta"><span>{actionLabel(row.action)}</span><b>{row.collectionLabel || row.collection}</b><time>{faDateTime(row.timestamp)}</time></div>
          <div className="log-event-body"><h3>{row.summary}</h3><p>{row.actorEmail || "سیستم"}</p>
            {!!row.changes?.length && <div className="log-changes">{row.changes.map((change: Row, index: number) => <div key={`${change.field}-${index}`}><b>{change.label}</b><span>{change.before}</span><i>←</i><strong>{change.after}</strong></div>)}</div>}
          </div>
        </article>) : <div className="log-empty">رویدادی مطابق این فیلتر پیدا نشد.</div>}
      </section>
    </>}
  </div>;
}
