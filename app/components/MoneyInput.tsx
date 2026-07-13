"use client";

import { useId, useState } from "react";

const latinDigits = (value: string) =>
  value
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));

export const parseLocalizedNumber = (value: string) => {
  const normalized = latinDigits(value)
    .replace(/[٬,\s]/g, "")
    .replace(/٫/g, ".")
    .replace(/[^\d.]/g, "");
  const [integer = "", ...fractions] = normalized.split(".");
  const canonical = fractions.length
    ? `${integer || "0"}.${fractions.join("")}`
    : integer;
  if (!canonical) return null;
  const number = Number(canonical);
  return Number.isFinite(number) ? number : null;
};

const formatValue = (value: number | null | undefined, fractionDigits: number) =>
  value == null || !Number.isFinite(value)
    ? ""
    : new Intl.NumberFormat("fa-IR", {
        useGrouping: true,
        maximumFractionDigits: fractionDigits,
      }).format(value);

type MoneyInputProps = {
  label: string;
  value: number | null | undefined;
  onValueChange: (value: number | null) => void;
  unit?: string;
  example?: string;
  placeholder?: string;
  maxFractionDigits?: number;
  min?: number;
  max?: number;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  name?: string;
  id?: string;
};

export default function MoneyInput({
  label,
  value,
  onValueChange,
  unit = "هزار تومان",
  example = "۱٬۲۵۰",
  placeholder,
  maxFractionDigits = 3,
  min = 0,
  max,
  required = true,
  disabled = false,
  autoFocus = false,
  name,
  id,
}: MoneyInputProps) {
  const generatedId = useId();
  const inputId = id || `money-${generatedId}`;
  const helpId = `${inputId}-help`;
  const [text, setText] = useState(() => formatValue(value, maxFractionDigits));
  const [focused, setFocused] = useState(false);

  const commit = (raw: string) => {
    const parsed = parseLocalizedNumber(raw);
    const next =
      parsed == null
        ? null
        : Math.min(Math.max(parsed, min), max == null ? parsed : max);
    onValueChange(next);
    setText(formatValue(next, maxFractionDigits));
  };

  return (
    <label className="money-field" htmlFor={inputId}>
      <span className="field-label">{label}</span>
      <span className="money-input-wrap">
        <input
          id={inputId}
          name={name}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          dir="ltr"
          required={required}
          disabled={disabled}
          autoFocus={autoFocus}
          placeholder={placeholder || example}
          aria-describedby={helpId}
          value={focused ? text : formatValue(value, maxFractionDigits)}
          onFocus={() => {
            setText(formatValue(value, maxFractionDigits));
            setFocused(true);
          }}
          onBlur={(event) => {
            setFocused(false);
            commit(event.currentTarget.value);
          }}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            setText(raw);
            const parsed = parseLocalizedNumber(raw);
            if (parsed == null) onValueChange(null);
            else if ((max == null || parsed <= max) && parsed >= min)
              onValueChange(parsed);
          }}
        />
        <span className="money-unit" aria-hidden="true">
          {unit}
        </span>
      </span>
      <small id={helpId} className="field-help">
        مثال: {example} {unit}
      </small>
    </label>
  );
}
