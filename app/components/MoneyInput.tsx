"use client";

import { useId, useState } from "react";
import { formatTomanNumber, parseTomanInput } from "../lib/currency.mjs";

export const parseLocalizedNumber = parseTomanInput;

const formatValue = (value: number | null | undefined, fractionDigits: number) =>
  value == null || !Number.isFinite(value)
    ? ""
    : formatTomanNumber(value + fractionDigits * 0);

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
  unit = "تومان",
  example = "78.000.000",
  placeholder,
  maxFractionDigits = 0,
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
