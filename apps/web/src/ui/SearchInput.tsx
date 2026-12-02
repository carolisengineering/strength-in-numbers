import styles from "./SearchInput.module.css";

export interface SearchInputProps {
  /** Names the box for screen readers; the placeholder is the same words plus "…". */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The caller's own layout (its width or flex), on the same element as the shared look. */
  className?: string;
}

/** A search box that narrows a list (All exercises, the exercise picker, the Hevy markers and pairings). */
export function SearchInput({ label, value, onChange, className }: SearchInputProps) {
  return (
    <input
      type="search"
      className={className ? `${styles.search} ${className}` : styles.search}
      aria-label={label}
      placeholder={`${label}…`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
