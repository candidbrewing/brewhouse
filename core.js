// Candid Brewhouse — shared rules. Used by the phone app AND by the Google Apps Script
// that writes the Sheet, so both sides always compute the same numbers.
//
// Everything Bryan does is saved as an "event" (new batch, packaging run, dump, ...).
// The current state of every tank is worked out by replaying the events in order.

var CB = (function () {
  // Package sizes. A "20 L" keg is filled to 19.5 L — do not change without asking Louise.
  var SIZES = [
    { key: 'c355', label: '355 mL cans', litres: 0.355, step: 24 },
    { key: 'c473', label: '473 mL cans', litres: 0.473, step: 24 },
    { key: 'k20', label: '20 L kegs', litres: 19.5, step: 1 },
    { key: 'k50', label: '50 L kegs', litres: 50, step: 1 },
    { key: 'k58', label: '58.6 L kegs', litres: 58.6, step: 1 },
  ];

  // excise: false = logged but kept off the CRA excise list (Louise, 2026-09-28).
  var BEERS = [
    { name: 'Big League', excise: true },
    { name: 'Bella', excise: true },
    { name: 'Golden Pig', excise: true },
    { name: 'Town Crier', excise: true },
    { name: 'Rusty', excise: true },
    { name: 'Big Poppa', excise: true },
    { name: 'Little Rippa', excise: true },
    { name: 'Party Line', excise: true },
    { name: 'Humdinger', excise: true },
    { name: 'Lemonade Wave', excise: false },
    { name: 'Sparkling Water', excise: false },
  ];

  // Any FV can condition; brites never ferment.
  var TANKS = ['FV1', 'FV2', 'FV3', 'FV4', 'FV5', 'FV6', 'BBT#1', 'BBT#2', 'BBT#3'];

  // Tank size in hL (Louise: 3 x 20 and 3 x 10 FVs; 2 x 10 and 1 x 20 brites).
  // The 20s: FV4, FV5, FV6 (Louise, 2026-09-28) and BBT#1.
  var TANK_HL = { FV1: 10, FV2: 10, FV3: 10, FV4: 20, FV5: 20, FV6: 20, 'BBT#1': 20, 'BBT#2': 10, 'BBT#3': 10 };

  function round(n, dp) {
    var f = Math.pow(10, dp);
    return Math.round((n + Number.EPSILON) * f) / f;
  }

  // A volume Bryan didn't measure is null ("not recorded"), never a guessed number.
  function vol(v) { return v === '' || v == null ? null : num(v); }

  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : 0;
  }

  // hL = (cans355 x 0.355 + cans473 x 0.473 + kegs20 x 19.5 + kegs50 x 50 + kegs58 x 58.6) / 100
  function hlOf(counts) {
    var litres = 0;
    SIZES.forEach(function (s) { litres += num(counts[s.key]) * s.litres; });
    return round(litres / 100, 4);
  }

  function beerIsExcise(name) {
    for (var i = 0; i < BEERS.length; i++) if (BEERS[i].name === name) return BEERS[i].excise;
    return true; // an unknown beer counts until Louise says otherwise
  }

  function validBatch(b) { return /^\d{5}$/.test(String(b)); }

  // ---------- units ----------
  // How many of the stock unit one entry unit is worth, e.g. stock in kg, entered in g -> 0.001.
  var UNIT_FAMILY = { kg: { kg: 1, g: 0.001 }, g: { g: 1, kg: 1000 }, L: { L: 1, mL: 0.001 }, mL: { mL: 1, L: 1000 } };
  function entryUnits(stockUnit) { var f = UNIT_FAMILY[stockUnit]; return f ? Object.keys(f) : [stockUnit]; }
  // Amount in "unit" -> amount in the item's stock unit; null when the two don't convert (never guessed).
  function toStockUnit(qty, unit, stockUnit) {
    if (qty === '' || qty == null) return null;
    if (unit === stockUnit) return num(qty);
    var f = UNIT_FAMILY[stockUnit];
    return f && f[unit] != null ? round(num(qty) * f[unit], 6) : null;
  }

  // Every stock line a brew draws: malt, hops & kettle additions, other additions, and a new yeast brick.
  function brewLines(d) {
    var lines = [].concat(d.malts || [], d.hops || [], d.others || []);
    if (d.yeast && d.yeast.item && d.yeast.source === 'new') lines.push(d.yeast);
    return lines;
  }

  var STEPS = ['Dry hop', 'Crop yeast', 'Transfer to brite', 'Package', 'Other'];

  // Replay events -> { batches, packaging, dumps, events, ... }
  function reduce(events) {
    var voided = {};
    events.forEach(function (e) {
      if (e.type === 'void') voided[e.data.target] = true;
      else if (e.data && e.data.replaces) voided[e.data.replaces] = true; // an edit replaces the old entry
    });

    var batches = {};
    var packaging = [];
    var counts = [], adjusts = [], moves = [];
    var brews = [], uses = [], receives = [], readings = [], newItems = [];
    var plans = {};
    var dumps = [];
    var kegsOut = {}, kegMoves = [], bottles = {}, sales = [], itemsOff = {};
    var live = [];

    function get(id) {
      return batches[id] || (batches[id] = {
        batch: String(id), beer: '', tank: '', startHL: 0, level: 0,
        packagedHL: 0, lossHL: 0, status: 'open', runs: [], notes: [],
        combinedInto: '', receivedFrom: [],
        brews: [], additions: [], readings: [], crops: [],
      });
    }

    // Stock drawn by an entry, each line already in the item's own unit (stockQty), or null if it didn't convert.
    function use(e, d, lines, kind) {
      (lines || []).forEach(function (l) {
        if (!l || !l.item) return;
        uses.push({ id: e.id, date: d.date, at: e.at, batch: d.batch ? String(d.batch) : '', kind: kind,
          item: l.item, name: l.name || l.item, qty: num(l.qty), unit: l.unit || '',
          stockQty: l.stockQty == null || l.stockQty === '' ? null : num(l.stockQty), stockUnit: l.stockUnit || '' });
      });
    }

    events.forEach(function (e) {
      if (e.type === 'void' || voided[e.id]) return;
      live.push(e);
      var d = e.data || {};
      var b;
      if (d.plan && plans[d.plan] && e.type !== 'plan' && !plans[d.plan].done) plans[d.plan].done = d.date || String(e.at).slice(0, 10);
      switch (e.type) {
        case 'brew': // one brew day; a batch can have two (double brew, or a sour finished on day 2)
          b = get(d.batch);
          if (!b.beer) b.beer = d.beer || '';
          if (!b.tank && d.fermenter) b.tank = d.fermenter;
          if (!b.date) b.date = d.date;
          // day 2 adds beer: its "into FV" volume is the new total in the tank (not a move, so no loss)
          if (+d.day > 1 && vol(d.intoHL) != null) { b.level = num(d.intoHL); b.startHL = num(d.intoHL); }
          b.brews.push({ id: e.id, at: e.at, by: e.by || '', data: d });
          brews.push({ id: e.id, at: e.at, by: e.by || '', batch: b.batch, beer: d.beer || b.beer, data: d });
          use(e, d, brewLines(d), 'brew');
          break;

        case 'addition': // dry hop, fruit, finings... after brew day
          b = get(d.batch);
          b.additions.push({ id: e.id, date: d.date, kind: d.kind || '', lines: d.lines || [], note: d.note || '', by: e.by || '' });
          use(e, d, d.lines, 'addition');
          break;

        case 'reading':
          b = get(d.batch);
          var rd = { id: e.id, batch: b.batch, date: d.date, time: d.time || '', gravity: d.gravity || '', temp: d.temp || '',
            ph: d.ph || '', note: d.note || '', by: e.by || '', at: e.at };
          b.readings.push(rd); readings.push(rd);
          break;

        case 'crop': // yeast harvested from this batch for a later repitch
          b = get(d.batch);
          b.crops.push({ id: e.id, date: d.date, yeast: d.yeast || '', amount: d.amount || '', note: d.note || '', by: e.by || '' });
          readings.push({ id: e.id, batch: b.batch, date: d.date, time: '', gravity: '', temp: '', ph: '',
            note: 'Cropped ' + (d.yeast || 'yeast') + (d.amount ? ', ' + d.amount : '') + (d.note ? ' — ' + d.note : ''), by: e.by || '', at: e.at });
          break;

        case 'plan': // a step to do later; shown as due on the phone and put on the Brewhouse calendar
          plans[e.id] = { id: e.id, batch: String(d.batch), beer: '', step: d.step || 'Other', due: d.due || '',
            note: d.note || '', done: '', replaces: d.replaces || '' };
          break;

        case 'plan_done':
          if (plans[d.plan] && !plans[d.plan].done) plans[d.plan].done = d.date || String(e.at).slice(0, 10);
          break;

        case 'receive': // a delivery put into stock on the spot (the invoice still sets the price)
          receives.push({ id: e.id, date: d.date, at: e.at, item: d.item, name: d.name || d.item, qty: num(d.qty), unit: d.unit || '',
            stockQty: d.stockQty == null || d.stockQty === '' ? null : num(d.stockQty), stockUnit: d.stockUnit || '',
            supplier: d.supplier || '', note: d.note || '', by: e.by || '' });
          break;

        case 'item_new': // a new line for the count lists, added from the phone
          if (d.item && d.item.id) newItems.push(d.item);
          break;
        case 'batch_new':
          b = get(d.batch);
          b.beer = d.beer; b.tank = d.tank; b.date = d.date;
          b.startHL = vol(d.volumeHL); b.level = vol(d.volumeHL); b.status = 'open';
          break;

        case 'transfer': // moved to another tank; level re-measured there
          b = get(d.batch);
          b.tank = d.tank;
          if (vol(d.volumeHL) != null) {
            if (b.level != null) b.lossHL = round(b.lossHL + (b.level - num(d.volumeHL)), 4);
            b.level = num(d.volumeHL);
          }
          break;

        case 'package':
          b = get(d.batch);
          var hl = hlOf(d.counts || {});
          var left = num(d.leftHL);
          // spillage: no excise on it. Unknown if the tank volume was never recorded.
          var loss = b.level == null ? null : round(b.level - hl - left, 4);
          b.level = left; b.packagedHL = round(b.packagedHL + hl, 4);
          if (loss != null) b.lossHL = round(b.lossHL + loss, 4);
          if (left <= 0) b.status = 'empty';
          var row = {
            id: e.id, date: d.date, month: String(d.date).slice(0, 7),
            batch: b.batch, beer: b.beer,
            c355: num(d.counts.c355), c473: num(d.counts.c473), k20: num(d.counts.k20),
            k50: num(d.counts.k50), k58: num(d.counts.k58),
            hL: hl, excise: beerIsExcise(b.beer) ? 'Y' : 'N',
            leftHL: left, lossHL: loss, note: d.note || '', at: e.at, by: e.by || '',
          };
          b.runs.push(row);
          packaging.push(row);
          use(e, d, d.materials, 'package');
          break;

        case 'dump':
          b = get(d.batch);
          var dv = num(d.volumeHL);
          if (b.level != null) b.level = round(Math.max(0, b.level - dv), 4);
          if (d.emptied || b.level === 0) { b.level = 0; b.status = 'dumped'; }
          dumps.push({ id: e.id, date: d.date, batch: b.batch, beer: b.beer, volumeHL: dv,
            where: d.where || 'tank', reason: d.reason || '', at: e.at });
          break;

        case 'count': // a submitted stock count: one event, many lines
          (d.lines || []).forEach(function (l) {
            counts.push({ id: e.id, date: d.date, area: d.area, spot: l.spot || '', item: l.item,
              name: l.name || l.item, qty: num(l.qty), unit: l.unit || '', by: e.by || '', at: e.at,
              expected: l.expected == null ? null : num(l.expected), why: l.why || '' });
          });
          break;

        case 'adjust': // give-away or write-off
          adjusts.push({ id: e.id, date: d.date, area: d.area, item: d.item, name: d.name || d.item,
            qty: num(d.qty), unit: d.unit || '', reason: d.reason || '', approvedBy: d.approvedBy || '',
            note: d.note || '', by: e.by || '', at: e.at });
          break;

        case 'move': // stock moved between places, e.g. walk-in -> retail fridge
          moves.push({ id: e.id, date: d.date, item: d.item, name: d.name || d.item, qty: num(d.qty),
            unit: d.unit || '', from: d.from, to: d.to, by: e.by || '', at: e.at });
          break;

        case 'keg_out': // full kegs delivered to a customer (from an invoice, or logged by Bryan)
        case 'keg_back': // empties picked up
          var who = String(d.customer || '').trim();
          if (!who) break;
          var kc = kegsOut[who.toLowerCase()] || (kegsOut[who.toLowerCase()] = { customer: who, k20: 0, k50: 0, k58: 0, since: '', lastOut: '', lastBack: '' });
          var sign = e.type === 'keg_out' ? 1 : -1, before = kc.k20 + kc.k50 + kc.k58;
          KEG_KEYS.forEach(function (k) { kc[k] += sign * num(d[k]); });
          var after = kc.k20 + kc.k50 + kc.k58;
          if (e.type === 'keg_out') { kc.lastOut = d.date; if (before <= 0 && after > 0) kc.since = d.date; }
          else { kc.lastBack = d.date; if (after <= 0) kc.since = ''; }
          kegMoves.push({ id: e.id, date: d.date, customer: who, type: e.type, k20: num(d.k20), k50: num(d.k50), k58: num(d.k58),
            invoice: d.invoice || '', note: d.note || '', by: e.by || '', at: e.at });
          break;

        case 'sale': // finished beer sold out of the walk-in: from invoices, Shopify, Clover boxes (Material Flows' weekly pass)
          (d.lines || []).forEach(function (l) {
            sales.push({ id: e.id, date: d.date, at: e.at, channel: d.channel || '', ref: d.ref || '', customer: d.customer || '',
              beer: l.beer, fmt: l.fmt, item: beerItemId(l.beer, l.fmt), qty: num(l.qty), note: l.note || '' });
          });
          break;

        case 'item_off': // taken off a count list ("not stocked any more"); Undo puts it back
          if (d.item) itemsOff[(d.area || '') + '|' + d.item] = { date: d.date || '', by: e.by || '', name: d.name || d.item };
          break;

        case 'bottle': // a bottle's full and empty weight, for weighing open bottles on a count
          if (d.item) bottles[d.item] = { emptyG: num(d.emptyG), fullG: num(d.fullG), date: d.date || '', by: e.by || '' };
          break;

        case 'combine': // d.from poured into d.into
          var from = get(d.from), into = get(d.into);
          var moved = num(d.volumeHL);
          if (from.level != null) from.level = round(Math.max(0, from.level - moved), 4);
          if (into.level != null) into.level = round(into.level + moved, 4);
          into.receivedFrom.push({ batch: from.batch, volumeHL: moved, date: d.date });
          if (d.fromEmpty || from.level === 0) {
            from.level = 0; from.status = 'combined'; from.combinedInto = into.batch;
          }
          break;
      }
    });

    packaging.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    Object.keys(plans).forEach(function (k) { plans[k].beer = (batches[plans[k].batch] || {}).beer || ''; });
    return { batches: batches, packaging: packaging, dumps: dumps, events: live, voided: voided,
      counts: counts, adjusts: adjusts, moves: moves,
      brews: brews, uses: uses, receives: receives, readings: readings, plans: plans, newItems: newItems,
      kegsOut: kegsOut, kegMoves: kegMoves, bottles: bottles, sales: sales, itemsOff: itemsOff };
  }

  // ---------- finished beer in the walk-in ----------
  // On hand = Bryan's last count + packaged since − sold since − moved out since + moved in since − written off since.
  var WALKIN = 'Walk-in cooler';
  function walkIn(state) {
    var out = {};
    function key(date, at) { return String(date || '') + '|' + String(at || ''); }
    function get(beer, fmt) {
      var id = beerItemId(beer, fmt);
      return out[id] || (out[id] = { id: id, beer: beer, fmt: fmt, counted: null, countKey: '', base: 0,
        packaged: 0, sold: 0, movedOut: 0, movedIn: 0, adjusted: 0, onHand: 0 });
    }
    function parse(id) { var p = String(id).split(':'); return p[0] === 'beer' && p.length === 3 ? { beer: p[1], fmt: p[2] } : null; }
    (state.counts || []).forEach(function (c) {
      var b = c.area === 'brewery' && parse(c.item); if (!b) return;
      var o = get(b.beer, b.fmt), k = key(c.date, c.at);
      if (!o.counted || k > o.countKey) { o.counted = c.date; o.countKey = k; o.base = c.qty; }
    });
    function after(o, date, at) { return !o.counted || key(date, at) > o.countKey; }
    (state.packaging || []).forEach(function (r) {
      if (!r.beer) return;
      ['c355', 'c473', 'k20', 'k50', 'k58'].forEach(function (f) {
        if (!r[f]) return;
        var o = get(r.beer, f); if (after(o, r.date, r.at)) o.packaged += r[f];
      });
    });
    (state.sales || []).forEach(function (s) {
      if (!s.beer || !s.fmt) return;
      var o = get(s.beer, s.fmt); if (after(o, s.date, s.at)) o.sold += s.qty;
    });
    (state.moves || []).forEach(function (m) {
      var b = parse(m.item); if (!b) return;
      var o = get(b.beer, b.fmt); if (!after(o, m.date, m.at)) return;
      if (m.from === WALKIN) o.movedOut += m.qty;
      if (m.to === WALKIN) o.movedIn += m.qty;
    });
    (state.adjusts || []).forEach(function (a) {
      var b = a.area === 'brewery' && parse(a.item); if (!b) return;
      var o = get(b.beer, b.fmt); if (after(o, a.date, a.at)) o.adjusted += a.qty;
    });
    Object.keys(out).forEach(function (k) {
      var o = out[k]; o.onHand = round(o.base + o.packaged - o.sold - o.movedOut + o.movedIn - o.adjusted, 4);
    });
    return out;
  }

  // ---------- kegs at customers ----------
  var KEG_KEYS = ['k20', 'k50', 'k58'];
  // Customers still holding kegs, longest out first.
  function kegBalances(state) {
    return Object.keys(state.kegsOut || {}).map(function (k) { return state.kegsOut[k]; })
      .filter(function (c) { return c.k20 || c.k50 || c.k58; })
      .sort(function (a, b) { return (a.since || '9') < (b.since || '9') ? -1 : 1; });
  }

  // ---------- spirits by weight ----------
  // Bottle weights for an item: set on the phone (latest wins), else the Items tab's Empty g / Full g.
  function bottleWeights(state, item) {
    var w = (state.bottles || {})[item.id];
    if (w && w.fullG > w.emptyG) return w;
    if (item.fullG > item.emptyG && item.emptyG > 0) return { emptyG: item.emptyG, fullG: item.fullG };
    return null;
  }
  // Full bottles + each open bottle's weight -> bottles, e.g. 2 full + 640 g (empty 500, full 1,250) = 2.19.
  // null when an open bottle is weighed but the item has no weights yet (never guessed).
  function bottleQty(full, grams, w) {
    var q = num(full), open = (grams || []).filter(function (g) { return g !== '' && g != null; });
    if (open.length && !w) return null;
    open.forEach(function (g) { q += Math.min(1, Math.max(0, (num(g) - w.emptyG) / (w.fullG - w.emptyG))); });
    return round(q, 2);
  }

  // ---------- running stock ----------
  // On hand = last count + received since − used since (brews, additions, packaging) − given away since.
  // "Since" compares the entry's date, then the time it was entered, with the count's.
  function stockLevels(state, items) {
    var out = {};
    function key(date, at) { return String(date || '') + '|' + String(at || ''); }
    (items || []).forEach(function (it) {
      out[it.id] = { item: it, counted: null, countKey: '', base: 0, received: 0, used: 0, adjusted: 0, unconverted: 0, onHand: 0 };
    });
    (state.counts || []).forEach(function (c) {
      var o = out[c.item]; if (!o) return;
      var k = key(c.date, c.at);
      if (!o.counted || k > o.countKey) { o.counted = c; o.countKey = k; o.base = c.qty; }
    });
    function after(o, date, at) { return !o.counted || key(date, at) > o.countKey; }
    (state.receives || []).forEach(function (r) {
      var o = out[r.item]; if (!o || !after(o, r.date, r.at)) return;
      if (r.stockQty == null) o.unconverted++; else o.received += r.stockQty;
    });
    (state.uses || []).forEach(function (u) {
      var o = out[u.item]; if (!o || !after(o, u.date, u.at)) return;
      if (u.stockQty == null) o.unconverted++; else o.used += u.stockQty;
    });
    (state.adjusts || []).forEach(function (a) {
      var o = out[a.item]; if (o && after(o, a.date, a.at)) o.adjusted += a.qty;
    });
    Object.keys(out).forEach(function (k) {
      var o = out[k];
      o.received = round(o.received, 4); o.used = round(o.used, 4); o.adjusted = round(o.adjusted, 4);
      o.onHand = round(o.base + o.received - o.used - o.adjusted, 4);
    });
    return out;
  }

  // Yeast bricks (Bryan's ask, built Dec 22, 2026): one brick's cost is shared by every batch that used it,
  // not loaded onto the first. A brick starts on the brew that drew it new from stock; each repitch is traced
  // back through the batch it was cropped from. Bricks per batch = bricks ÷ uses so far, so a batch's share
  // gets smaller as later batches reuse the same yeast.
  function yeastBricks(state) {
    var byKey = {}, keyOf = {}, list = [];
    state.brews.slice().sort(function (a, b) {
      var da = a.data.date || '', db = b.data.date || '';
      return da < db ? -1 : da > db ? 1 : (a.at < b.at ? -1 : 1);
    }).forEach(function (r) {
      var y = r.data.yeast;
      if (!y || !y.item) return;
      var key;
      if (y.source === 'new') {
        key = r.id;
        byKey[key] = { key: key, first: r.batch, from: '', item: y.item, name: y.name || y.item, qty: num(y.qty) || 1,
          unit: y.unit || 'bricks', date: r.data.date || '', batches: [] };
        list.push(byKey[key]);
      } else {
        key = keyOf[String(y.fromBatch)];
        if (!key) { // cropped from a batch with no brick in the app (brewed before the app, or a typo)
          key = 'from:' + y.fromBatch;
          if (!byKey[key]) {
            byKey[key] = { key: key, first: '', from: String(y.fromBatch), item: y.item, name: y.name || y.item, qty: null,
              unit: '', date: '', batches: [String(y.fromBatch)] };
            list.push(byKey[key]);
          }
        }
      }
      if (byKey[key].batches.indexOf(r.batch) < 0) byKey[key].batches.push(r.batch);
      if (!keyOf[r.batch]) keyOf[r.batch] = key;
    });
    list.forEach(function (b) { b.uses = b.batches.length; b.perBatch = b.qty == null ? null : round(b.qty / b.uses, 4); });
    return { list: list, byKey: byKey, keyOf: keyOf };
  }

  // The most recent first brew day of a beer, to start the next one from.
  function lastBrewOf(state, beer) {
    var list = (state.brews || []).filter(function (r) { return r.beer === beer && String(r.data.day || 1) === '1'; });
    list.sort(function (a, b) { return key2(a) < key2(b) ? -1 : 1; });
    function key2(r) { return String(r.data.date) + '|' + String(r.at); }
    return list.length ? list[list.length - 1] : null;
  }

  // Steps not done yet, soonest first.
  function openPlans(state) {
    return Object.keys(state.plans || {}).map(function (k) { return state.plans[k]; })
      .filter(function (p) { return !p.done; })
      .sort(function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : 0; });
  }

  function addDays(iso, n) {
    var d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5); }

  // ---------- stock ----------
  // Finished-goods formats, used wherever beer is counted (walk-in, retail fridge, market).
  var BEER_FORMATS = [
    { key: 'c473', label: '473 mL cans', unit: 'cans', pack: 24, packName: 'flats' },
    { key: 'c355', label: '355 mL cans', unit: 'cans', pack: 24, packName: 'flats' },
    { key: 'k20', label: '20 L kegs (full)', unit: 'kegs' },
    { key: 'k50', label: '50 L kegs (full)', unit: 'kegs' },
    { key: 'k58', label: '58.6 L kegs (full)', unit: 'kegs' },
  ];
  var ADJUST_REASONS = ['Comp / give-away', 'Staff beer', 'Donation', 'Promo / sample',
    'Damaged', 'Expired / spoiled', 'Other'];
  var AREAS = {
    brewery: { label: 'Brewery stock', who: 'Bryan', often: 'monthly' },
    taproom: { label: 'Taproom stock', who: 'Allie', often: 'weekly' },
    market: { label: 'Market count', who: 'anyone at the market', often: 'end of each market day' },
  };
  function beerItemId(beer, fmt) { return 'beer:' + beer + ':' + fmt; }

  // What the retail fridge and the market carry (Louise, 2026-10-19): 355s, except these in 473s too.
  // 473s are otherwise the NSLC format (Party Line). Sparkling Water isn't sold retail.
  var RETAIL_473 = ['Big League', 'Golden Pig'];
  var NOT_RETAIL = ['Sparkling Water'];
  function retailFormats(beer) {
    if (NOT_RETAIL.indexOf(beer) >= 0) return [];
    return RETAIL_473.indexOf(beer) >= 0 ? ['c473', 'c355'] : ['c355'];
  }

  // Beers worth showing on a count: the regular list, anything packaged in the last 180 days,
  // and anything still on hand at its last count (older or one-off beers, e.g. Glory Days).
  function beerNames(state) {
    var names = BEERS.map(function (b) { return b.name; });
    var cutoff = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
    (state.packaging || []).forEach(function (r) {
      if (r.date >= cutoff && r.beer && names.indexOf(r.beer) < 0) names.push(r.beer);
    });
    var last = {};
    (state.counts || []).forEach(function (c) {
      var k = c.area + '|' + c.item;
      if (!last[k] || c.date > last[k].date || (c.date === last[k].date && c.at > last[k].at)) last[k] = c;
    });
    Object.keys(last).forEach(function (k) {
      var p = String(last[k].item).split(':');
      if (p[0] === 'beer' && p.length === 3 && last[k].qty > 0 && names.indexOf(p[1]) < 0) names.push(p[1]);
    });
    return names;
  }

  // Latest submitted count per item for one area: { itemId: {qty, date} }
  function lastCounts(state, area) {
    var out = {};
    (state.counts || []).forEach(function (c) {
      if (c.area !== area) return;
      var prev = out[c.item];
      if (!prev || c.date > prev.date || (c.date === prev.date && c.at > prev.at)) out[c.item] = c;
    });
    return out;
  }

  function openBatches(state) {
    return Object.keys(state.batches).map(function (k) { return state.batches[k]; })
      .filter(function (b) { return b.status === 'open'; })
      .sort(function (a, b) { return a.tank < b.tank ? -1 : 1; });
  }

  function nextBatchNumber(state, date) {
    var yy = String(date || new Date().toISOString()).slice(2, 4);
    var max = 0;
    Object.keys(state.batches).forEach(function (k) {
      if (k.slice(0, 2) === yy) max = Math.max(max, parseInt(k, 10));
    });
    return max ? String(max + 1) : ''; // no guess if we have nothing for this year
  }

  function monthSummary(state, month) {
    var rows = state.packaging.filter(function (r) { return r.month === month; });
    var tot = { c355: 0, c473: 0, k20: 0, k50: 0, k58: 0, hL: 0 };
    rows.forEach(function (r) {
      if (r.excise !== 'Y') return;
      SIZES.forEach(function (s) { tot[s.key] += r[s.key]; });
      tot.hL = round(tot.hL + r.hL, 4);
    });
    tot.hL = hlOf(tot);
    return { rows: rows, exciseTotals: tot };
  }

  return {
    SIZES: SIZES, BEERS: BEERS, TANKS: TANKS, TANK_HL: TANK_HL,
    hlOf: hlOf, round: round, beerIsExcise: beerIsExcise, validBatch: validBatch,
    reduce: reduce, openBatches: openBatches, nextBatchNumber: nextBatchNumber,
    monthSummary: monthSummary,
    BEER_FORMATS: BEER_FORMATS, ADJUST_REASONS: ADJUST_REASONS, AREAS: AREAS,
    beerItemId: beerItemId, beerNames: beerNames, lastCounts: lastCounts, retailFormats: retailFormats,
    UNIT_FAMILY: UNIT_FAMILY, entryUnits: entryUnits, toStockUnit: toStockUnit, brewLines: brewLines, STEPS: STEPS,
    stockLevels: stockLevels, lastBrewOf: lastBrewOf, yeastBricks: yeastBricks, openPlans: openPlans, addDays: addDays, daysBetween: daysBetween,
    KEG_KEYS: KEG_KEYS, kegBalances: kegBalances, bottleWeights: bottleWeights, bottleQty: bottleQty, walkIn: walkIn,
  };
})();

if (typeof module !== 'undefined') module.exports = CB;
