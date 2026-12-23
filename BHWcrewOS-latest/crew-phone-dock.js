/* Phones only: folds the floating Back / CrewHQ / Staff Chat buttons into one small button that can be dragged out of the way.
   Loaded by staff-chat-launcher.js on CrewHQ pages. Wider screens keep the original buttons. */
(function () {
  if (window.BHWPhoneDock || !document.body) return;
  window.BHWPhoneDock = true;
  const PLACE_KEY = "bhw-phone-dock-v1";
  const root = document.documentElement;

  const style = document.createElement("style");
  style.textContent = `
#bhw-phone-dock{display:none}
@media screen and (max-width:640px){
  html{--dock-top:clamp(120px,calc(100dvh - 56px - var(--bhw-dock-up,0px)),calc(100dvh - 56px))}
  html:has(.bhw-alert-root:not(.bhw-alert-inline)){--bhw-dock-up:56px}
  #bhw-phone-dock{box-sizing:border-box;display:grid;place-items:center;position:fixed;left:calc(100vw - 56px);top:var(--dock-top);z-index:2147482500;width:46px;height:46px;margin:0;padding:0;border:1px solid #80abbd;border-radius:50%;background:#243c45;color:#fff;font:600 20px/1 system-ui,sans-serif;box-shadow:0 3px 14px #0003;cursor:pointer;touch-action:none;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
  #bhw-phone-dock:focus-visible{outline:3px solid #bd9469;outline-offset:3px}
  html[data-bhw-dock-side=left] #bhw-phone-dock{left:10px}
  html[data-bhw-dock=closed] :is(.bhw-system-navigation-fallback,#bhw-staff-chat-launcher:not([data-open])){display:none}
  html[data-bhw-dock] :is(.bhw-system-navigation-fallback,#bhw-staff-chat-launcher:not([data-open])){left:calc(100vw - 10px);right:auto;top:calc(var(--dock-top) - 56px);bottom:auto;width:max-content;white-space:nowrap;transform:translateX(-100%)}
  html[data-bhw-dock-side=left] :is(.bhw-system-navigation-fallback,#bhw-staff-chat-launcher:not([data-open])){left:10px;transform:none}
  html:has(.bhw-system-navigation-fallback) #bhw-staff-chat-launcher:not([data-open]){top:calc(var(--dock-top) - 108px)}
  html[data-bhw-dock=open] .bhw-system-navigation-fallback :is(button,a){width:auto;height:36px;min-height:0;margin:0;font-size:12px;display:inline-flex;align-items:center}
  html:has(#bhw-staff-chat-launcher[data-unread]) #bhw-phone-dock::after{content:"";position:absolute;right:0;top:0;width:12px;height:12px;border:2px solid #fff;border-radius:50%;background:#b07a55}
  html:has(#bhw-staff-chat-launcher[data-open]) :is(#bhw-phone-dock,.bhw-system-navigation-fallback),
  html:not(:has(#bhw-staff-chat-launcher,.bhw-system-navigation-fallback)) #bhw-phone-dock{display:none}
}`;

  const dock = document.createElement("button");
  dock.id = "bhw-phone-dock";
  dock.type = "button";
  dock.title = "Tap to open. Drag to move.";

  function setOpen(open) {
    root.dataset.bhwDock = open ? "open" : "closed";
    dock.textContent = open ? "✕" : "☰";
    dock.setAttribute("aria-expanded", String(open));
    dock.setAttribute("aria-label", open ? "Hide Back, CrewHQ and Staff Chat" : "Show Back, CrewHQ and Staff Chat");
  }
  function place({ side, up } = {}) {
    if (side === "left" || side === "right") root.dataset.bhwDockSide = side;
    if (Number.isFinite(up)) root.style.setProperty("--bhw-dock-up", `${Math.max(0, Math.round(up))}px`);
  }

  let drag = null;
  let dragged = false;
  dock.addEventListener("pointerdown", (event) => {
    const box = dock.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
    dragged = false;
    dock.setPointerCapture(event.pointerId);
  });
  dock.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < 8) return;
    if (!dragged) { dragged = true; setOpen(false); }
    dock.style.left = `${drag.left + dx}px`;
    dock.style.top = `${drag.top + dy}px`;
  });
  function drop() {
    if (drag && dragged) {
      const box = dock.getBoundingClientRect();
      const view = { width: root.clientWidth, height: window.innerHeight };
      const saved = {
        side: box.left + box.width / 2 < view.width / 2 ? "left" : "right",
        up: Math.min(Math.max(0, view.height - 56 - box.top), Math.max(0, view.height - 176)),
      };
      place(saved);
      try { localStorage.setItem(PLACE_KEY, JSON.stringify(saved)); } catch { /* optional UI preference */ }
    }
    dock.style.left = dock.style.top = "";
    drag = null;
  }
  dock.addEventListener("pointerup", drop);
  dock.addEventListener("pointercancel", drop);
  dock.addEventListener("click", () => {
    if (dragged) { dragged = false; return; }
    setOpen(root.dataset.bhwDock !== "open");
  });
  // A tap elsewhere, or opening Staff Chat, folds the buttons away again.
  document.addEventListener("click", (event) => {
    if (root.dataset.bhwDock === "open" && !dock.contains(event.target)) setOpen(false);
  });

  try { place(JSON.parse(localStorage.getItem(PLACE_KEY) || "{}") || {}); } catch { /* optional UI preference */ }
  setOpen(false);
  document.head.append(style);
  document.body.append(dock);
})();
