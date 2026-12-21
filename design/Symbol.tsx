const paths = {
  design: <><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M3 9h18M9 9v12"/><circle cx="6.2" cy="6.1" r=".4"/></>,
  down: <path d="m7 10 5 5 5-5"/>,
  usb: <path d="M7 3v5m10-5v5M5 8h14v2a7 7 0 0 1-14 0zM12 17v4"/>,
  bluetooth: <path d="m6 17 12-10-6-5v20l6-5L6 7"/>,
  offline: <path d="m3 3 18 18m-9-4a6 6 0 0 1-6-6m10 5 2-4V9m-8-4V3m6 4V3M4 9h5m5 0h6m-8 8v4"/>,
  touch: <path d="M8 11V8a2 2 0 0 1 4 0v5-1a1.8 1.8 0 0 1 3.5-.5c.8-1.3 3-.8 3 1 1.4-.6 2.5.2 2.5 1.5v2c0 3.5-2 6-6 6h-2c-2.5 0-4.3-1-6-3l-3-4c-1-1.6.5-3 2-2l2 1.5V11M4.5 8a5.5 5.5 0 0 1 11 0"/>,
  keyboard: <><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8"/></>,
  screen: <><rect x="2" y="4" width="20" height="14" rx="2.5"/><path d="M8 21h8m-4-3v3"/></>,
  focus: <path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/>,
  exit: <path d="M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>,
  moon: <path d="M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z"/>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/></>,
  device: <><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8" cy="8" r="1.55"/><path d="M13 7h4v3h-4zM7 14h3v3H7zm7 0h3v3h-3z"/></>,
};
export function Symbol({ name }: {name: keyof typeof paths}) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
