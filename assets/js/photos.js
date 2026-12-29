// Photos page: lays the photos out as a mosaic, uncropped and in order, and opens them full size.
(function () {
  "use strict";
  var root = document.getElementById("photos");
  if (!root) return;
  var links = Array.from(root.querySelectorAll("a"));
  if (!links.length) return;
  var shape = links.map(function (a) { return a.dataset.w / a.dataset.h; });

  // --- Mosaic ---
  // The page is a stack of blocks. Each block takes the next few photos and fills the
  // width exactly at their own proportions. solve() returns boxes in page widths.

  function row(r, g) {
    var h = (1 - g * (r.length - 1)) / r.reduce(function (a, b) { return a + b; }), x = 0;
    return { h: h, boxes: r.map(function (s) { var b = [x, 0, s * h, h]; x += s * h + g; return b; }) };
  }
  // One large photo beside a column of smaller ones
  function feature(r, g, flip) {
    var rest = r.slice(1), k = rest.reduce(function (n, s) { return n + 1 / s; }, 0);
    var gaps = g * (rest.length - 1);
    var side = ((1 - g) / r[0] - gaps) / (k + 1 / r[0]), main = 1 - g - side, h = main / r[0], y = 0;
    if (side < 0.16 || main < 0.4) return null;
    return { h: h, boxes: [[flip ? side + g : 0, 0, main, h]].concat(rest.map(function (s) {
      var b = [flip ? 0 : main + g, y, side, side / s]; y += side / s + g; return b;
    })) };
  }
  var BLOCKS = {
    one: { n: 1, solve: row }, two: { n: 2, solve: row }, three: { n: 3, solve: row }, four: { n: 4, solve: row },
    left2: { n: 3, solve: feature }, right2: { n: 3, solve: function (r, g) { return feature(r, g, true); } },
    left3: { n: 4, solve: feature }, right3: { n: 4, solve: function (r, g) { return feature(r, g, true); } }
  };
  // How tall each block should be, in page widths, and how much it costs to use
  var PLANS = {
    wide: { one: [0.62, 0.6], two: [0.4, 0.35], three: [0.3, 0.25], four: [0.22, 0.5],
            left2: [0.46, 0], right2: [0.46, 0], left3: [0.5, 0.1], right3: [0.5, 0.1] },
    medium: { one: [0.68, 0.4], two: [0.46, 0.2], three: [0.36, 0.4], left2: [0.5, 0], right2: [0.5, 0] },
    narrow: { one: [0.75, -0.45], two: [0.6, 0], left2: [0.7, 0.2], right2: [0.7, 0.2] }
  };

  // Cheapest sequence of blocks for the whole page, never the same kind twice running
  function arrange(plan, g) {
    var best = [{ "": { cost: 0 } }];
    for (var i = 0; i < shape.length; i++) {
      Object.keys(best[i] || {}).forEach(function (last) {
        Object.keys(plan).forEach(function (kind) {
          var n = BLOCKS[kind].n;
          if (i + n > shape.length) return;
          var block = BLOCKS[kind].solve(shape.slice(i, i + n), g);
          if (!block) return;
          var off = Math.log(block.h / plan[kind][0]);
          var cost = best[i][last].cost + (off * off * 6 + plan[kind][1]) + (kind === last ? 0.8 : 0) +
            // Now and then, one photo gets the full width
            (kind === "one" && i % 10 === 4 ? -1 : 0) +
            // Two or three photos of one shape in a row look like a grid
            (/two|three|four/.test(kind) && new Set(shape.slice(i, i + n).map(function (s) { return s.toFixed(1); })).size === 1 ? 0.25 : 0);
          var next = best[i + n] = best[i + n] || {};
          if (!next[kind] || cost < next[kind].cost) next[kind] = { cost: cost, block: block, from: i, last: last };
        });
      });
    }
    var end = best[shape.length], kind = Object.keys(end).sort(function (a, b) { return end[a].cost - end[b].cost; })[0];
    var out = [], at = shape.length;
    while (at > 0) {
      var step = best[at][kind];
      out.unshift(step.block); at = step.from; kind = step.last;
    }
    return out;
  }

  var laidOut = 0;
  function layout() {
    var w = root.clientWidth;
    if (!w || w === laidOut) return;
    laidOut = w;
    var gap = w < 600 ? 6 : 10, y = 0, i = 0;
    arrange(w < 600 ? PLANS.narrow : w < 900 ? PLANS.medium : PLANS.wide, gap / w).forEach(function (block) {
      block.boxes.forEach(function (b) {
        var a = links[i++], img = a.firstElementChild, width = b[2] * w;
        a.style.left = b[0] * w + "px"; a.style.top = y + b[1] * w + "px";
        a.style.width = width + "px"; a.style.height = b[3] * w + "px";
        // The larger page copy where the small one would look soft
        if (Math.max(width, b[3] * w) * Math.min(window.devicePixelRatio || 1, 2) > 900 && img.src !== img.dataset.m) img.src = img.dataset.m;
      });
      y += block.h * w + gap;
    });
    root.style.height = y - gap + "px";
    root.classList.add("is-set");
  }
  layout();
  new ResizeObserver(layout).observe(root);

  // --- Full-size view ---

  var view = document.createElement("dialog");
  if (!view.showModal) return;             // old browsers follow the link to the file instead
  view.className = "ph-view";
  view.setAttribute("aria-label", "Photo viewer");
  var stage = view.appendChild(document.createElement("div")), current = 0, img = null, zoomed = false;
  stage.className = "ph-stage"; stage.tabIndex = -1;
  function button(cls, name, text, fn) {
    var b = view.appendChild(document.createElement("button"));
    b.type = "button"; b.className = cls; b.textContent = text; b.setAttribute("aria-label", name); b.onclick = fn;
    return b;
  }
  var prev = button("ph-prev", "Previous photo", "‹", function () { step(-1); });
  var next = button("ph-next", "Next photo", "›", function () { step(1); });
  button("ph-close", "Close", "×", function () { view.close(); });
  document.body.appendChild(view);

  // Fitted to the window, or one photo pixel per screen pixel
  function size() {
    if (!img) return;
    var w = +links[current].dataset.w, h = +links[current].dataset.h;
    var full = 1 / (window.devicePixelRatio || 1);
    var fit = Math.min(view.clientWidth / w, view.clientHeight / h, full);
    var s = zoomed ? full : fit;
    img.style.width = w * s + "px"; img.style.height = h * s + "px";
    stage.classList.toggle("is-zoomed", zoomed);
  }
  function show(i) {
    current = i; zoomed = false;
    if (img) { img.src = ""; img.remove(); }   // stop loading the photo being left
    img = stage.appendChild(new Image());
    var thumb = links[i].firstElementChild;
    img.alt = thumb.alt;
    img.style.backgroundImage = "url(" + thumb.dataset.m + ")";   // shown until the full file arrives
    img.src = links[i].href;
    img.onclick = zoom;
    size();
    prev.hidden = i === 0; next.hidden = i === links.length - 1;
  }
  function step(d) {
    if (current + d >= 0 && current + d < links.length) show(current + d);
  }
  function zoom(e) {
    var r = img.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    zoomed = !zoomed; size();
    if (zoomed) {                              // keep the clicked spot in the middle
      stage.scrollLeft = fx * img.offsetWidth - stage.clientWidth / 2;
      stage.scrollTop = fy * img.offsetHeight - stage.clientHeight / 2;
    }
  }
  links.forEach(function (a, i) {
    a.addEventListener("click", function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      view.showModal();
      document.documentElement.style.overflow = "hidden";
      show(i);
      stage.focus();
    });
  });
  view.addEventListener("close", function () {
    document.documentElement.style.overflow = "";
    if (img) { img.src = ""; img.remove(); img = null; }
    links[current].focus({ preventScroll: true });
    links[current].scrollIntoView({ block: "nearest" });
  });
  view.addEventListener("keydown", function (e) {
    var d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (d && !zoomed) { e.preventDefault(); step(d); }
  });
  stage.addEventListener("click", function (e) { if (e.target === stage) view.close(); });
  var touch = null;
  stage.addEventListener("touchstart", function (e) {
    touch = e.touches.length === 1 && !zoomed ? e.touches[0] : null;
  }, { passive: true });
  stage.addEventListener("touchend", function (e) {
    if (!touch) return;
    var dx = e.changedTouches[0].clientX - touch.clientX, dy = e.changedTouches[0].clientY - touch.clientY;
    touch = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
  });
  window.addEventListener("resize", size);
})();
