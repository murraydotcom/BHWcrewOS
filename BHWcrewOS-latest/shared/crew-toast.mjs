// Shared pop-up message for CrewHQ provider pages: sits above the floating
// buttons, stays up long enough to read, and closes with a tap.
const STYLE_ID = "crew-toast-style";
const timers = new WeakMap();

export function toastDuration(message, minimum = 0) {
  return Math.min(30000, Math.max(12000, minimum, String(message ?? "").length * 120));
}

function injectStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.toast.crew-toast{bottom:140px;z-index:2147483600;padding-right:38px;line-height:1.5;overflow-wrap:anywhere;cursor:pointer;max-height:60vh;overflow-y:auto}
.toast.crew-toast::after{content:"✕";position:absolute;right:14px;top:12px;opacity:.75}
@media(max-width:640px){.toast.crew-toast{left:12px;right:12px;bottom:70px;max-width:none;font-size:13px}}`;
  doc.head.append(style);
}

export function hideCrewToast(element) {
  clearTimeout(timers.get(element));
  element.classList.remove("on");
}

export function showCrewToast(element, message, minimum = 0) {
  injectStyle(element.ownerDocument);
  element.classList.add("crew-toast", "on");
  element.textContent = message;
  element.onclick = () => hideCrewToast(element);
  clearTimeout(timers.get(element));
  timers.set(element, setTimeout(() => hideCrewToast(element), toastDuration(message, minimum)));
}
