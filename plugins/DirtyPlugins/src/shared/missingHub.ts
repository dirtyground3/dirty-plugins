// A failed Windows replacement can remove the hub, including its UI and CSS.
// Each independently loaded entry can report this, but the page owns one alert.
export function showMissingHub() {
  const id = "dirty-hub-alert";
  if (typeof document === "undefined" || !document.body || document.getElementById(id)) return;
  const notice = document.createElement("div");
  notice.id = id;
  notice.className = "alert alert-warning fixed-bottom m-3";
  notice.setAttribute("role", "alert");
  notice.textContent =
    "DirtyPlugins UI unavailable. Enable it or, if missing, wait for tasks to finish and reinstall DirtyPlugins. Refresh this page.";
  const close = document.createElement("button");
  close.className = "close";
  close.textContent = "Dismiss";
  close.onclick = () => notice.remove();
  notice.prepend(close);
  document.body.appendChild(notice);
}
