import { useSyncExternalStore } from "react";
import { enDict } from "./en";
import { enPatterns, setPatternTranslator } from "./patterns";

export type Locale = "zh-CN" | "en";

const STORAGE_KEY = "ai-micro.locale";
const CJK_RE = /[\u4e00-\u9fff]/;

function detectInitialLocale(): Locale {
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "zh-CN" || saved === "en") return saved;
    }
    if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
      return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
    }
  } catch {
    // Ignore storage/navigator access errors in restricted environments.
  }
  return "en";
}

let currentLocale: Locale = detectInitialLocale();
const listeners = new Set<() => void>();

function syncHtmlLang(locale: Locale) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

syncHtmlLang(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale): void {
  if (next === currentLocale) return;
  currentLocale = next;
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, next);
    }
  } catch {
    // Ignore storage quota or private mode errors.
  }
  syncHtmlLang(next);
  for (const listener of listeners) listener();
}

export function toggleLocale(): Locale {
  const next: Locale = currentLocale === "en" ? "zh-CN" : "en";
  setLocale(next);
  return next;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => "en");
}

function translateSegment(segment: string, depth = 0): string {
  if (!CJK_RE.test(segment) || depth > 4) return segment;
  const leading = segment.match(/^\s*/)?.[0] ?? "";
  const trailing = segment.match(/\s*$/)?.[0] ?? "";
  const core = segment.slice(leading.length, segment.length - trailing.length);
  if (!core) return segment;

  const exact = enDict[core];
  if (exact !== undefined) return leading + exact + trailing;

  for (const [re, fn] of enPatterns) {
    const match = core.match(re);
    if (match) {
      const replaced = fn(...match);
      if (replaced !== core && CJK_RE.test(replaced)) {
        const refined = translateInternal(replaced, depth + 1);
        return leading + refined + trailing;
      }
      return leading + replaced + trailing;
    }
  }

  return segment;
}

function translateCompound(text: string, depth = 0): string {
  if (!CJK_RE.test(text) || depth > 4) return text;

  // Split by common UI separators while preserving them
  const sepRe = /(\s*·\s*|\s*—\s*|\s*→\s*|[，。；：、]|,\s+|;\s+)/g;
  if (sepRe.test(text)) {
    const parts = text.split(sepRe);
    let changed = false;
    const mapped = parts.map((part) => {
      if (!part) return part;
      if (part === "，") return ", ";
      if (part === "。") return ".";
      if (part === "；") return "; ";
      if (part === "：") return ": ";
      if (part === "、") return ", ";
      const tPart = translateSegment(part, depth + 1);
      if (tPart !== part) changed = true;
      return tPart;
    });
    if (changed) {
      return mapped.join("").replace(/\s+([.,;:])/g, "$1").trim();
    }
  }

  return text;
}

let activeDepth = 0;
setPatternTranslator((s) => translateInternal(s, activeDepth + 1));

function translateInternal(text: string, depth: number): string {
  const prevDepth = activeDepth;
  activeDepth = depth;
  try {
    if (!text || !CJK_RE.test(text) || depth > 4) return text;
    const direct = translateSegment(text, depth);
    if (direct !== text) return direct;
    return translateCompound(text, depth);
  } finally {
    activeDepth = prevDepth;
  }
}

/**
 * Translate a zh-CN UI string into the target locale (defaults to currentLocale).
 * Pure Latin/numeric strings return immediately in O(1).
 */
export function translateText(text: string, locale: Locale = currentLocale): string {
  if (locale === "zh-CN" || !text || !CJK_RE.test(text)) return text;
  return translateInternal(text, 0);
}

/**
 * Shorthand translator using the active locale.
 */
export function t(zhText: string): string {
  return translateText(zhText, currentLocale);
}
