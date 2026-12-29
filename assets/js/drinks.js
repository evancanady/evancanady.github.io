/* The /drinks/ page: spirit buttons, and opening the drink named in the address. */
(function () {
  "use strict";

  var tabs = document.getElementById("dr-tabs");
  var drinks = Array.prototype.slice.call(document.querySelectorAll("#dr-list .dr-drink"));
  var counts = {};

  function spirits(d) { return d.dataset.spirits ? d.dataset.spirits.split("|") : []; }
  drinks.forEach(function (d) {
    spirits(d).forEach(function (s) { counts[s] = (counts[s] || 0) + 1; });
  });

  function show(spirit) {
    drinks.forEach(function (d) { d.hidden = spirit !== "" && spirits(d).indexOf(spirit) < 0; });
    Array.prototype.forEach.call(tabs.children, function (b) {
      b.setAttribute("aria-pressed", String(b.dataset.spirit === spirit));
    });
  }

  // Most-used spirits first, so a new one gets a button without any setup
  var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); });
  [""].concat(names).forEach(function (s) {
    var b = document.createElement("button");
    b.type = "button";
    b.dataset.spirit = s;
    b.textContent = s || "All";
    b.addEventListener("click", function () { show(s); });
    tabs.appendChild(b);
  });
  show("");
  tabs.hidden = false;

  function reveal(id) {
    var d = document.getElementById(id);
    if (!d || !d.classList.contains("dr-drink")) return null;
    if (d.hidden) show("");
    d.open = true;
    return d;
  }
  function openLinked() {
    var d = reveal(location.hash.slice(1));
    if (d) d.scrollIntoView();
  }
  window.addEventListener("hashchange", openLinked);
  // The theme's smooth scrolling handles clicks itself, without a hashchange
  document.getElementById("drinks").addEventListener("click", function (e) {
    var a = e.target.closest("a");
    if (a && a.hash && a.pathname === location.pathname) reveal(a.hash.slice(1));
  });
  openLinked();
})();
