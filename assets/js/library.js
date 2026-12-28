/* The /library/ page. Data comes from scripts/update_library.py. */
(function () {
  "use strict";

  var books = JSON.parse(document.getElementById("lib-data").textContent);
  var VIEWS = { shelf: "Bookshelf", covers: "Covers", timeline: "Timeline", subjects: "Subjects" };
  var DEFAULTS = { view: "shelf", q: "", subject: "", kind: "", read: "", sort: "author", group: "" };
  var KINDS = { fiction: "Fiction", nonfiction: "Nonfiction" };
  var NO_COLOR = "#8a8a8a";
  var state = {};

  function byId(id) { return document.getElementById(id); }
  function el(parent, tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    if (tag === "button") n.type = "button";
    if (parent) parent.appendChild(n);
    return n;
  }
  function plain(s) {
    return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['’]/g, "").toLowerCase();
  }
  function yearText(y) { return y < 0 ? -y + " BC" : y < 1000 ? "AD " + y : String(y); }
  function rgb(hex) {
    return [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16); });
  }
  // Black or white, whichever has more contrast (WCAG luminance)
  function inkOn(hex) {
    var c = rgb(hex).map(function (v) {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.179 ? "#111111" : "#ffffff";
  }
  // Colors run around the wheel, then neutrals from light to dark
  function colorRank(hex) {
    var c = rgb(hex), max = Math.max.apply(null, c), min = Math.min.apply(null, c), d = max - min;
    if (d < 36) return 1000 - max;
    var h = max === c[0] ? ((c[1] - c[2]) / d + 6) % 6 : max === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
    return h * 60;
  }

  books.forEach(function (b) {
    // Two-part surnames; other names file under the last word
    b.last = b.author.split(",")[0].trim().match(/((le|van|von|García|Liddell) )?\S*$/i)[0];
    b.color = b.color || NO_COLOR;
    b.surname = plain(b.last);
    b.sortTitle = plain(b.title).replace(/^(the|an?) /, "").replace(/^[^a-z0-9]+/, "");
    b.kind = b.fiction === true ? "fiction" : b.fiction === false ? "nonfiction" : "";
    b.text = plain([b.title, b.author, b.subject, b.note].join(" "));
  });

  function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function byAuthor(a, b) { return compare(a.surname, b.surname) || compare(a.sortTitle, b.sortTitle); }
  function yearOf(b) { return b.year === null ? Infinity : b.year; }
  var SORTS = {
    author: byAuthor,
    title: function (a, b) { return compare(a.sortTitle, b.sortTitle); },
    year: function (a, b) { return compare(yearOf(a), yearOf(b)) || byAuthor(a, b); },
    subject: function (a, b) { return compare(a.subject, b.subject) || byAuthor(a, b); },
    color: function (a, b) { return colorRank(a.color) - colorRank(b.color) || byAuthor(a, b); }
  };

  // --- Book details and hover text ---

  function card(parent, b) {
    var c = el(parent, "span", "lib-card");
    c.style.background = b.color;
    c.style.color = inkOn(b.color);
    el(c, "b", "", b.title);
    el(c, "span", "", b.author);
  }
  function picture(parent, b, size, lazy) {
    if (!b.cover) return card(parent, b);
    var img = el(parent, "img");
    img.alt = "";
    if (lazy) img.loading = "lazy";
    img.onerror = function () { img.remove(); card(parent, b); };
    img.src = "https://covers.openlibrary.org/b/id/" + b.cover + "-" + size + ".jpg?default=false";
  }

  var dialog = byId("lib-dialog");
  function open(b) {
    hideTip();
    dialog.textContent = "";
    var box = el(dialog, "div");
    picture(el(box, "div", "lib-pic"), b, "M", false);
    var info = el(box, "div");
    el(info, "h2", "", b.title).id = "lib-dialog-title";
    el(info, "p", "", b.author);
    var facts = [KINDS[b.kind], b.year === null ? null : "First published " + yearText(b.year),
      b.pages ? b.pages + " pages" : null, b.subject,
      b.read === true ? "Read" : b.read === false ? "Not read yet" : null];
    el(info, "p", "lib-facts", facts.filter(Boolean).join(" · "));
    if (b.note) el(info, "p", "lib-note", b.note);
    if (b.key) {
      var a = el(el(info, "p"), "a", "", "View on Open Library");
      a.href = "https://openlibrary.org/works/" + b.key;
    }
    el(info, "button", "lib-close", "Close").onclick = function () { dialog.close(); };
    dialog.showModal();
  }
  dialog.addEventListener("click", function (e) { if (e.target === dialog) dialog.close(); });

  var tip = el(byId("library"), "div", "lib-tip");
  tip.hidden = true;
  function hideTip() { tip.hidden = true; }
  function showTip(node, title, detail) {
    tip.textContent = "";
    el(tip, "b", "", title);
    el(tip, "span", "", detail);
    tip.hidden = false;
    var r = node.getBoundingClientRect();
    var left = r.left + r.width / 2 - tip.offsetWidth / 2;
    tip.style.left = Math.max(8, Math.min(left, document.documentElement.clientWidth - tip.offsetWidth - 8)) + "px";
    tip.style.top = (r.top > tip.offsetHeight + 12 ? r.top - tip.offsetHeight - 10 : r.bottom + 8) + "px";
  }
  window.addEventListener("scroll", hideTip, { passive: true });

  function bookButton(parent, cls, b) {
    var n = el(parent, "button", cls);
    n.setAttribute("aria-label", b.title + " by " + b.author);
    n.onclick = function () { open(b); };
    var show = function () {
      showTip(n, b.title, b.author + (b.year === null ? "" : ", " + yearText(b.year)));
    };
    n.addEventListener("pointerenter", function (e) { if (e.pointerType === "mouse") show(); });
    n.addEventListener("pointerleave", hideTip);
    n.addEventListener("focus", function () { if (n.matches(":focus-visible")) show(); });
    n.addEventListener("blur", hideTip);
    return n;
  }

  // --- Views ---

  function drawShelf(root, list) {
    var shelf = el(root, "div", "lib-shelf");
    list.forEach(function (b) {
      var s = bookButton(el(shelf, "div", "lib-slot"), "lib-spine", b);
      // Thickness follows page count; height just varies a little, like real books
      var width = Math.max(20, Math.min(58, 11 + (b.pages || 280) * 0.055)), wide = width >= 34;
      s.style.width = width + "px";
      s.style.height = 166 + (b.id * 37) % 27 + "px";
      s.style.background = b.color;
      s.style.color = inkOn(b.color);
      // Wide spines fit two lines; narrow ones give a long title the author's space
      if (wide) s.classList.add("is-wide");
      el(s, "b", "", wide && b.title.length > 40 ? b.title.slice(0, 38).trim() + "…" : b.title);
      if (wide || b.title.length <= 19) el(s, "span", "", b.last);
    });
    // A title that still needs more lines than its spine has room for goes on one line
    Array.from(shelf.querySelectorAll(".is-wide")).filter(function (s) {
      return s.firstChild.scrollWidth > s.clientWidth;
    }).forEach(function (s) { s.classList.remove("is-wide"); });
  }

  function drawCovers(root, list) {
    var grid = el(root, "div", "lib-covers");
    list.forEach(function (b) { picture(bookButton(grid, "lib-cover", b), b, "M", true); });
  }

  function drawTimeline(root, list) {
    var groups = {}, decades = [], latest = 1900;
    list.forEach(function (b) {
      var k = b.year === null ? "Unknown" : b.year < 1900 ? "Before 1900" : Math.floor(b.year / 10) * 10;
      (groups[k] = groups[k] || []).push(b);
      if (typeof k === "number") { latest = Math.max(latest, k); decades.push(k); }
    });
    var keys = groups["Before 1900"] ? ["Before 1900"] : [];
    // Empty decades stay, so gaps are visible
    if (decades.length) {
      for (var d = keys.length ? 1900 : Math.min.apply(null, decades); d <= latest; d += 10) keys.push(d);
    }
    if (groups.Unknown) keys.push("Unknown");
    keys.forEach(function (k) {
      var row = el(root, "div", "lib-row"), found = (groups[k] || []).slice().sort(SORTS.year);
      el(row, "span", "", typeof k === "number" ? k + "s" : k);
      var ticks = el(row, "div", "lib-ticks");
      found.forEach(function (b) { bookButton(ticks, "lib-tick", b).style.background = b.color; });
      el(row, "span", "", found.length);
    });
  }

  // Splits a rectangle in two at the point that balances the counts, repeatedly
  function layout(items, x, y, w, h, out) {
    if (items.length === 1) { out.push({ item: items[0], x: x, y: y, w: w, h: h }); return out; }
    var total = items.reduce(function (n, i) { return n + i.list.length; }, 0);
    var sum = 0, cut = 0, best = Infinity;
    for (var i = 0; i < items.length - 1; i++) {
      sum += items[i].list.length;
      if (Math.abs(total / 2 - sum) < best) { best = Math.abs(total / 2 - sum); cut = i + 1; }
    }
    var a = items.slice(0, cut), b = items.slice(cut);
    var share = a.reduce(function (n, i) { return n + i.list.length; }, 0) / total;
    if (w >= h * 1.3) {
      layout(a, x, y, w * share, h, out);
      return layout(b, x + w * share, y, w * (1 - share), h, out);
    }
    layout(a, x, y, w, h * share, out);
    return layout(b, x, y + h * share, w, h * (1 - share), out);
  }

  function drawSubjects(root, list) {
    var groups = {};
    list.forEach(function (b) { (groups[b.subject] = groups[b.subject] || []).push(b); });
    var items = Object.keys(groups).map(function (name) {
      return { name: name, list: groups[name].slice().sort(SORTS.color) };
    }).sort(function (a, b) { return b.list.length - a.list.length || compare(a.name, b.name); });
    var map = el(root, "div", "lib-map");
    var w = map.clientWidth, h = w < 600 ? 760 : 520;
    map.style.height = h + "px";
    layout(items, 0, 0, w, h, []).forEach(function (r) {
      var n = el(map, "button", "lib-block"), count = r.item.list.length;
      var books = count + (count === 1 ? " book" : " books");
      n.style.cssText = "left:" + r.x + "px;top:" + r.y + "px;width:" + (r.w - 4) + "px;height:" + (r.h - 4) + "px";
      n.setAttribute("aria-label", r.item.name + ", " + books + ". Show them on the bookshelf");
      var head = el(n, "span");
      el(head, "b", "", r.item.name);
      el(head, "small", "", books);
      if (r.h > 74) {
        var strips = el(n, "span", "lib-strips");
        r.item.list.forEach(function (b) { el(strips, "i").style.background = b.color; });
      }
      // Too small for its label? Shrink it, then drop the count, then the name
      ["is-small", "is-tiny", "no-count", "no-label"].forEach(function (c) {
        if (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1) n.classList.add(c);
      });
      n.addEventListener("pointerenter", function (e) {
        if (e.pointerType === "mouse") showTip(n, r.item.name, books);
      });
      n.addEventListener("pointerleave", hideTip);
      n.addEventListener("focus", function () { if (n.matches(":focus-visible")) showTip(n, r.item.name, books); });
      n.addEventListener("blur", hideTip);
      n.onclick = function () {
        update({ subject: r.item.name, view: "shelf" });
        byId("lib-subject").focus();
      };
    });
  }

  var DRAW = { shelf: drawShelf, covers: drawCovers, timeline: drawTimeline, subjects: drawSubjects };

  // --- State: kept in the URL so a search can be shared ---

  function matches() {
    var words = plain(state.q).split(/\s+/).filter(Boolean);
    return books.filter(function (b) {
      return (!state.subject || b.subject === state.subject) &&
        (!state.kind || b.kind === state.kind) &&
        (!state.read || b.read === (state.read === "yes")) &&
        words.every(function (w) { return b.text.indexOf(w) >= 0; });
    }).sort(SORTS[state.sort]);
  }

  function drawGroups(root, list) {
    var groups = {};
    list.forEach(function (b) {
      var name = state.group === "kind" ? KINDS[b.kind] || "Not marked" : b.subject;
      (groups[name] = groups[name] || []).push(b);
    });
    Object.keys(groups).sort().forEach(function (name) {
      var h = el(root, "h2", "lib-group", name + " ");
      el(h, "small", "", groups[name].length);
      DRAW[state.view](root, groups[name]);
    });
  }

  function render() {
    hideTip();
    var list = matches(), root = byId("lib-view");
    var filtered = Boolean(state.q || state.subject || state.kind || state.read);
    byId("lib-count").textContent = filtered ? list.length + " of " + books.length + " books" : books.length + " books";
    byId("lib-clear").hidden = !filtered;
    var listView = state.view === "shelf" || state.view === "covers";
    byId("lib-sort").hidden = byId("lib-group").hidden = !listView;
    if (byId("lib-q").value !== state.q) byId("lib-q").value = state.q;
    ["subject", "kind", "read", "sort", "group"].forEach(function (k) { byId("lib-" + k).value = state[k]; });
    byId("lib-tabs").childNodes.forEach(function (t) {
      t.setAttribute("aria-pressed", String(t.dataset.view === state.view));
    });
    root.textContent = "";
    if (list.length && listView && state.group) drawGroups(root, list);
    else if (list.length) DRAW[state.view](root, list);
    else el(root, "p", "", "No books match. Try fewer words or clear the filters.");
  }

  function update(change) {
    Object.assign(state, change);
    var p = new URLSearchParams();
    Object.keys(DEFAULTS).forEach(function (k) { if (state[k] !== DEFAULTS[k]) p.set(k, state[k]); });
    var query = p.toString();
    history.replaceState(null, "", location.pathname + (query ? "?" + query : "") + location.hash);
    render();
  }

  var subjects = books.map(function (b) { return b.subject; })
    .filter(function (s, i, all) { return all.indexOf(s) === i; }).sort();
  el(byId("lib-subject"), "option", "", "All subjects").value = "";
  subjects.forEach(function (s) { el(byId("lib-subject"), "option", "", s).value = s; });
  // Only offer the read filter once some books are marked
  byId("lib-read").hidden = !books.some(function (b) { return b.read !== null; });

  Object.keys(VIEWS).forEach(function (v) {
    var t = el(byId("lib-tabs"), "button", "", VIEWS[v]);
    t.dataset.view = v;
    t.onclick = function () { update({ view: v }); };
  });
  // Likewise, fiction only matters once the shelves hold both kinds
  var both = ["fiction", "nonfiction"].every(function (k) {
    return books.some(function (b) { return b.kind === k; });
  });
  byId("lib-kind").hidden = !both;
  if (!both) byId("lib-group").querySelector('[value="kind"]').remove();

  ["subject", "kind", "read", "sort", "group"].forEach(function (k) {
    byId("lib-" + k).onchange = function (e) { var c = {}; c[k] = e.target.value; update(c); };
  });
  byId("lib-q").addEventListener("input", function (e) { update({ q: e.target.value }); });
  byId("lib-clear").onclick = function () { update({ q: "", subject: "", kind: "", read: "" }); byId("lib-q").focus(); };

  // Read the URL, ignoring anything that isn't a real option
  var params = new URLSearchParams(location.search);
  Object.keys(DEFAULTS).forEach(function (k) { state[k] = params.get(k) || DEFAULTS[k]; });
  if (!Object.prototype.hasOwnProperty.call(VIEWS, state.view)) state.view = DEFAULTS.view;
  if (!Object.prototype.hasOwnProperty.call(SORTS, state.sort)) state.sort = DEFAULTS.sort;
  if (subjects.indexOf(state.subject) < 0) state.subject = "";
  if (["yes", "no"].indexOf(state.read) < 0) state.read = "";
  if (!both || !KINDS[state.kind]) state.kind = "";
  if (state.group !== "subject" && !(both && state.group === "kind")) state.group = "";
  render();

  var width = window.innerWidth, timer;
  window.addEventListener("resize", function () {
    if (state.view !== "subjects" || window.innerWidth === width) return;
    clearTimeout(timer);
    timer = setTimeout(function () { width = window.innerWidth; render(); }, 150);
  });
})();
