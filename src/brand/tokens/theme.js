/* Theme switcher: Dark (default), Light, or "auto" (match the device). Saved per device in localStorage.
   Load it in <head> BEFORE the stylesheet so the page never flashes the wrong colors.
   Use: setTheme("dark" | "light" | "auto"); themePick() returns the saved choice. */
(function () {
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
  function pick() { try { return localStorage.getItem("theme") || "dark"; } catch (e) { return "dark"; } }
  function apply() {
    var t = pick(), light = t === "light" || (t === "auto" && mq && mq.matches);
    document.documentElement.setAttribute("data-theme", light ? "light" : "dark");
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", light ? "#f4f7f9" : "#12181f");
  }
  window.themePick = pick;
  window.setTheme = function (t) { try { localStorage.setItem("theme", t); } catch (e) {} apply(); };
  if (mq && mq.addEventListener) mq.addEventListener("change", apply);
  apply();
})();
