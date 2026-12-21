const symbols = {
  more: <path strokeWidth="3.2" d="M5 12h.1M12 12h.1M19 12h.1"/>,
  close: <path d="M6 6l12 12M6 18 18 6"/>,
  gear: <><path d="m9.5 4 .6-2h3.8l.6 2 2.2 1.3 2.1-.5 1.9 3.3-1.5 1.6v4.6l1.5 1.6-1.9 3.3-2.1-.5-2.2 1.3-.6 2h-3.8l-.6-2-2.2-1.3-2.1.5-1.9-3.3 1.5-1.6V9.7L3.3 8.1l1.9-3.3 2.1.5z"/><circle cx="12" cy="12" r="3.6"/></>,
  plug: <path d="M8 3v5m8-5v5M5 8h14m-13 0v4a6 6 0 1 0 12 0V8m-6 10v3"/>,
  export: <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4M12 3v12M7 8l5-5 5 5"/>,
  trash: <path d="M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7"/>,
};
export function LayerSymbol({ name }: { name: keyof typeof symbols }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{symbols[name]}</svg>;
}

export function StudioMark() {
  return <img className="l-mark" src="/assets/ai-micro.svg" alt="" draggable={false} />;
}
