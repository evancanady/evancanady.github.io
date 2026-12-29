/* Charts for /workouts/. Data comes from scripts/update_workouts.py. */
(function () {
  "use strict";

  var data = JSON.parse(document.getElementById("wk-data").textContent);
  var DAY = 86400000;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var GROUPS = [["push", "Push"], ["pull", "Pull"], ["legs", "Legs"], ["other", "Other"]]
    .filter(function (g) { return data.weeks.some(function (w) { return w.sets[g[0]] > 0; }); });

  // Dates are handled in UTC throughout so days never shift by time zone.
  function time(iso) { return Date.parse(iso + "T00:00:00Z"); }
  function label(t, year) {
    var d = new Date(t);
    return MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() + (year ? ", " + d.getUTCFullYear() : "");
  }
  function byId(id) { return document.getElementById(id); }
  function el(parent, tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    parent.appendChild(n);
    return n;
  }
  function svg(parent, tag, attrs) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    parent.appendChild(n);
    return n;
  }
  function svgText(parent, x, y, text, anchor) {
    svg(parent, "text", { x: x, y: y, "text-anchor": anchor || "start" }).textContent = text;
  }
  function setLabel(lift, p) {
    if (lift.metric === "added" && !p.weight) return "bodyweight × " + p.reps;
    return (lift.metric === "added" ? "+" : "") + p.weight + " lb × " + p.reps;
  }
  function monthStarts(from, to) {
    var out = [], d = new Date(from);
    var m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    while (m <= to) {
      out.push(m);
      d = new Date(m);
      m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    }
    return out;
  }
  function monthAxis(root, from, to, x, y, width) {
    var months = monthStarts(from, to);
    var step = Math.max(1, Math.ceil(months.length * 34 / width));
    months.forEach(function (m, i) {
      if (i % step === 0) {
        var d = new Date(m);
        svgText(root, x(m), y, d.getUTCMonth() ? MONTHS[d.getUTCMonth()] : String(d.getUTCFullYear()), "middle");
      }
    });
  }
  function ticks(min, max, count) {
    var raw = (max - min) / count || 1;
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var step = [1, 2, 5, 10].map(function (m) { return m * mag; })
      .filter(function (s) { return s >= raw; })[0];
    var out = [];
    for (var t = Math.floor(min / step) * step; t < max + step; t += step) out.push(t);
    return out;
  }

  // One tooltip per chart. Pointer picks the nearest item; arrow keys step through.
  // items: [{x, y, lines: [{text, strong, key}]}]
  function interact(box, root, items, opts) {
    var tip = el(box, "div", "wk-tip");
    var current = items.length - 1;
    tip.hidden = true;
    tip.setAttribute("role", "status");
    root.setAttribute("tabindex", "0");

    function show(i) {
      current = i;
      var item = items[i];
      tip.textContent = "";
      item.lines.forEach(function (line) {
        var row = el(tip, "div");
        if (line.key) el(row, "span", "wk-key").style.background = line.key;
        el(row, line.strong ? "strong" : "span", "", line.text);
        if (line.after) row.appendChild(document.createTextNode(" " + line.after));
      });
      tip.hidden = false;
      var left = item.x + 12;
      if (left + tip.offsetWidth > box.clientWidth) left = item.x - tip.offsetWidth - 12;
      tip.style.left = Math.max(0, Math.min(left, box.clientWidth - tip.offsetWidth)) + "px";
      tip.style.top = Math.max(0, item.y - tip.offsetHeight - 10) + "px";
      opts.mark(item);
    }
    function hide() { tip.hidden = true; opts.mark(null); }
    function nearest(e) {
      var r = root.getBoundingClientRect();
      var px = e.clientX - r.left, py = e.clientY - r.top, best = 0, dist = Infinity;
      items.forEach(function (it, i) {
        var d = Math.abs(it.x - px) + (opts.both ? Math.abs(it.y - py) : 0);
        if (d < dist) { dist = d; best = i; }
      });
      show(best);
    }
    root.addEventListener("pointermove", nearest);
    root.addEventListener("pointerdown", nearest);
    root.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") hide(); });
    root.addEventListener("focus", function () { if (root.matches(":focus-visible")) show(current); });
    root.addEventListener("blur", hide);
    root.addEventListener("keydown", function (e) {
      var move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (opts.both) move = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (e.key === "Escape") return hide();
      if (!move) return;
      e.preventDefault();
      show(Math.max(0, Math.min(items.length - 1, current + move)));
    });
  }

  function chart(box, height, name) {
    box.textContent = "";
    var width = box.clientWidth;
    return {
      width: width,
      root: svg(box, "svg", {
        viewBox: "0 0 " + width + " " + height, height: height, role: "img", "aria-label": name
      })
    };
  }

  function table(parent, title, head, rows) {
    var d = el(parent, "details");
    el(d, "summary", "", title);
    var t = el(el(d, "div", "wk-scroll"), "table");
    var hr = el(el(t, "thead"), "tr");
    head.forEach(function (h) { el(hr, "th", "", h); });
    var body = el(t, "tbody");
    rows.forEach(function (r) {
      var tr = el(body, "tr");
      r.forEach(function (c) { el(tr, "td", "", String(c)); });
    });
  }

  // --- Strength ---

  // Best session in the trailing window at time t, or null if there was none
  function bestAt(points, t) {
    return points.reduce(function (m, q) {
      return q.t <= t && q.t > t - data.window_days * DAY ? Math.max(m, q.value) : m;
    }, null);
  }

  // The best can only change on a day with a session, or the day one leaves the
  // window. Returns runs of steps; breaks in training longer than the window split them.
  function bestSteps(points, to) {
    var runs = [], run = null, days = {};
    points.forEach(function (p) { days[p.t] = days[p.t + data.window_days * DAY] = true; });
    Object.keys(days).map(Number).filter(function (t) { return t <= to; })
      .sort(function (a, b) { return a - b; }).forEach(function (t) {
        var best = bestAt(points, t);
        if (best !== null && !run) runs.push(run = { steps: [], end: to });
        if (best !== null) run.steps.push({ t: t, value: best });
        else if (run) { run.end = t; run = null; }
      });
    return runs;
  }

  function drawLift(box, lift) {
    var H = 170, top = 12, bottom = 22, left = 34, right = 10;
    var points = lift.points.map(function (p) {
      return { t: time(p.date), value: p.value, src: p };
    });
    var c = chart(box, H, lift.name + " over time. Use the arrow keys to read each session.");
    if (!points.length) return;
    var from = time(data.first), to = time(data.last);
    var values = points.map(function (p) { return p.value; });
    var ys = ticks(Math.min.apply(null, values), Math.max.apply(null, values), 3);
    var lo = ys[0], hi = ys[ys.length - 1];
    var x = function (t) { return left + (t - from) / (to - from || 1) * (c.width - left - right); };
    var y = function (v) { return H - bottom - (v - lo) / (hi - lo) * (H - top - bottom); };

    ys.forEach(function (v) {
      svg(c.root, "line", { x1: left, x2: c.width - right, y1: y(v), y2: y(v), stroke: "var(--grid)" });
      svgText(c.root, left - 6, y(v) + 4, v, "end");
    });
    monthAxis(c.root, from, to, x, H - 4, c.width - left - right);
    var cross = svg(c.root, "line", { y1: top, y2: H - bottom, stroke: "var(--axis)", visibility: "hidden" });
    points.forEach(function (p) {
      svg(c.root, "circle", { cx: x(p.t), cy: y(p.value), r: 2.5, fill: "var(--push)", opacity: 0.4 });
    });
    bestSteps(points, to).forEach(function (run) {
      svg(c.root, "path", {
        d: run.steps.map(function (p, i) {
          return i ? "H" + x(p.t) + "V" + y(p.value) : "M" + x(p.t) + " " + y(p.value);
        }).join("") + "H" + x(run.end),
        fill: "none", stroke: "var(--push)", "stroke-width": 2,
        "stroke-linejoin": "round", "stroke-linecap": "round"
      });
    });
    var dot = svg(c.root, "circle", {
      r: 5, fill: "var(--push)", stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden"
    });

    interact(box, c.root, points.map(function (p) {
      var lines = lift.metric === "added"
        ? [{ text: setLabel(lift, p.src), strong: true }]
        : [{ text: p.value + " lb", strong: true, after: "est. max" }, { text: setLabel(lift, p.src) }];
      return { x: x(p.t), y: y(p.value), lines: lines.concat(
        { text: label(p.t, true) },
        { text: "Best of last " + data.window_days + " days: " + bestAt(points, p.t) + " lb", key: "var(--push)" }
      ) };
    }), {
      mark: function (item) {
        [cross, dot].forEach(function (n) { n.setAttribute("visibility", item ? "visible" : "hidden"); });
        if (!item) return;
        cross.setAttribute("x1", item.x); cross.setAttribute("x2", item.x);
        dot.setAttribute("cx", item.x); dot.setAttribute("cy", item.y);
      }
    });
  }

  // --- Weekly volume ---

  function sum(parts) {
    return GROUPS.reduce(function (n, g) { return n + parts[g[0]]; }, 0);
  }

  // field is "sets" or "lb"
  function drawVolume(box, field, name) {
    var H = 220, top = 10, bottom = 22, left = 34, right = 4;
    var unit = field === "lb" ? " lb" : " sets";
    var parts = data.weeks.map(function (w) { return w[field]; });
    var c = chart(box, H, name + ". Use the arrow keys to read each week.");
    var totals = parts.map(sum);
    var ys = ticks(0, Math.max.apply(null, totals), 4);
    var hi = ys[ys.length - 1];
    var slot = (c.width - left - right) / data.weeks.length;
    var bar = Math.min(24, Math.max(3, slot - 3));
    var y = function (v) { return H - bottom - v / hi * (H - top - bottom); };
    var first = time(data.weeks[0].week);
    var x = function (t) { return left + (t - first) / (7 * DAY) * slot; };

    ys.forEach(function (v) {
      svg(c.root, "line", {
        x1: left, x2: c.width - right, y1: y(v), y2: y(v), stroke: v ? "var(--grid)" : "var(--axis)"
      });
      svgText(c.root, left - 6, y(v) + 4, v && field === "lb" ? v / 1000 + "K" : v, "end");
    });
    monthAxis(c.root, first, time(data.last), x, H - 4, c.width - left - right);

    var bars = parts.map(function (w, i) {
      var g = svg(c.root, "g", {}), base = 0;
      var x0 = left + i * slot + (slot - bar) / 2;
      var shown = GROUPS.filter(function (k) { return w[k[0]] > 0; });
      shown.forEach(function (k, n) {
        var y1 = y(base), y0 = y(base + w[k[0]]), last = n === shown.length - 1;
        base += w[k[0]];
        if (!last) y0 = Math.min(y1, y0 + 2);                               // surface gap
        var r = last ? Math.min(4, bar / 2, y1 - y0) : 0; // rounded top only
        svg(g, "path", {
          d: "M" + x0 + " " + y1 + "V" + (y0 + r) + "q0 " + -r + " " + r + " " + -r +
             "h" + (bar - 2 * r) + "q" + r + " 0 " + r + " " + r + "V" + y1 + "Z",
          fill: "var(--" + k[0] + ")"
        });
      });
      return g;
    });

    interact(box, c.root, data.weeks.map(function (w, i) {
      return {
        i: i, x: left + (i + 0.5) * slot, y: y(totals[i]),
        lines: [{ text: totals[i].toLocaleString("en-US") + unit, strong: true }]
          .concat(GROUPS.slice().reverse().map(function (g) {
            return { text: w[field][g[0]].toLocaleString("en-US"), strong: true, after: g[1], key: "var(--" + g[0] + ")" };
          }))
          .concat({ text: "Week of " + label(time(w.week), true) })
      };
    }), {
      mark: function (item) {
        bars.forEach(function (b, i) { b.setAttribute("opacity", !item || item.i === i ? 1 : 0.45); });
      }
    });
  }

  // --- Calendar ---

  function drawCalendar(box) {
    var left = 32, top = 18;
    var first = time(data.weeks[0].week), last = time(data.last);
    var cols = data.weeks.length;
    var step = Math.min(18, (box.clientWidth - left) / cols);
    var size = step - Math.max(1.5, step * 0.15);
    var c = chart(box, Math.ceil(top + step * 7), data.sessions +
      " training days. Use the arrow keys to read each day.");
    var sets = {};
    data.days.forEach(function (d) { sets[time(d.date)] = d.sets; });

    monthAxis(c.root, first, last, function (t) {
      return left + Math.ceil((t - first) / (7 * DAY)) * step + size / 2;
    }, 10, cols * step);
    [0, 2, 4].forEach(function (r) {
      svgText(c.root, 0, top + r * step + size / 2 + 4, WEEKDAYS[r]);
    });

    var items = [];
    for (var t = first, i = 0; t <= last; t += DAY, i++) {
      var x = left + Math.floor(i / 7) * step, y = top + (i % 7) * step;
      var outside = t < time(data.first);
      var cell = svg(c.root, "rect", {
        x: x, y: y, width: size, height: size, rx: 2,
        fill: sets[t] ? "var(--push)" : "var(--grid)", opacity: outside ? 0 : 1
      });
      items.push({
        x: x + size / 2, y: y + size / 2, cell: cell,
        lines: [
          { text: outside ? "Before the log starts" : sets[t] ? sets[t] + " sets" : "No session", strong: true },
          { text: WEEKDAYS[i % 7] + ", " + label(t, true) }
        ]
      });
    }
    interact(box, c.root, items, {
      both: true,
      mark: function (item) {
        items.forEach(function (it) {
          it.cell.setAttribute("stroke", it === item ? "var(--ink)" : "none");
          it.cell.setAttribute("stroke-width", 1.5);
        });
      }
    });
  }

  // --- Page ---

  function tile(name, value, unit, note, up) {
    var t = el(byId("wk-tiles"), "div", "wk-tile");
    el(t, "div", "wk-label", name);
    var v = el(t, "div", "wk-value", value);
    if (unit) el(v, "small", "", " " + unit);
    el(t, "div", "wk-delta" + (up ? " is-up" : ""), note);
  }

  byId("wk-range").textContent = label(time(data.first), true) + " to " +
    label(time(data.last), true) + ", from my training log.";
  tile("Sessions", String(data.sessions), "", "since " + label(time(data.first)));
  tile("Sessions per week", String(data.per_week), "", "average");
  data.lifts.forEach(function (l) {
    var name = l.name + (l.metric === "added" ? ", added weight" : ", est. max");
    if (l.current === null) return tile(name, "–", "", "not trained in the last " + data.window_days + " days");
    var diff = l.start === null ? null : l.current - l.start;
    tile(name, String(l.current), "lb",
      diff === null ? "" : (diff > 0 ? "▲ +" + diff : diff < 0 ? "▼ −" + -diff : "No change") +
        (diff ? " lb" : "") + " since start", diff > 0);
  });
  byId("wk-strength-note").textContent =
    "Estimated max is weight × (1 + reps ÷ 30), using sets of 10 or fewer; pull-ups show added weight instead. " +
    "The line steps up when I beat my recent best and down when that best turns " + data.window_days +
    " days old, so most dots sit below it. The figures above use the same best; “since start” compares it with my first " +
    data.window_days + " days. Each chart has its own scale.";
  byId("wk-best-label").textContent = "Best of last " + data.window_days + " days";

  var charts = data.lifts.map(function (l) {
    var wrap = el(byId("wk-lifts"), "div");
    el(wrap, "h3", "", l.name);
    el(wrap, "p", "", l.metric === "added" ? "Added weight, lb" : "Estimated max, lb");
    var box = el(wrap, "div", "wk-chart");
    return function () { drawLift(box, l); };
  });
  charts.push(function () { drawVolume(byId("wk-volume"), "sets", "Completed sets per week"); });
  charts.push(function () { drawVolume(byId("wk-weight"), "lb", "Weight lifted per week in pounds"); });
  charts.push(function () { drawCalendar(byId("wk-calendar")); });

  GROUPS.forEach(function (g) {
    var item = el(byId("wk-legend"), "span");
    el(item, "span", "wk-key").style.background = "var(--" + g[0] + ")";
    item.appendChild(document.createTextNode(g[1]));
  });

  var rows = [];
  data.lifts.forEach(function (l) {
    l.points.forEach(function (p) {
      rows.push([p.date, l.name, setLabel(l, p), l.metric === "added" ? "–" : p.value + " lb"]);
    });
  });
  rows.sort(function (a, b) { return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0; });
  table(byId("wk-lifts-table"), "Show as a table", ["Date", "Lift", "Best set", "Estimated max"], rows);
  table(byId("wk-volume-table"), "Show as a table",
    ["Week of"].concat(GROUPS.map(function (g) { return g[1] + " sets"; }), "Total sets", "Weight lifted"),
    data.weeks.slice().reverse().map(function (w) {
      return [w.week].concat(GROUPS.map(function (g) { return w.sets[g[0]]; }),
        sum(w.sets), sum(w.lb).toLocaleString("en-US") + " lb");
    }));

  var drawnAt = 0;
  function draw() {
    if (window.innerWidth === drawnAt) return;   // phones fire resize on scroll
    drawnAt = window.innerWidth;
    charts.forEach(function (f) { f(); });
  }
  draw();
  var timer;
  window.addEventListener("resize", function () {
    clearTimeout(timer);
    timer = setTimeout(draw, 150);
  });
})();
