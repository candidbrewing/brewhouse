// Candid Brewhouse — stock counts, give-aways and moves.
// Count lists come from the Items tab of the Sheet; beer is counted by beer and format.
// A count in progress is kept on the phone until "Submit count".

window.CBStock = function (api) {
  'use strict';
  var screens = api.screens, esc = api.esc, go = api.go, $ = api.$, $$ = api.$$;

  var PLACES = {
    'Walk-in cooler': 'brewery',
    'Retail fridge': 'taproom',
    'Market': 'market',
    'On tap (taproom)': 'taproom', // a full keg put on the taproom taps (Louise, Oct 20: try it and see)
  };
  // Where beer is counted in each area, and which formats.
  var BEER_SPOTS = {
    brewery: { spot: 'Walk-in cooler', formats: ['c473', 'c355', 'k20', 'k50', 'k58'], last: true },
    taproom: { spot: 'Retail fridge', formats: ['c473', 'c355'], last: false },
    market: { spot: 'Market', formats: ['c473', 'c355'], last: false },
  };

  function areasFor(role) {
    return { brewer: ['brewery', 'taproom', 'market'], taproom: ['taproom', 'market'], market: ['market'] }[role] || [];
  }
  function fmt(key) { return CB.BEER_FORMATS.filter(function (f) { return f.key === key; })[0]; }
  function n(v) { var x = parseFloat(v); return isFinite(x) ? x : 0; }
  function show(q) { return (Math.round(q * 100) / 100).toLocaleString(); }

  // Every countable line for an area, grouped by spot, in walking order.
  function countList(area, extraBeers) {
    var s = api.state(), groups = [], bySpot = {};
    function off(id) { return !!(s.itemsOff || {})[area + '|' + id]; }
    function group(name) {
      if (!bySpot[name]) { bySpot[name] = { spot: name, lines: [] }; groups.push(bySpot[name]); }
      return bySpot[name];
    }
    var bs = BEER_SPOTS[area];
    function addBeers() {
      var g = group(bs.spot), names = CB.beerNames(s);
      (extraBeers || []).forEach(function (b) { if (names.indexOf(b) < 0) names.push(b); });
      names.forEach(function (beer) {
        (area === 'brewery' || (extraBeers || []).indexOf(beer) >= 0 ? bs.formats : CB.retailFormats(beer)).forEach(function (fk) {
          var f = fmt(fk);
          if (off(CB.beerItemId(beer, fk))) return;
          g.lines.push({ id: CB.beerItemId(beer, fk), name: beer + ' — ' + f.label, beer: beer, fmt: fk,
            unit: f.unit, pack: f.pack || 0, packName: f.packName || '', spot: bs.spot });
        });
      });
    }
    if (bs && !bs.last) addBeers();
    api.items().filter(function (it) { return it.area === area && !off(it.id); })
      .sort(function (a, b) { return a.order - b.order; })
      .forEach(function (it) {
        group(it.spot).lines.push({ id: it.id, name: it.name, unit: it.unit, pack: it.pack, packName: it.packName,
          notes: it.notes, spot: it.spot, weigh: weighable(it) ? it : null });
      });
    if (area === 'brewery') {
      var g = group('Beer in tanks');
      CB.openBatches(s).forEach(function (b) {
        g.lines.push({ id: 'tank:' + b.batch, name: b.tank + ' · ' + b.batch + ' ' + b.beer, unit: 'hL',
          spot: 'Beer in tanks', hint: b.level == null ? 'volume not recorded in the app' : 'app says ' + show(b.level) + ' hL' });
      });
    }
    if (bs && bs.last) addBeers();
    return groups;
  }

  // Spirits are counted as full bottles plus each open bottle's weight (Louise, Oct 20: weekly, from end of October).
  var WEIGH_SPOTS = ['Spirits shelf'];
  function weighable(it) { return WEIGH_SPOTS.indexOf(it.spot) >= 0; }

  // What the app expects on hand for a line: running stock where the app tracks it, else the last count.
  function expectedFor(area, groups) {
    var s = api.state(), last = CB.lastCounts(s, area), out = {};
    var lv = area === 'brewery' ? CB.stockLevels(s, api.items().filter(function (it) { return it.area === 'brewery'; })) : {};
    var wi = area === 'brewery' ? CB.walkIn(s) : {};
    groups.forEach(function (g) {
      g.lines.forEach(function (l) {
        var q = null;
        if (l.id.indexOf('tank:') === 0) { var b = s.batches[l.id.slice(5)]; q = b && b.level != null ? b.level : null; }
        else if (lv[l.id] && lv[l.id].counted) q = lv[l.id].onHand;
        else if (wi[l.id] && (wi[l.id].counted || wi[l.id].onHand)) q = wi[l.id].onHand;
        else if (last[l.id]) q = last[l.id].qty;
        if (q != null) out[l.id] = Math.max(0, CB.round(q, 4));
      });
    });
    return out;
  }
  // A quantity typed back into a line's own boxes (flats + loose, bottles, or a plain number).
  function fill(l, q) {
    if (l.weigh) return { f: String(q) };
    if (l.pack) { var p = Math.floor(q / l.pack); return { p: String(p), l: String(CB.round(q - p * l.pack, 4)) }; }
    return { q: String(q) };
  }

  function draftKey(area) { return 'cb.draft.' + area; }
  function loadDraft(area) { return api.LS.get(draftKey(area), { date: api.today(), v: {} }); }
  function saveDraft(area, d) { api.LS.set(draftKey(area), d); }
  function lineQty(line, v) {
    if (!v) return null;
    if (line.weigh) {
      var g = (v.g || []).filter(function (x) { return x !== '' && x != null; });
      if ((v.f == null || v.f === '') && !g.length) return null;
      return CB.bottleQty(v.f, g, CB.bottleWeights(api.state(), line.weigh)); // null = weights missing
    }
    if (line.pack) {
      if (v.p === '' && v.l === '') return null;
      return n(v.p) * line.pack + n(v.l);
    }
    return v.q === '' || v.q == null ? null : n(v.q);
  }

  // ---------- stock home ----------
  screens.stock = function () {
    api.setHeader('Stock', api.role() === 'brewer');
    var areas = areasFor(api.role());
    var s = api.state();
    if (!areas.length) {
      api.app.innerHTML = '<div class="warn"><b>Not connected yet.</b> Open <b>Settings</b> and enter your access code.</div>' +
        '<button class="big" data-go="#settings">Settings</button>';
      api.wireGo(); return { refreshOnSync: true };
    }
    api.app.innerHTML = areas.map(function (a) {
      var d = loadDraft(a), started = Object.keys(d.v).length;
      var last = s.counts.filter(function (c) { return c.area === a; }).map(function (c) { return c.date; }).sort().pop();
      return '<button class="big' + (a === areas[0] ? '' : ' alt') + '" data-go="#count/' + a + '">' + esc(CB.AREAS[a].label) +
        '<div style="font-size:15px;font-weight:400;opacity:.85">' +
        (started ? 'Count in progress — ' + started + ' entered' : (last ? 'Last count ' + last : 'Not counted yet')) + '</div></button>';
    }).join('') +
      '<div class="row-btns"><button class="big alt" data-go="#giveaway">Give away / write off</button>' +
      '<button class="big alt" data-go="#movestock">Move stock</button></div>' +
      (areas.indexOf('taproom') >= 0 ? '<button class="big alt" data-go="#movestock/tap">Keg on tap</button>' : '') +
      (api.role() === 'brewer' ? '<div class="row-btns"><button class="big alt" data-go="#stocknow">Stock on hand</button>' +
        '<button class="big alt" data-go="#receive">Add to stock</button></div>' : '') +
      (areas.indexOf('taproom') >= 0 ? '<button class="big alt" data-go="#shop">Shopping list</button>' : '') +
      (areas.indexOf('taproom') >= 0 ? '<button class="big alt" data-go="#bottles">Bottle weights (spirits)</button>' : '') +
      (api.role() === 'brewer' ? '<button class="big alt" data-go="#kegs">Kegs out at customers</button>' : '') +
      '<button class="big alt" data-go="#stockrecent">Recent stock entries</button>' +
      (api.role() === 'brewer' ? '' : '<button class="big alt" data-go="#settings">Settings</button>');
    api.wireGo();
    return { refreshOnSync: true };
  };

  // ---------- the count ----------
  screens.count = function (area) {
    if (areasFor(api.role()).indexOf(area) < 0) { go('#stock'); return {}; }
    api.setHeader(CB.AREAS[area].label, true);
    var d = loadDraft(area);
    d.off = d.off || {}; d.extra = d.extra || [];
    var groups = countList(area, d.extra);
    var last = CB.lastCounts(api.state(), area);
    var expect = expectedFor(area, groups);
    var total = 0;
    groups.forEach(function (g) { total += g.lines.length; });
    // The last submitted count for this area, so it can be reopened and changed (it is replaced, not added to).
    var lastEv = api.state().events.filter(function (e) { return e.type === 'count' && e.data && e.data.area === area; }).pop();
    var blank = !Object.keys(d.v).length && !d.replaces && !Object.keys(d.off).length;
    function lineTools(l) {
      var e = expect[l.id];
      return '<small class="ltools">' + (e != null ? '<a href="#" data-same="' + esc(l.id) + '">same: ' + show(e) + '</a> · ' : '') +
        '<a href="#" data-off="' + esc(l.id) + '">' + (d.off[l.id] ? 'keep it' : 'remove from list') + '</a></small>';
    }

    function weighHtml(l, v, prevTxt) {
      var w = CB.bottleWeights(api.state(), l.weigh), g = (v.g && v.g.length ? v.g : ['']);
      var q = lineQty(l, v);
      return '<div class="sline" data-line="' + esc(l.id) + '" style="grid-template-columns:1fr 170px"><div class="sname">' + esc(l.name) +
        '<small>' + [prevTxt, w ? 'empty ' + w.emptyG + ' g, full ' + w.fullG + ' g' : '<a href="#bottles">set bottle weights</a>'].filter(Boolean).join(' · ') +
        '</small><small data-calc="' + esc(l.id) + '" style="color:var(--ink);font-weight:600">' + (q != null ? '= ' + show(q) + ' bottles' : (v.g || []).some(function (x) { return x !== '' && x != null; }) ? 'needs bottle weights' : '') + '</small></div>' +
        '<div class="sin two"><input inputmode="decimal" data-id="' + esc(l.id) + '" data-part="f" value="' + esc(v.f == null ? '' : v.f) + '" placeholder="full">' +
        g.map(function (x, i) {
          return '<input inputmode="decimal" data-id="' + esc(l.id) + '" data-part="g" data-i="' + i + '" value="' + esc(x) + '" placeholder="open g"' +
            (i ? ' style="grid-column:2"' : '') + '>';
        }).join('') +
        '<a href="#" data-more="' + esc(l.id) + '" style="grid-column:1 / -1;font-size:14px;text-align:right">+ another open bottle</a></div>' +
        lineTools(l) + '</div>';
    }

    function lineHtml(l) {
      var v = d.v[l.id] || {}, prev = last[l.id];
      var prevTxt = prev ? 'last: ' + show(prev.qty) + ' ' + esc(l.unit) : (l.hint ? esc(l.hint) : '');
      if (d.off[l.id]) return '<div class="sline" data-line="' + esc(l.id) + '" style="opacity:.5"><div class="sname"><s>' + esc(l.name) +
        '</s><small>comes off the list when you submit</small></div><div>' + lineTools(l) + '</div></div>';
      if (l.weigh) return weighHtml(l, v, prevTxt);
      var inputs = l.pack
        ? '<input inputmode="decimal" data-id="' + esc(l.id) + '" data-part="p" value="' + esc(v.p == null ? '' : v.p) + '" placeholder="' + esc(l.packName) + '">' +
          '<input inputmode="decimal" data-id="' + esc(l.id) + '" data-part="l" value="' + esc(v.l == null ? '' : v.l) + '" placeholder="loose">'
        : '<input inputmode="decimal" data-id="' + esc(l.id) + '" data-part="q" value="' + esc(v.q == null ? '' : v.q) + '" placeholder="' + esc(l.unit) + '">';
      return '<div class="sline" data-line="' + esc(l.id) + '"><div class="sname">' + esc(l.name) +
        '<small>' + prevTxt + (l.pack ? ' · ' + l.pack + ' per ' + esc(l.packName.replace(/s$/, '')) : '') + '</small></div>' +
        '<div class="sin' + (l.pack ? ' two' : '') + '">' + inputs + '</div>' + lineTools(l) + '</div>';
    }

    api.app.innerHTML =
      '<div class="sum" id="prog"></div>' +
      '<label class="f">Count date</label><input type="date" id="cdate" value="' + esc(d.date) + '" max="' + api.today() + '">' +
      (d.replaces ? '<div class="warn">You’re changing the count you submitted on <b>' + esc(d.date) + '</b>. Submitting replaces it.</div>'
        : blank && lastEv ? '<div class="warn">Found something after submitting? <a href="#" id="reopen">Change the count from ' + esc(lastEv.data.date) + '</a></div>' : '') +
      '<p class="muted">Leave a line blank if you didn’t count it. Type 0 if there’s none. “same” fills in what the app expects; use it for things you know haven’t changed.</p>' +
      '<div class="chips">' + groups.map(function (g, i) { return '<a href="#" data-jump="' + i + '">' + esc(g.spot) + '</a>'; }).join('') + '</div>' +
      groups.map(function (g, i) {
        var canFill = g.lines.some(function (l) { return expect[l.id] != null && lineQty(l, d.v[l.id]) == null && !d.off[l.id]; });
        return '<h2 id="spot' + i + '">' + esc(g.spot) + '</h2>' +
          (canFill ? '<p style="margin:-4px 0 8px"><a href="#" data-fillspot="' + i + '">Fill the blanks here with “same”</a></p>' : '') +
          (g.lines.length ? '<div class="card">' + g.lines.map(lineHtml).join('') +
            (area === 'brewery' && g.spot === 'Walk-in cooler' ? '<div class="newitem"><input id="addbeer" placeholder="Beer not listed? Name"><button class="small-btn" id="addbeerbtn">Add</button></div>' : '') +
            '</div>' : '<p class="muted">Nothing listed here yet.</p>');
      }).join('') +
      '<div id="msg"></div><button class="big" id="submit" style="margin-top:18px">Submit count</button>' +
      '<button class="big alt" id="discard">Start over</button>';

    function progress() {
      var done = 0;
      groups.forEach(function (g) { g.lines.forEach(function (l) { if (lineQty(l, d.v[l.id]) != null) done++; }); });
      $('#prog').innerHTML = '<div class="grid"><div><div class="n">' + done + ' / ' + total + '</div><div class="l">lines counted · saved on this phone</div></div></div>';
      return done;
    }
    $$('[data-id]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        inp.value = inp.value.replace(/[^0-9.]/g, '');
        var id = inp.getAttribute('data-id'), part = inp.getAttribute('data-part');
        var v = d.v[id] || {};
        if (part === 'g') { v.g = v.g || []; v.g[+inp.getAttribute('data-i')] = inp.value; }
        else v[part] = inp.value;
        var gs = (v.g || []).filter(function (x) { return x !== '' && x != null; });
        if ((v.q == null || v.q === '') && (v.p == null || v.p === '') && (v.l == null || v.l === '') &&
          (v.f == null || v.f === '') && !gs.length) delete d.v[id];
        else d.v[id] = v;
        saveDraft(area, d); progress();
        var calc = $('[data-calc="' + id + '"]');
        if (calc) {
          var line = null;
          groups.forEach(function (g) { g.lines.forEach(function (l) { if (l.id === id) line = l; }); });
          var q = line && d.v[id] ? lineQty(line, d.v[id]) : null;
          calc.textContent = q != null ? '= ' + show(q) + ' bottles' : (d.v[id] ? 'needs bottle weights' : '');
        }
      });
    });
    $$('[data-more]').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        var id = b.getAttribute('data-more'), v = d.v[id] || (d.v[id] = {});
        v.g = (v.g && v.g.length ? v.g : ['']).concat(['']);
        saveDraft(area, d); api.render();
      });
    });
    $$('[data-same]').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        var id = a.getAttribute('data-same');
        groups.forEach(function (g) { g.lines.forEach(function (l) { if (l.id === id) d.v[id] = fill(l, expect[id]); }); });
        saveDraft(area, d); api.render(); var el = $('[data-line="' + id + '"]'); if (el) el.scrollIntoView({ block: 'center' });
      });
    });
    $$('[data-fillspot]').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        var g = groups[+a.getAttribute('data-fillspot')];
        g.lines.forEach(function (l) { if (expect[l.id] != null && lineQty(l, d.v[l.id]) == null && !d.off[l.id]) d.v[l.id] = fill(l, expect[l.id]); });
        saveDraft(area, d); api.render(); var el = document.getElementById('spot' + a.getAttribute('data-fillspot')); if (el) el.scrollIntoView();
      });
    });
    $$('[data-off]').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        var id = a.getAttribute('data-off');
        if (d.off[id]) delete d.off[id]; else { d.off[id] = true; delete d.v[id]; }
        saveDraft(area, d); api.render(); var el = $('[data-line="' + id + '"]'); if (el) el.scrollIntoView({ block: 'center' });
      });
    });
    var ab = $('#addbeerbtn');
    if (ab) ab.addEventListener('click', function () {
      var name = $('#addbeer').value.trim().replace(/\s+/g, ' ');
      if (!name) return;
      name = name.replace(/(^|\s)([a-z])/g, function (m, s, c) { return s + c.toUpperCase(); }); // glory days -> Glory Days
      if (d.extra.indexOf(name) < 0) d.extra.push(name);
      saveDraft(area, d); api.render();
    });
    var ro = $('#reopen');
    if (ro) ro.addEventListener('click', function (ev) {
      ev.preventDefault();
      var nd = { date: lastEv.data.date, v: {}, off: {}, extra: [], replaces: lastEv.id };
      var byId = {};
      groups.forEach(function (g) { g.lines.forEach(function (l) { byId[l.id] = l; }); });
      (lastEv.data.lines || []).forEach(function (x) {
        var l = byId[x.item];
        if (!l) { var p = String(x.item).split(':'); if (p[0] === 'beer' && nd.extra.indexOf(p[1]) < 0) nd.extra.push(p[1]); return; }
        nd.v[x.item] = l.weigh && x.full != null ? { f: String(x.full), g: (x.openG || []).map(String) } : fill(l, x.qty);
      });
      // lines of beers that weren't on the list come back through "extra"; fill them on the next render
      nd.pending = (lastEv.data.lines || []).filter(function (x) { return !byId[x.item]; }).map(function (x) { return [x.item, x.qty]; });
      saveDraft(area, nd); api.render();
    });
    if (d.pending && d.pending.length) {
      var byId2 = {};
      groups.forEach(function (g) { g.lines.forEach(function (l) { byId2[l.id] = l; }); });
      d.pending.forEach(function (x) { if (byId2[x[0]]) d.v[x[0]] = fill(byId2[x[0]], x[1]); });
      delete d.pending; saveDraft(area, d); api.render(); return {};
    }
    $('#cdate').addEventListener('change', function (e) { d.date = e.target.value; saveDraft(area, d); });
    $$('[data-jump]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var el = document.getElementById('spot' + a.getAttribute('data-jump'));
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      });
    });
    $('#discard').addEventListener('click', function () {
      if (confirm('Clear everything typed in this count?')) { api.LS.set(draftKey(area), null); api.render(); }
    });
    $('#submit').addEventListener('click', function () {
      var lines = [], noWeights = [];
      groups.forEach(function (g) {
        g.lines.forEach(function (l) {
          var v = d.v[l.id], q = lineQty(l, v);
          if (q == null && l.weigh && v) { noWeights.push(l.name); return; }
          if (q == null) return;
          var line = { item: l.id, name: l.name, spot: g.spot, qty: q, unit: l.unit };
          if (l.weigh) { // keep what was typed, so the weighing can be checked later
            line.full = n(v.f); line.openG = (v.g || []).filter(function (x) { return x !== '' && x != null; }).map(n);
            var w = CB.bottleWeights(api.state(), l.weigh); if (w) { line.emptyG = w.emptyG; line.fullG = w.fullG; }
          }
          lines.push(line);
        });
      });
      if (noWeights.length) {
        $('#msg').innerHTML = '<div class="err">Open bottles were weighed but these have no bottle weights yet: ' + noWeights.map(esc).join(', ') +
          '. Tap <a href="#bottles">Bottle weights</a> first (your count is kept).</div>';
        return;
      }
      // Louise, Dec 22, 2026: when Alley counts well short of what we expected (Material Flows' figure:
      // last count + receipts − sales, in the Items tab), ask her why right here, and keep the answer with the count.
      if (area === 'taproom') {
        var expd = {};
        api.items().forEach(function (it) {
          if (it.area !== 'taproom' || it.expected == null || !it.expectedAt) return;
          if (it.expectedAt > d.date || CB.daysBetween(it.expectedAt, d.date) > 3) return; // too old to compare
          expd[it.id] = it;
        });
        var gaps = lines.filter(function (l) {
          var it = expd[l.item]; if (!it) return false;
          var short = it.expected - l.qty;
          if (short <= 0) return false; // more than expected: usually a shop not on the books yet
          var bottle = (it.spot === 'Spirits shelf' || it.spot === 'Wine & cider') && it.unit === 'bottles';
          return bottle ? short >= 1 : short >= 2 && short > 0.2 * it.expected;
        });
        d.why = d.why || {};
        if (gaps.length && !d.whyAsked) {
          $('#msg').innerHTML = '<div class="warn"><b>A few counts are well below what we expected.</b> Count them again if you can. ' +
            'Then tell us what happened (spills, comps, breakage, used for an event, a miscount, or “don’t know”).</div>' +
            '<div class="card">' + gaps.map(function (l) {
              var it = expd[l.item];
              return '<div style="padding:8px 0;border-bottom:1px solid var(--line)"><b>' + esc(l.name) + '</b><br>We expected <b>' + show(it.expected) + '</b> ' + esc(l.unit) +
                '. You counted <b>' + show(l.qty) + '</b>. Why is there such a big difference?' +
                '<input data-why="' + esc(l.item) + '" value="' + esc(d.why[l.item] || '') + '" placeholder="What happened?" style="margin-top:6px"></div>';
            }).join('') + '</div><button class="big" id="whysend">Submit count with these answers</button>';
          $$('[data-why]').forEach(function (inp) {
            inp.addEventListener('input', function () { d.why[inp.getAttribute('data-why')] = inp.value; saveDraft(area, d); });
          });
          $('#whysend').addEventListener('click', function () {
            var blank = gaps.filter(function (l) { return !(d.why[l.item] || '').trim(); });
            if (blank.length && !confirm(blank.length + ' without an answer. Submit anyway?')) return;
            d.whyAsked = true; saveDraft(area, d); $('#submit').click();
          });
          $('#msg').scrollIntoView();
          return;
        }
        lines.forEach(function (l) {
          var it = expd[l.item]; if (!it) return;
          l.expected = it.expected;
          if ((d.why[l.item] || '').trim()) l.why = d.why[l.item].trim();
        });
      }
      var offs = Object.keys(d.off);
      if (!lines.length && !offs.length) { $('#msg').innerHTML = '<div class="err">Nothing has been counted yet.</div>'; return; }
      if (!d.date || d.date > api.today()) { $('#msg').innerHTML = '<div class="err">Pick the count date.</div>'; return; }
      var missing = total - lines.length - offs.length;
      if (missing && !confirm(missing + ' lines are blank and will show as “not counted”. Submit anyway?')) return;
      var names = {};
      groups.forEach(function (g) { g.lines.forEach(function (l) { names[l.id] = l.name; }); });
      offs.forEach(function (id) { api.addEvent('item_off', { area: area, item: id, name: names[id] || id, date: d.date }); });
      if (!lines.length) { api.LS.set(draftKey(area), null); go('#stockrecent'); return; }
      var data = { area: area, date: d.date, lines: lines };
      if (d.replaces) data.replaces = d.replaces;
      var e = api.addEvent('count', data);
      api.LS.set(draftKey(area), null);
      go('#stocksaved/' + e.id);
    });
    progress();
    return {};
  };

  // ---------- shopping list (taproom) ----------
  // Louise, Dec 22, 2026: after the taproom count, a list by store that Alley can paste into Notes.
  // Buy = Keep on hand − counted (never below 0). "Shop at" and "Keep on hand" come from the Items tab;
  // a change made on this screen is kept on this phone (cb.shop) until it is put in the Sheet.
  var VENDORS = ['Hometown Minimart', 'Coldstream', "Bishop's Cellar", 'NSLC', 'Superstore / Sobeys', 'Sysco']; // Sysco: washroom supplies (Louise, Dec 22)
  function vendorOf(shop) { return VENDORS.indexOf(shop) >= 0 ? shop : 'Other'; }
  screens.shop = function () {
    api.setHeader('Shopping list', true);
    if (areasFor(api.role()).indexOf('taproom') < 0) { go('#stock'); return {}; }
    var s = api.state(), last = CB.lastCounts(s, 'taproom'), mine = api.LS.get('cb.shop', {}) || {};
    var countDate = Object.keys(last).map(function (k) { return last[k].date; }).sort().pop() || '';
    var buy = api.LS.get('cb.shopBuy', null);
    if (!buy || buy.date !== countDate) buy = { date: countDate, v: {} };
    var lines = api.items().filter(function (it) { return it.area === 'taproom'; }).map(function (it) {
      var o = mine[it.id] || {};
      var keep = o.keep !== undefined ? o.keep : (it.keep == null ? null : it.keep);
      var shop = o.shop !== undefined ? o.shop : (it.shop || '');
      var have = last[it.id] ? n(last[it.id].qty) : null;
      var auto = keep != null && have != null ? Math.max(0, Math.ceil(keep - have)) : null;
      return { id: it.id, name: it.name, unit: it.unit, shop: shop, keep: keep, have: have, auto: auto, order: it.order };
    }).filter(function (l) { return l.shop; }).sort(function (a, b) { return a.order - b.order; });
    function qty(l) { var v = buy.v[l.id]; return v != null && v !== '' ? n(v) : (l.auto || 0); }
    function listText() {
      var out = ['Candid shopping list' + (countDate ? ' (count ' + countDate + ')' : '')];
      VENDORS.concat(['Other']).forEach(function (v) {
        var ls = lines.filter(function (l) { return vendorOf(l.shop) === v && qty(l) > 0; });
        if (!ls.length) return;
        out.push('', v.toUpperCase());
        ls.forEach(function (l) { out.push('- ' + l.name + ': ' + show(qty(l)) + ' ' + l.unit); });
      });
      return out.length > 1 ? out.join('\n') : 'Nothing to buy.';
    }
    var noKeep = lines.filter(function (l) { return l.keep == null; }).length;
    var opts = function (cur) {
      return VENDORS.concat(['Other']).map(function (x) { return '<option' + (x === vendorOf(cur) ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    };
    api.app.innerHTML = (countDate ? '<p class="muted">From the taproom count of <b>' + esc(countDate) + '</b>. Buy = keep on hand − counted. Change any Buy number before you copy.</p>'
        : '<div class="warn">No taproom count yet. Do the count first, then come back.</div>') +
      (noKeep ? '<div class="warn">' + noKeep + ' items have no <b>Keep</b> number yet. Type how many you want on the shelf after a shop (about 2 weeks’ worth). This phone remembers it.</div>' : '') +
      '<button class="big" id="copy">Copy list for Notes</button><div id="copied"></div>' +
      VENDORS.concat(['Other']).map(function (v) {
        var ls = lines.filter(function (l) { return vendorOf(l.shop) === v; });
        if (!ls.length) return '';
        return '<h2>' + esc(v) + '</h2><div class="card">' + ls.map(function (l) {
          var bv = buy.v[l.id];
          return '<div class="sline"><div class="sname">' + esc(l.name) +
            '<small>Have ' + (l.have == null ? '—' : show(l.have)) + ' ' + esc(l.unit) +
            ' · Keep <input class="mini" data-keep="' + esc(l.id) + '" inputmode="decimal" value="' + (l.keep == null ? '' : l.keep) + '"></small>' +
            '<small><select class="mini" data-shop="' + esc(l.id) + '">' + opts(l.shop) + '</select></small></div>' +
            '<div class="sin"><input data-buy="' + esc(l.id) + '" inputmode="decimal" placeholder="Buy" value="' +
            (bv != null && bv !== '' ? esc(bv) : (l.auto ? l.auto : '')) + '" aria-label="Buy ' + esc(l.name) + '"></div></div>';
        }).join('') + '</div>';
      }).join('') +
      '<h2>The list</h2><textarea id="txt" rows="10" readonly>' + esc(listText()) + '</textarea>' +
      '<p class="muted">A Keep number or store changed here is used next time on this phone. To make it permanent for everyone, it goes in the Items tab (“Shop at”, “Keep on hand”).</p>';
    function refresh() { $('#txt').value = listText(); }
    $$('[data-buy]').forEach(function (inp) {
      inp.addEventListener('input', function () { buy.v[inp.getAttribute('data-buy')] = inp.value; api.LS.set('cb.shopBuy', buy); refresh(); });
    });
    $$('[data-keep]').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var id = inp.getAttribute('data-keep'); mine[id] = mine[id] || {};
        mine[id].keep = inp.value === '' ? null : n(inp.value); api.LS.set('cb.shop', mine);
        delete buy.v[id]; api.LS.set('cb.shopBuy', buy); api.render();
      });
    });
    $$('[data-shop]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var id = sel.getAttribute('data-shop'); mine[id] = mine[id] || {}; mine[id].shop = sel.value;
        api.LS.set('cb.shop', mine); api.render();
      });
    });
    $('#copy').addEventListener('click', function () {
      var t = listText(), ta = $('#txt');
      var ok = function () { $('#copied').innerHTML = '<div class="warn">Copied. Open Notes, start a new note and paste.</div>'; };
      var old = function () { ta.removeAttribute('readonly'); ta.select(); document.execCommand('copy'); ta.setAttribute('readonly', ''); ok(); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok, old); else old();
    });
    return {};
  };

  // ---------- item picker shared by give-away and move ----------
  function pickable(areas) {
    var out = [];
    areas.forEach(function (a) {
      countList(a).forEach(function (g) {
        g.lines.forEach(function (l) {
          if (l.id.indexOf('tank:') === 0) return;
          out.push({ id: l.id, name: l.name, unit: l.unit, area: a, spot: g.spot, beer: l.beer, fmt: l.fmt });
        });
      });
    });
    var seen = {};
    return out.filter(function (o) { var k = o.id; if (seen[k]) return false; seen[k] = 1; return true; });
  }
  function pickerHtml() {
    return '<label class="f">What</label><input id="find" placeholder="Type to search, e.g. Party Line 473" autocapitalize="off">' +
      '<div class="card" id="picks" style="max-height:260px;overflow:auto"></div><div id="picked"></div>';
  }
  function wirePicker(list, onPick) {
    function draw(q) {
      q = (q || '').toLowerCase();
      var hits = list.filter(function (o) { return !q || o.name.toLowerCase().indexOf(q) >= 0; }).slice(0, 40);
      $('#picks').innerHTML = hits.map(function (o, i) {
        return '<div class="list-item" data-pick="' + list.indexOf(o) + '"><div>' + esc(o.name) +
          '<br><span class="muted">' + esc(CB.AREAS[o.area].label) + ' · ' + esc(o.spot) + '</span></div></div>';
      }).join('') || '<p class="muted">No match.</p>';
      $$('[data-pick]').forEach(function (el) {
        el.addEventListener('click', function () {
          var o = list[+el.getAttribute('data-pick')];
          $('#picked').innerHTML = '<div class="warn" style="border-color:var(--ok);background:#eef7ef"><b>' + esc(o.name) + '</b> (' + esc(o.unit) + ')</div>';
          onPick(o);
        });
      });
    }
    $('#find').addEventListener('input', function (e) { draw(e.target.value); });
    draw('');
  }

  // ---------- give away / write off ----------
  screens.giveaway = function () {
    api.setHeader('Give away / write off', true);
    var areas = areasFor(api.role());
    var f = { item: null, reason: '' };
    api.app.innerHTML = pickerHtml() +
      '<label class="f">How many</label><input id="qty" inputmode="decimal" placeholder="e.g. 4">' +
      '<label class="f">Why</label><div class="chips" id="reasons">' + CB.ADJUST_REASONS.map(function (r) {
        return '<a href="#" data-r="' + esc(r) + '">' + esc(r) + '</a>';
      }).join('') + '</div>' +
      '<label class="f">Okayed by</label><input id="ok" placeholder="e.g. Louise">' +
      '<label class="f">Note (who it went to, what happened)</label><input id="note">' +
      '<label class="f">Date</label><input type="date" id="date" value="' + api.today() + '" max="' + api.today() + '">' +
      '<div id="msg"></div><button class="big" id="save" style="margin-top:18px">Save</button>';
    wirePicker(pickable(areas), function (o) { f.item = o; });
    $$('[data-r]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault(); f.reason = a.getAttribute('data-r');
        $$('[data-r]').forEach(function (x) { x.classList.toggle('on', x === a); });
      });
    });
    $('#save').addEventListener('click', function () {
      var q = parseFloat($('#qty').value), errs = [];
      if (!f.item) errs.push('Pick what was given away or written off.');
      if (!(q > 0)) errs.push('Enter how many.');
      if (!f.reason) errs.push('Pick a reason.');
      if (f.reason === 'Other' && !$('#note').value.trim()) errs.push('Say what happened in the note.');
      if (errs.length) { $('#msg').innerHTML = '<div class="err">' + errs.map(esc).join('<br>') + '</div>'; return; }
      var e = api.addEvent('adjust', { area: f.item.area, item: f.item.id, name: f.item.name, unit: f.item.unit, qty: q,
        reason: f.reason, approvedBy: $('#ok').value.trim(), note: $('#note').value.trim(), date: $('#date').value });
      go('#stocksaved/' + e.id);
    });
    return {};
  };

  // ---------- move stock (beer between walk-in, retail fridge, market) ----------
  // "#movestock/tap" = a full keg from the walk-in onto the taproom taps.
  screens.movestock = function (preset) {
    var tap = preset === 'tap';
    api.setHeader(tap ? 'Keg on tap' : 'Move stock', true);
    var roleAreas = areasFor(api.role());
    var places = Object.keys(PLACES);
    var f = { item: null, from: 'Walk-in cooler', to: tap ? 'On tap (taproom)' : 'Retail fridge' };
    var beers = [];
    CB.beerNames(api.state()).forEach(function (beer) {
      (tap ? ['k20', 'k50', 'k58'] : ['c473', 'c355', 'k20', 'k50', 'k58']).forEach(function (fk) {
        var fm = fmt(fk);
        beers.push({ id: CB.beerItemId(beer, fk), name: beer + ' — ' + fm.label, unit: fm.unit, area: 'brewery', spot: 'beer', pack: fm.pack });
      });
    });
    function sel(id, val) {
      return '<select id="' + id + '">' + places.map(function (p) { return '<option' + (p === val ? ' selected' : '') + '>' + p + '</option>'; }).join('') + '</select>';
    }
    api.app.innerHTML = pickerHtml() +
      (tap ? '<label class="f">How many kegs</label><input id="loose" inputmode="numeric" value="1"><input id="packs" type="hidden" value="">'
        : '<label class="f">How many</label><div class="row-btns"><input id="packs" inputmode="decimal" placeholder="flats" style="flex:1 1 40%">' +
          '<input id="loose" inputmode="decimal" placeholder="loose cans / kegs" style="flex:1 1 40%"></div>') +
      '<label class="f">From</label>' + sel('from', f.from) + '<label class="f">To</label>' + sel('to', f.to) +
      '<label class="f">Date</label><input type="date" id="date" value="' + api.today() + '" max="' + api.today() + '">' +
      '<div id="msg"></div><button class="big" id="save" style="margin-top:18px">Save move</button>';
    wirePicker(beers, function (o) { f.item = o; });
    $('#save').addEventListener('click', function () {
      var from = $('#from').value, to = $('#to').value, errs = [];
      var q = (f.item && f.item.pack ? n($('#packs').value) * f.item.pack : 0) + n($('#loose').value);
      if (!f.item) errs.push('Pick the beer and format.');
      if (!(q > 0)) errs.push('Enter how many.');
      if (from === to) errs.push('From and To are the same place.');
      if (roleAreas.indexOf(PLACES[from]) < 0 && roleAreas.indexOf(PLACES[to]) < 0) errs.push('Your code can’t record moves between those places.');
      if (errs.length) { $('#msg').innerHTML = '<div class="err">' + errs.map(esc).join('<br>') + '</div>'; return; }
      var e = api.addEvent('move', { item: f.item.id, name: f.item.name, unit: f.item.unit, qty: q, from: from, to: to,
        fromArea: PLACES[from], toArea: PLACES[to], date: $('#date').value });
      go('#stocksaved/' + e.id);
    });
    return {};
  };

  function describe(e) {
    var d = e.data || {};
    if (e.type === 'count') return CB.AREAS[d.area].label + ' count, ' + (d.lines || []).length + ' lines';
    if (e.type === 'adjust') return d.reason + ': ' + show(d.qty) + ' ' + d.unit + ' ' + d.name;
    if (e.type === 'move') return 'Moved ' + show(d.qty) + ' ' + d.unit + ' ' + d.name + ', ' + d.from + ' → ' + d.to;
    if (e.type === 'item_off') return 'Taken off the ' + CB.AREAS[d.area].label + ' list: ' + d.name;
    if (e.type === 'count' && d.replaces) return CB.AREAS[d.area].label + ' count (changed), ' + (d.lines || []).length + ' lines';
    if (e.type === 'bottle') return 'Bottle weights: ' + d.name + ', empty ' + d.emptyG + ' g, full ' + d.fullG + ' g';
    if (e.type === 'keg_out' || e.type === 'keg_back') return (e.type === 'keg_out' ? 'Kegs delivered to ' : 'Kegs picked up from ') + d.customer + ': ' + kegText(d);
    return e.type;
  }

  screens.stocksaved = function (eid) {
    api.setHeader('Saved', false);
    var e = api.allEvents().filter(function (x) { return x.id === eid; })[0];
    if (!e) { go('#stock'); return {}; }
    var undone = !!api.state().voided[eid];
    var tapCount = e.type === 'count' && e.data && e.data.area === 'taproom';
    api.app.innerHTML = undone
      ? '<div class="done"><div class="tick" style="color:var(--bad)">↺</div><h2>Undone</h2></div><button class="big" data-go="#stock">Back to stock</button>'
      : '<div class="done"><div class="tick">✓</div><h2>Saved</h2><p>' + esc(describe(e)) + '</p><p class="muted">' +
        (api.isPending(eid) ? 'Saved on this phone. It will send when there is wifi.' : 'Sent to the Sheet.') + '</p></div>' +
        (tapCount ? '<button class="big" data-go="#shop">Make my shopping list</button>' : '') +
        '<button class="big' + (tapCount ? ' alt' : '') + '" data-go="#stock">Done</button><button class="big alt" id="undo">Undo — I made a mistake</button>';
    api.wireGo();
    var u = $('#undo');
    if (u) u.addEventListener('click', function () { api.addEvent('void', { target: eid }); api.render(); });
    return { refreshOnSync: true };
  };

  var STOCK_LIST = { count: 1, adjust: 1, move: 1, bottle: 1, keg_out: 1, keg_back: 1, item_off: 1 };
  var KEG_LABEL = { k20: '20 L', k50: '50 L', k58: '58.6 L' };
  function kegText(d) {
    var parts = CB.KEG_KEYS.filter(function (k) { return n(d[k]); }).map(function (k) { return n(d[k]) + ' × ' + KEG_LABEL[k]; });
    return parts.join(', ') || 'none';
  }

  // ---------- bottle weights (spirits) ----------
  screens.bottles = function () {
    api.setHeader('Bottle weights', true);
    var s = api.state();
    var list = api.items().filter(function (it) { return it.area === 'taproom' && weighable(it); })
      .sort(function (a, b) { return a.order - b.order; });
    api.app.innerHTML =
      '<div class="card"><b>Do this once for each spirit</b>, and again if the brand or bottle changes.' +
      '<ol style="margin:8px 0 0 20px;padding:0"><li>Weigh a <b>full, sealed</b> bottle.</li>' +
      '<li>Weigh an <b>empty</b> one, rinsed and dry, with the same pourer on it.</li>' +
      '<li>On the count, weigh each open bottle <b>with its pourer on</b>.</li></ol>' +
      '<p class="muted" style="margin-bottom:0">Grams, from the bar scale.</p></div>' +
      (list.length ? list.map(function (it) {
        var w = CB.bottleWeights(s, it) || {};
        return '<div class="card"><div class="sname">' + esc(it.name) + '</div><div class="g2">' +
          '<div><label class="f">Empty g</label><input inputmode="decimal" data-w="' + esc(it.id) + '" data-k="emptyG" value="' + esc(w.emptyG || '') + '"></div>' +
          '<div><label class="f">Full g</label><input inputmode="decimal" data-w="' + esc(it.id) + '" data-k="fullG" value="' + esc(w.fullG || '') + '"></div>' +
          '</div></div>';
      }).join('') : '<p class="muted">No spirits on the taproom list.</p>') +
      '<div id="msg"></div><button class="big" id="save">Save weights</button>';
    $('#save').addEventListener('click', function () {
      var errs = [], saves = [];
      list.forEach(function (it) {
        var e = $('[data-w="' + it.id + '"][data-k="emptyG"]').value.trim(), f = $('[data-w="' + it.id + '"][data-k="fullG"]').value.trim();
        if (e === '' && f === '') return;
        var old = CB.bottleWeights(s, it) || {};
        if (n(e) === old.emptyG && n(f) === old.fullG) return;
        if (!(n(e) > 0) || !(n(f) > n(e))) { errs.push(it.name + ': full must be heavier than empty.'); return; }
        saves.push({ area: 'taproom', item: it.id, name: it.name, emptyG: n(e), fullG: n(f), date: api.today() });
      });
      if (errs.length) { $('#msg').innerHTML = '<div class="err">' + errs.map(esc).join('<br>') + '</div>'; return; }
      if (!saves.length) { $('#msg').innerHTML = '<div class="warn">Nothing changed.</div>'; return; }
      var last;
      saves.forEach(function (x) { last = api.addEvent('bottle', x); });
      go('#stocksaved/' + last.id);
    });
    return {};
  };

  // ---------- kegs out at customers ----------
  // Deliveries come from the invoices (Material Flows' weekly pass); Bryan logs pickups, and any delivery with no invoice.
  screens.kegs = function () {
    api.setHeader('Kegs out', true);
    var s = api.state(), bal = CB.kegBalances(s), tot = { k20: 0, k50: 0, k58: 0 };
    bal.forEach(function (c) { CB.KEG_KEYS.forEach(function (k) { tot[k] += c[k]; }); });
    api.app.innerHTML =
      '<div class="sum"><div class="grid">' + CB.KEG_KEYS.map(function (k) {
        return '<div><div class="n">' + tot[k] + '</div><div class="l">' + KEG_LABEL[k] + ' out</div></div>';
      }).join('') + '</div></div>' +
      '<div class="row-btns"><button class="big" data-go="#kegmove/back">Picked up empties</button>' +
      '<button class="big alt" data-go="#kegmove/out">Delivered</button></div>' +
      (bal.length ? '<div class="card">' + bal.map(function (c) {
        var days = c.since ? CB.daysBetween(c.since, api.today()) : null;
        return '<div class="list-item"><div><b>' + esc(c.customer) + '</b><br><span class="muted">' + kegText(c) +
          (days != null ? ' · out since ' + esc(c.since) + ' (' + days + ' days)' : '') + '</span></div>' +
          '<button class="small-btn" data-go="#kegmove/back/' + encodeURIComponent(c.customer) + '">Pickup</button></div>';
      }).join('') + '</div>' : '<p class="muted">No kegs out on record.</p>') +
      '<p class="muted">Deliveries are added from the invoices each week. Log a delivery here only if there’s no invoice (a loaner, an event).</p>';
    api.wireGo();
    return { refreshOnSync: true };
  };

  screens.kegmove = function (kind, who) {
    var out = kind === 'out';
    api.setHeader(out ? 'Kegs delivered' : 'Empties picked up', true);
    var s = api.state(), names = Object.keys(s.kegsOut).map(function (k) { return s.kegsOut[k].customer; }).sort();
    api.app.innerHTML =
      '<label class="f">Customer</label><input id="cust" list="custs" value="' + esc(who || '') + '" autocomplete="off">' +
      '<datalist id="custs">' + names.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>' +
      CB.KEG_KEYS.map(function (k) {
        return '<div class="count"><div class="lbl">' + KEG_LABEL[k] + '</div><button data-dn="' + k + '">−</button>' +
          '<input inputmode="numeric" id="' + k + '" value="0"><button data-up="' + k + '">+</button></div>';
      }).join('') +
      (out ? '<label class="f">Why no invoice? (loaner, event…)</label><input id="note">'
        : '<label class="f">Note (optional)</label><input id="note">') +
      '<label class="f">Date</label><input type="date" id="date" value="' + api.today() + '" max="' + api.today() + '">' +
      '<div id="msg"></div><button class="big" id="save" style="margin-top:18px">Save</button>';
    CB.KEG_KEYS.forEach(function (k) {
      $('[data-up="' + k + '"]').addEventListener('click', function () { $('#' + k).value = n($('#' + k).value) + 1; });
      $('[data-dn="' + k + '"]').addEventListener('click', function () { $('#' + k).value = Math.max(0, n($('#' + k).value) - 1); });
    });
    $('#save').addEventListener('click', function () {
      var d = { customer: $('#cust').value.trim(), note: $('#note').value.trim(), date: $('#date').value }, errs = [];
      CB.KEG_KEYS.forEach(function (k) { d[k] = Math.max(0, Math.round(n($('#' + k).value))); });
      if (!d.customer) errs.push('Who is it?');
      if (!(d.k20 + d.k50 + d.k58)) errs.push('Enter how many kegs.');
      if (out && !d.note) errs.push('Say why there’s no invoice.');
      if (!out) {
        var c = s.kegsOut[d.customer.toLowerCase()];
        CB.KEG_KEYS.forEach(function (k) {
          if (d[k] > (c ? c[k] : 0)) errs.push('The app shows ' + (c ? c[k] : 0) + ' × ' + KEG_LABEL[k] + ' at ' + d.customer + '. Saving anyway will show a minus until the delivery is added.');
        });
        if (errs.length && errs.every(function (x) { return x.indexOf('The app shows') === 0; }) && !$('#msg').dataset.warned) {
          $('#msg').dataset.warned = '1';
          $('#msg').innerHTML = '<div class="warn">' + errs.map(esc).join('<br>') + '<br>Tap Save again to keep it.</div>'; return;
        }
        errs = errs.filter(function (x) { return x.indexOf('The app shows') !== 0; });
      }
      if (errs.length) { $('#msg').innerHTML = '<div class="err">' + errs.map(esc).join('<br>') + '</div>'; return; }
      var e = api.addEvent(out ? 'keg_out' : 'keg_back', d);
      go('#stocksaved/' + e.id);
    });
    return {};
  };

  screens.stockrecent = function () {
    api.setHeader('Recent stock entries', true);
    var list = api.state().events.filter(function (e) { return STOCK_LIST[e.type]; }).slice(-30).reverse();
    api.app.innerHTML = list.length ? '<div class="card">' + list.map(function (e) {
      return '<div class="list-item"><div>' + esc(describe(e)) + '<br><span class="muted">' + esc((e.data && e.data.date) || '') +
        (e.by ? ' · ' + esc(e.by) : '') + (api.isPending(e.id) ? ' · <b>waiting to send</b>' : '') +
        '</span></div><button class="small-btn" data-undo="' + e.id + '">Undo</button></div>';
    }).join('') + '</div>' : '<p class="muted">Nothing yet.</p>';
    $$('[data-undo]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (confirm('Cancel this entry? It stays in the log, marked as undone.')) { api.addEvent('void', { target: b.getAttribute('data-undo') }); api.render(); }
      });
    });
    return { refreshOnSync: true };
  };
};
