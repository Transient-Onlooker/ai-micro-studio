import { useEffect, useRef, type ReactNode } from "react";
import { translateText, useLocale, type Locale } from "./index";

const CJK_RE = /[\u4e00-\u9fff]/;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"]);
const ATTRS = ["title", "aria-label", "placeholder", "alt"] as const;

const originalText = new WeakMap<Text, string>();
const originalAttrs = new WeakMap<Element, Map<string, string>>();

function isIgnored(node: Node | null): boolean {
  let cur: Node | null = node;
  while (cur) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as Element;
      if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function applyTextNode(node: Text, locale: Locale) {
  if (isIgnored(node.parentNode)) return;
  const val = node.nodeValue ?? "";

  if (locale === "zh-CN") {
    const orig = originalText.get(node);
    if (orig !== undefined && val !== orig) {
      node.nodeValue = orig;
    }
    return;
  }

  if (CJK_RE.test(val)) {
    originalText.set(node, val);
    const translated = translateText(val, locale);
    if (translated !== val) {
      node.nodeValue = translated;
    }
  } else {
    const orig = originalText.get(node);
    if (orig !== undefined) {
      const translated = translateText(orig, locale);
      if (val !== translated) {
        node.nodeValue = translated;
      }
    }
  }
}

function applyElementAttrs(el: Element, locale: Locale) {
  if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) return;
  let saved = originalAttrs.get(el);

  for (const attr of ATTRS) {
    const val = el.getAttribute(attr);
    if (val === null) continue;

    if (locale === "zh-CN") {
      const orig = saved?.get(attr);
      if (orig !== undefined && val !== orig) {
        el.setAttribute(attr, orig);
      }
      continue;
    }

    if (CJK_RE.test(val)) {
      if (!saved) {
        saved = new Map();
        originalAttrs.set(el, saved);
      }
      saved.set(attr, val);
      const translated = translateText(val, locale);
      if (translated !== val) {
        el.setAttribute(attr, translated);
      }
    } else if (saved?.has(attr)) {
      const orig = saved.get(attr)!;
      const translated = translateText(orig, locale);
      if (val !== translated) {
        el.setAttribute(attr, translated);
      }
    }
  }
}

function walkSubtree(root: Node, locale: Locale) {
  if (root.nodeType === Node.TEXT_NODE) {
    applyTextNode(root as Text, locale);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;

  const el = root as Element;
  if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-i18n-ignore")) return;
  applyElementAttrs(el, locale);

  const walker = document.createTreeWalker(
    el,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  let cur: Node | null = walker.nextNode();
  while (cur) {
    if (cur.nodeType === Node.TEXT_NODE) {
      applyTextNode(cur as Text, locale);
    } else if (cur.nodeType === Node.ELEMENT_NODE) {
      applyElementAttrs(cur as Element, locale);
    }
    cur = walker.nextNode();
  }
}

export function LocaleBridge({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useEffect(() => {
    const root = document.getElementById("root") ?? document.body;
    if (!root) return;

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

    run(root);

    const observer = new MutationObserver((mutations) => {
      if (applying) return;
      applying = true;
      try {
        const loc = localeRef.current;
        for (const m of mutations) {
          if (m.type === "characterData" && m.target.nodeType === Node.TEXT_NODE) {
            applyTextNode(m.target as Text, loc);
          } else if (m.type === "attributes" && m.target.nodeType === Node.ELEMENT_NODE) {
            applyElementAttrs(m.target as Element, loc);
          } else if (m.type === "childList") {
            m.addedNodes.forEach((n) => walkSubtree(n, loc));
          }
        }
      } finally {
        applying = false;
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRS],
    });

    return () => observer.disconnect();
  }, [locale]);

  return <>{children}</>;
}
