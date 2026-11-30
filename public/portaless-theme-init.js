// A-07: externalized from BaseLayout.astro so script-src stays 'self' without
// 'unsafe-inline'. Applies stored light/dark preference before first paint and
// synchronizes dual-mode ThemePacks (data-theme-light / data-theme-dark) so a
// page theme never blocks the visitor's Claro/Oscuro toggle.
(function () {
  var root = document.documentElement;
  // Mejora progresiva del header: con JS el menu (=) y el popover (...) colapsan;
  // sin JS la navegacion queda visible en linea.
  root.setAttribute("data-header-js", "");
  var mq = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

  function readStoredTheme() {
    try {
      var t = localStorage.getItem("portaless-theme");
      return t === "dark" || t === "light" ? t : null;
    } catch (e) {
      return null;
    }
  }

  function syncRootTheme() {
    var stored = readStoredTheme();
    var resolved = stored || (mq && mq.matches ? "dark" : "light");
    root.setAttribute("data-theme", resolved);
  }

  syncRootTheme();

  var lightMeta = document.querySelector('meta[name="portaless-theme-light"]');
  var darkMeta = document.querySelector('meta[name="portaless-theme-dark"]');
  var lightCss = lightMeta ? lightMeta.getAttribute("content") : null;
  var darkCss = darkMeta ? darkMeta.getAttribute("content") : null;

  function applyDualTheme() {
    if (!lightCss && !darkCss) return;
    var attr = root.getAttribute("data-theme");
    var isDark = attr === "dark" || (attr !== "light" && Boolean(mq && mq.matches));
    var css = isDark ? (darkCss || lightCss) : (lightCss || darkCss);
    if (css) root.setAttribute("style", css);
  }

  applyDualTheme();

  function onSystemSchemeChange() {
    if (readStoredTheme()) return;
    syncRootTheme();
    applyDualTheme();
  }

  if (mq && typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onSystemSchemeChange);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(applyDualTheme).observe(root, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
})();
