import { themeLabel, type ThemePick } from "../theme";

interface Props {
  theme: ThemePick;
  onCycle: () => void;
}

/** Round 42px button in the brand style. Cycles Dark → Light → Match This Device. */
export default function ThemeButton({ theme, onCycle }: Props) {
  return (
    <button
      type="button"
      className="round-btn"
      onClick={onCycle}
      title={themeLabel(theme)}
      aria-label={themeLabel(theme)}
    >
      {theme === "dark" ? "☾" : theme === "light" ? "☀" : "◐"}
    </button>
  );
}
