import { useEffect, useRef, type ReactNode } from "react";
import { translateText, useLocale, type Locale } from "./index";

const TRANSLATABLE_RE = /[\u4e00-\u9fff，。；：、]/;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "CODE", "PRE"]);
const SKIP_TEXT_TAGS = new Set(["TEXTAREA", "INPUT"]);
const ATTRS = ["title", "aria-label", "aria-description", "placeholder", "alt", "data-bound"] as const;

const originalText = new WeakMap<Text, string>();
const translatedText = new WeakMap<Text, string>();
const originalAttrs = new WeakMap<Element, Map<string, string>>();
const translatedAttrs = new WeakMap<Element, Map<string, string>>();

function isIgnoredForText(node: Node | null): boolean {
  let cur: Node | null = node;
  while (cur) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as Element;
      if (SKIP_TAGS.has(el.tagName) || SKIP_TEXT_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function isIgnoredForAttrs(el: Element): boolean {
  let cur: Node | null = el;
  while (cur) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const e = cur as Element;
      if (SKIP_TAGS.has(e.tagName) || e.hasAttribute("data-i18n-ignore")) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function applySingleTextNode(node: Text, locale: Locale) {
  const val = node.nodeValue ?? "";
  if (translatedText.get(node) !== val) {
    originalText.set(node, val);
  }
  const orig = originalText.get(node) ?? val;

  if (locale === "zh-CN") {
    translatedText.delete(node);
    if (val !== orig) {
      node.nodeValue = orig;
    }
    return;
  }

  if (!TRANSLATABLE_RE.test(orig)) return;
  const translated = translateText(orig, locale);
  if (translated !== orig) {
    translatedText.set(node, translated);
    if (val !== translated) {
      node.nodeValue = translated;
    }
  }
}

/**
 * Translate a contiguous run of sibling Text nodes as one logical string.
 * React splits JSX expressions like `<b>第 {n} 个会话</b>` into multiple
 * adjacent Text nodes (`"第 "`, `"3"`, `" 个会话"`). We keep every Text node
 * in place (never merging/removing nodes React owns), writing the translated
 * string to `run[0]` and `""` to `run[1..]`, while tracking originals so
 * updates from React and toggling back to `zh-CN` work cleanly.
 */
function applyTextRun(run: Text[], locale: Locale) {
  if (run.length === 0) return;
  if (isIgnoredForText(run[0].parentNode)) return;

  if (run.length === 1) {
    applySingleTextNode(run[0], locale);
    return;
  }

  for (const node of run) {
    const val = node.nodeValue ?? "";
    if (translatedText.get(node) !== val) {
      originalText.set(node, val);
    }
  }

  if (locale === "zh-CN") {
    for (const node of run) {
      const orig = originalText.get(node);
      translatedText.delete(node);
      if (orig !== undefined && node.nodeValue !== orig) {
        node.nodeValue = orig;
      }
    }
    return;
  }

  const combined = run.map((n) => originalText.get(n) ?? n.nodeValue ?? "").join("");
  if (!TRANSLATABLE_RE.test(combined)) return;

  const translated = translateText(combined, locale);
  if (translated !== combined) {
    translatedText.set(run[0], translated);
    if (run[0].nodeValue !== translated) {
      run[0].nodeValue = translated;
    }
    for (let i = 1; i < run.length; i++) {
      translatedText.set(run[i], "");
      if (run[i].nodeValue !== "") {
        run[i].nodeValue = "";
      }
    }
    return;
  }

  // Fallback: translate individual nodes in the run if the combined string had no match
  for (const node of run) {
    applySingleTextNode(node, locale);
  }
}

function getTextRunForNode(node: Text): Text[] {
  let start: Node = node;
  while (start.previousSibling && start.previousSibling.nodeType === Node.TEXT_NODE) {
    start = start.previousSibling;
  }
  const run: Text[] = [];
  let cur: Node | null = start;
  while (cur && cur.nodeType === Node.TEXT_NODE) {
    run.push(cur as Text);
    cur = cur.nextSibling;
  }
  return run;
}

function applyDirectTextRuns(el: Element, locale: Locale) {
  if (SKIP_TAGS.has(el.tagName) || SKIP_TEXT_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) return;
  let run: Text[] = [];
  let child = el.firstChild;
  while (child) {
    if (child.nodeType === Node.TEXT_NODE) {
      run.push(child as Text);
    } else {
      if (run.length > 0) {
        applyTextRun(run, locale);
        run = [];
      }
    }
    child = child.nextSibling;
  }
  if (run.length > 0) {
    applyTextRun(run, locale);
  }
}

function applyElementAttrs(el: Element, locale: Locale) {
  if (isIgnoredForAttrs(el)) return;
  let saved = originalAttrs.get(el);
  let applied = translatedAttrs.get(el);

  for (const attr of ATTRS) {
    const val = el.getAttribute(attr);
    if (val === null) {
      saved?.delete(attr);
      applied?.delete(attr);
      continue;
    }

    if (locale === "zh-CN") {
      const orig = saved?.get(attr);
      applied?.delete(attr);
      if (orig !== undefined && val !== orig) {
        el.setAttribute(attr, orig);
      }
      continue;
    }

    // If this attribute already holds our own translated output, leave it alone.
    if (applied?.get(attr) === val) continue;

    if (TRANSLATABLE_RE.test(val)) {
      if (!saved) {
        saved = new Map();
        originalAttrs.set(el, saved);
      }
      saved.set(attr, val);
      const translated = translateText(val, locale);
      if (translated !== val) {
        if (!applied) {
          applied = new Map();
          translatedAttrs.set(el, applied);
        }
        applied.set(attr, translated);
        el.setAttribute(attr, translated);
      }
    } else {
      // Fresh non-CJK value from React (e.g. user-renamed English layer): clear stale cache.
      saved?.delete(attr);
      applied?.delete(attr);
    }
  }
}

function walkSubtree(root: Node, locale: Locale) {
  if (root.nodeType === Node.TEXT_NODE) {
    applyTextRun(getTextRunForNode(root as Text), locale);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;

  const el = root as Element;
  if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) return;
  applyElementAttrs(el, locale);
  applyDirectTextRuns(el, locale);

  const doc = el.ownerDocument ?? document;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  let cur: Node | null = walker.nextNode();
  while (cur) {
    const childEl = cur as Element;
    if (!SKIP_TAGS.has(childEl.tagName) && !childEl.hasAttribute("data-i18n-ignore")) {
      applyElementAttrs(childEl, locale);
      applyDirectTextRuns(childEl, locale);
    }
    cur = walker.nextNode();
  }
}

export function LocaleBridge({ children, extraRoots }: { children: ReactNode; extraRoots?: Node[] }) {
  const locale = useLocale();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useEffect(() => {
    const primary = document.body ?? document.getElementById("root");
    const roots: Node[] = [];
    if (primary) roots.push(primary);
    if (extraRoots) {
      for (const r of extraRoots) {
        if (r && !roots.includes(r)) roots.push(r);
      }
    }
    if (roots.length === 0) return;

    let applying = false;
    const run = (target: Node) => {
      if (applying) return;
      applying = true;
      try {
        walkSubtree(target, localeRef.current);
      } finally {
        applying = false;
      }
    };

    for (const root of roots) run(root);

    const observer = new MutationObserver((mutations) => {
      if (applying) return;
      applying = true;
      try {
        const loc = localeRef.current;
        for (const m of mutations) {
          if (m.type === "characterData" && m.target.nodeType === Node.TEXT_NODE) {
            applyTextRun(getTextRunForNode(m.target as Text), loc);
          } else if (m.type === "attributes" && m.target.nodeType === Node.ELEMENT_NODE) {
            applyElementAttrs(m.target as Element, loc);
          } else if (m.type === "childList") {
            if (m.target.nodeType === Node.ELEMENT_NODE) {
              applyDirectTextRuns(m.target as Element, loc);
            }
            m.addedNodes.forEach((n) => {
              if (n.nodeType === Node.ELEMENT_NODE) {
                walkSubtree(n, loc);
              }
            });
          }
        }
      } finally {
        applying = false;
      }
    });

    for (const root of roots) {
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [...ATTRS],
      });
    }

    return () => observer.disconnect();
  }, [locale, extraRoots]);

  return <>{children}</>;
}
