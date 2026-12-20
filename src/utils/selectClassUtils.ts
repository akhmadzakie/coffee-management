export interface SelectTriggerClassFlags {
  isFullWidth: boolean;
  hasCustomBg: boolean;
  hasCustomBorderWidth: boolean;
  hasCustomBorderColor: boolean;
  hasBorderNone: boolean;
  hasCustomRounded: boolean;
  hasCustomPadding: boolean;
  hasCustomTextSize: boolean;
  hasCustomTextColor: boolean;
  isDarkTrigger: boolean;
}

const TEXT_COLOR_RE =
  /^text-(?:slate|gray|zinc|neutral|stone|red|rose|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|brand|white|black)(?:-[0-9]+)?(?:\/[0-9]+)?$/;

const DARK_TRIGGER_RE =
  /^(?:bg-(?:slate|gray|zinc|neutral|stone)-(?:700|800|900|950)|bg-brand-(?:600|700|800|900|950)|bg-brand-gradient|bg-black|text-white)$/;

const BORDER_WIDTH_RE =
  /^border(?:-(?:0|2|4|8|[xytrbl](?:-(?:0|2|4|8))?))?$/;

const BORDER_COLOR_RE =
  /^border-(?:slate|gray|zinc|neutral|stone|brand|emerald|green|amber|yellow|rose|red|sky|blue|indigo|violet|purple|orange|white|black|transparent)(?:-[0-9]+)?(?:\/[0-9]+)?$/;

/**
 * Menganalisis kelas trigger CustomSelect hanya dari token base (tanpa prefix varian seperti `dark:` / `hover:`)
 * agar `dark:bg-slate-900` atau `dark:text-slate-100` tidak salah terdeteksi sebagai trigger gelap di Light Mode.
 */
export function analyzeSelectTriggerClasses(
  className = "",
  buttonClassName = ""
): SelectTriggerClassFlags {
  const wrapperTokens = className.trim().split(/\s+/).filter(Boolean);
  const allBtnTokens = buttonClassName.trim().split(/\s+/).filter(Boolean);
  const baseTokens = allBtnTokens.filter((t) => !t.includes(":"));

  const isFullWidth =
    wrapperTokens.includes("w-full") || baseTokens.includes("w-full");
  const hasBorderNone = baseTokens.includes("border-none");

  return {
    isFullWidth,
    hasCustomBg: baseTokens.some((t) => t.startsWith("bg-")),
    hasCustomBorderWidth:
      hasBorderNone || baseTokens.some((t) => BORDER_WIDTH_RE.test(t)),
    hasCustomBorderColor: baseTokens.some((t) => BORDER_COLOR_RE.test(t)),
    hasBorderNone,
    hasCustomRounded: baseTokens.some((t) => /^rounded(?:-|$)/.test(t)),
    hasCustomPadding: baseTokens.some((t) => /^p[xytrbl]?-/.test(t)),
    hasCustomTextSize: baseTokens.some((t) =>
      /^text-(?:xs|sm|base|lg|xl|2xl|\[)/.test(t)
    ),
    hasCustomTextColor: baseTokens.some((t) => TEXT_COLOR_RE.test(t)),
    isDarkTrigger: baseTokens.some((t) => DARK_TRIGGER_RE.test(t)),
  };
}
