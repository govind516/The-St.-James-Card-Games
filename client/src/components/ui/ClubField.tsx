import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";

/* Shared form primitives used verbatim by Poker and UNO charters. */

interface FieldShellProps {
  label: ReactNode;
  htmlFor?: string;
  wide?: boolean;
  className?: string;
  dataTestId?: string;
  children: ReactNode;
}

function FieldShell({ label, htmlFor, wide, className, dataTestId, children }: FieldShellProps) {
  return (
    <label
      className={`ui-field charter-field${wide ? " ui-field--wide charter-field--wide" : ""}${
        className ? ` ${className}` : ""
      }`}
      data-testid={dataTestId}
      htmlFor={htmlFor}
    >
      <span className="ui-field__label">{label}</span>
      {children}
    </label>
  );
}

export interface ClubInputFieldProps {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  testId?: string;
  fieldTestId?: string;
  placeholder?: string;
  maxLength?: number;
  autoComplete?: string;
  autoCapitalize?: string;
  spellCheck?: boolean;
  wide?: boolean;
  disabled?: boolean;
  inputMode?: "text" | "numeric";
}

export function ClubInputField({
  label,
  value,
  onChange,
  testId,
  fieldTestId,
  placeholder,
  maxLength,
  autoComplete = "off",
  autoCapitalize,
  spellCheck,
  wide,
  disabled,
  inputMode,
}: ClubInputFieldProps) {
  const id = useId();
  return (
    <FieldShell label={label} htmlFor={id} wide={wide} dataTestId={fieldTestId}>
      <input
        id={id}
        className="ui-input charter-input"
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete={autoComplete}
        autoCapitalize={autoCapitalize}
        spellCheck={spellCheck}
        disabled={disabled}
        inputMode={inputMode}
        aria-label={typeof label === "string" ? label : undefined}
      />
    </FieldShell>
  );
}

export interface ClubSelectOption {
  value: string;
  label: string;
}

export interface ClubSelectFieldProps {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: ClubSelectOption[];
  testId?: string;
  fieldTestId?: string;
  disabled?: boolean;
  wide?: boolean;
}

export function ClubSelectField({
  label,
  value,
  onChange,
  options,
  testId,
  fieldTestId,
  disabled,
  wide,
}: ClubSelectFieldProps) {
  const id = useId();
  return (
    <FieldShell label={label} htmlFor={id} wide={wide} dataTestId={fieldTestId}>
      <select
        id={id}
        className="ui-select charter-select"
        data-testid={testId}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={typeof label === "string" ? label : undefined}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export interface ClubToggleFieldProps {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId?: string;
  disabled?: boolean;
  className?: string;
}

export function ClubToggleField({
  label,
  description,
  checked,
  onChange,
  testId,
  disabled,
  className,
}: ClubToggleFieldProps) {
  return (
    <label className={`ui-toggle${disabled ? " ui-toggle--disabled" : ""}${className ? ` ${className}` : ""}`}>
      <input
        type="checkbox"
        className="ui-toggle__input"
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="ui-toggle__box" aria-hidden="true">
        <Check size={12} strokeWidth={2.6} />
      </span>
      <span className="ui-toggle__copy">
        <strong>{label}</strong>
        {description ? <small>{description}</small> : null}
      </span>
    </label>
  );
}
