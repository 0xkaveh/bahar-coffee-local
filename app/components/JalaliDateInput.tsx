"use client";

import {
  isValidJalaaliDate,
  jalaaliMonthLength,
  toGregorian,
  toJalaali,
} from "jalaali-js";
import { useEffect, useId, useMemo, useRef, useState } from "react";

const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
const monthNames = [
  "فروردین",
  "اردیبهشت",
  "خرداد",
  "تیر",
  "مرداد",
  "شهریور",
  "مهر",
  "آبان",
  "آذر",
  "دی",
  "بهمن",
  "اسفند",
];
const weekDays = ["ش", "ی", "د", "س", "چ", "پ", "ج"];

const latin = (value: string) =>
  value
    .replace(/[۰-۹]/g, (digit) => String(persianDigits.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
const faNumber = (value: number) =>
  String(value).replace(/\d/g, (digit) => persianDigits[Number(digit)]);
const pad = (value: number) => String(value).padStart(2, "0");
const localIsoDate = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

export const toFaDate = (iso: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || "";
  const [year, month, day] = iso.split("-").map(Number);
  const date = toJalaali(year, month, day);
  return `${date.jy}/${pad(date.jm)}/${pad(date.jd)}`.replace(
    /\d/g,
    (digit) => persianDigits[Number(digit)],
  );
};

const parseJalali = (raw: string) => {
  const parts = latin(raw.trim().replace(/[-.]/g, "/"))
    .split("/")
    .map(Number);
  if (
    parts.length !== 3 ||
    !isValidJalaaliDate(parts[0], parts[1], parts[2])
  )
    return null;
  const date = toGregorian(parts[0], parts[1], parts[2]);
  return {
    iso: `${date.gy}-${pad(date.gm)}-${pad(date.gd)}`,
    jy: parts[0],
    jm: parts[1],
    jd: parts[2],
  };
};

type JalaliDateInputProps = {
  value: string;
  onChange: (iso: string) => void;
  label: string;
  required?: boolean;
  min?: string;
  max?: string;
  id?: string;
  disabled?: boolean;
};

export default function JalaliDateInput({
  value,
  onChange,
  label,
  required = true,
  min,
  max,
  id,
  disabled = false,
}: JalaliDateInputProps) {
  const generatedId = useId();
  const inputId = id || `jalali-${generatedId}`;
  const errorId = `${inputId}-error`;
  const rootRef = useRef<HTMLLabelElement>(null);
  const [draft, setDraft] = useState(() => toFaDate(value));
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const initialJalali = useMemo(() => {
    const source = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : localIsoDate(),
      [year, month, day] = source.split("-").map(Number);
    return toJalaali(year, month, day);
  }, [value]);
  const [visibleMonth, setVisibleMonth] = useState({
    jy: initialJalali.jy,
    jm: initialJalali.jm,
  });

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        document.getElementById(inputId)?.focus();
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [inputId, open]);

  const selectIso = (iso: string) => {
    if ((min && iso < min) || (max && iso > max)) {
      setError("تاریخ انتخاب‌شده خارج از بازه مجاز است.");
      return;
    }
    onChange(iso);
    setDraft(toFaDate(iso));
    setError("");
    setOpen(false);
  };

  const validateDraft = () => {
    if (!draft.trim()) {
      onChange("");
      setError(required ? "انتخاب تاریخ الزامی است." : "");
      return false;
    }
    const parsed = parseJalali(draft);
    if (!parsed) {
      setError("تاریخ شمسی معتبر نیست؛ نمونه: ۱۴۰۵/۰۴/۲۱");
      return false;
    }
    selectIso(parsed.iso);
    setVisibleMonth({ jy: parsed.jy, jm: parsed.jm });
    return true;
  };

  const moveMonth = (offset: number) => {
    setVisibleMonth((current) => {
      const absolute = current.jy * 12 + current.jm - 1 + offset;
      return { jy: Math.floor(absolute / 12), jm: (absolute % 12) + 1 };
    });
  };

  const firstGregorian = toGregorian(visibleMonth.jy, visibleMonth.jm, 1);
  const firstWeekDay =
    (new Date(firstGregorian.gy, firstGregorian.gm - 1, firstGregorian.gd).getDay() +
      1) %
    7;
  const monthLength = jalaaliMonthLength(visibleMonth.jy, visibleMonth.jm);
  const cells = [
    ...Array.from({ length: firstWeekDay }, () => null),
    ...Array.from({ length: monthLength }, (_, index) => index + 1),
  ];
  const selectedFa = parseJalali(toFaDate(value));
  const todayIso = localIsoDate();

  return (
    <label className="date-field" htmlFor={inputId} ref={rootRef}>
      <span className="field-label">{label}</span>
      <span className="date-input-wrap">
        <input
          id={inputId}
          required={required}
          disabled={disabled}
          inputMode="numeric"
          autoComplete="off"
          placeholder="۱۴۰۵/۰۴/۲۱"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          aria-haspopup="dialog"
          value={focused ? draft : toFaDate(value)}
          onFocus={() => {
            setDraft(toFaDate(value));
            setFocused(true);
          }}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            if (error) setError("");
          }}
          onBlur={(event) => {
            if (!rootRef.current?.contains(event.relatedTarget as Node)) {
              setFocused(false);
              validateDraft();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              validateDraft();
            }
            if (event.key === "ArrowDown" && event.altKey) {
              event.preventDefault();
              setOpen(true);
            }
          }}
        />
        <button
          type="button"
          className="calendar-trigger"
          aria-label={`باز کردن تقویم ${label}`}
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            setVisibleMonth({ jy: initialJalali.jy, jm: initialJalali.jm });
            setOpen((current) => !current);
          }}
        >
          تقویم
        </button>
      </span>
      {error && (
        <small id={errorId} className="field-error" role="alert">
          {error}
        </small>
      )}
      {open && (
        <span
          className="jalali-calendar"
          role="dialog"
          aria-label={`انتخاب ${label}`}
        >
          <span className="calendar-head">
            <button
              type="button"
              aria-label="ماه بعد"
              onClick={() => moveMonth(1)}
            >
              ‹
            </button>
            <strong>
              {monthNames[visibleMonth.jm - 1]} {faNumber(visibleMonth.jy)}
            </strong>
            <button
              type="button"
              aria-label="ماه قبل"
              onClick={() => moveMonth(-1)}
            >
              ›
            </button>
          </span>
          <span className="calendar-grid" role="grid">
            {weekDays.map((day) => (
              <span className="calendar-weekday" role="columnheader" key={day}>
                {day}
              </span>
            ))}
            {cells.map((day, index) => {
              if (!day)
                return <span className="calendar-empty" key={`empty-${index}`} />;
              const gregorian = toGregorian(
                visibleMonth.jy,
                visibleMonth.jm,
                day,
              );
              const iso = `${gregorian.gy}-${pad(gregorian.gm)}-${pad(gregorian.gd)}`;
              const selected =
                selectedFa?.jy === visibleMonth.jy &&
                selectedFa.jm === visibleMonth.jm &&
                selectedFa.jd === day;
              const unavailable = Boolean((min && iso < min) || (max && iso > max));
              return (
                <button
                  type="button"
                  role="gridcell"
                  className={`${selected ? "selected" : ""}${iso === todayIso ? " today" : ""}`}
                  aria-selected={selected}
                  aria-label={`${faNumber(day)} ${monthNames[visibleMonth.jm - 1]} ${faNumber(visibleMonth.jy)}`}
                  disabled={unavailable}
                  key={iso}
                  onClick={() => selectIso(iso)}
                >
                  {faNumber(day)}
                </button>
              );
            })}
          </span>
          <button
            type="button"
            className="calendar-today"
            onClick={() => selectIso(todayIso)}
          >
            امروز
          </button>
        </span>
      )}
    </label>
  );
}
