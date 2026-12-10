// Launch Radar dashboard: renders window.RADAR (written by main.ts beside this page) with no
// network, no framework and no build step. The board can be searched, filtered by category,
// chain and watchlist, and sorted five ways; every row opens a detail view with the model's
// working and the protocol's farm plan. The opening state can be deep-linked by hash, e.g.
// index.html#p=morpho-blue or index.html#cat=Lending&watch=1 — the entry's screenshots use it.

(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) return;

  var $ = function (id) { return document.getElementById(id); };

  function money(v) {
    return '$' + Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function compact(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return money(v);
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function mult(v) { return v.toFixed(2) + '×'; }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---- Header -------------------------------------------------------------
  $('as-of').textContent = R.as_of;
  $('global-mult').textContent = R.global_multiple.toFixed(2);

  var watchCount = R.rows.filter(function (r) { return r.watchlist; }).length;
  var totalImplied = R.rows.reduce(function (sum, r) { return sum + r.implied_value_usd; }, 0);
  var stats = [
    [String(R.scanned), 'protocols scanned'],
    [String(R.tokenised), 'already tokenised'],
    [String(R.pre_token), 'record no token'],
    [watchCount + ' / ' + watchCount, 'watchlist covered'],
    [String(R.rows.length), 'on the board'],
    [compact(totalImplied), 'total implied value'],
  ];
  var statsBox = $('stats');
  stats.forEach(function (pair) {
    var box = el('div', 'stat');
    box.appendChild(el('b', null, pair[0]));
    box.appendChild(el('span', null, pair[1]));
    statsBox.appendChild(box);
  });

  // ---- Controls ------------------------------------------------------------
  var state = { q: '', cat: '', chain: '', watch: false, sort: 'rank', selected: null };

  var catSelect = $('cat');
  catSelect.appendChild(el('option', null, 'All categories'));
  catSelect.options[0].value = '';
  var cats = [];
  R.rows.forEach(function (r) { if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  cats.forEach(function (c) {
    var o = el('option', null, c);
    o.value = c;
    catSelect.appendChild(o);
  });

  var chainSelect = $('chain');
  chainSelect.appendChild(el('option', null, 'All chains'));
  chainSelect.options[0].value = '';
  var chains = [];
  R.rows.forEach(function (r) {
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  chains.sort();
  chains.forEach(function (c) {
    var o = el('option', null, c);
    o.value = c;
    chainSelect.appendChild(o);
  });

  function visibleRows() {
    var out = R.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q) {
        var hay = (r.name + ' ' + r.slug).toLowerCase();
        if (hay.indexOf(state.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      change: function (a, b) { return (b.change_7d || -999) - (a.change_7d || -999); },
      ratio: function (a, b) { return b.implied_multiple - a.implied_multiple; },
      age: function (a, b) { return (b.age_days || -1) - (a.age_days || -1); },
    };
    out.sort(by[state.sort] || by.rank);
    return out;
  }

  // ---- Board ---------------------------------------------------------------
  var tbody = $('rows');
  function renderBoard() {
    var rows = visibleRows();
    $('count').textContent = rows.length + ' of ' + R.rows.length + ' protocols';
    tbody.textContent = '';
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      if (state.selected === r.slug) tr.className = 'selected';
      tr.addEventListener('click', function () { openDetail(r.slug, true); });

      tr.appendChild(el('td', 'num rank', String(r.rank)));
      var name = el('td', 'name');
      name.appendChild(document.createTextNode(r.name));
      if (r.watchlist) name.appendChild(el('span', 'badge', 'watchlist'));
      name.appendChild(el('span', 'slug', r.slug));
      tr.appendChild(name);
      tr.appendChild(el('td', 'cat', r.category || '—'));
      tr.appendChild(el('td', 'chains', r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '')));
      tr.appendChild(el('td', 'num', compact(r.tvl_usd)));
      var change = el('td', 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down'), pct(r.change_7d));
      tr.appendChild(change);
      tr.appendChild(el('td', 'num', compact(r.implied_value_usd)));
      tr.appendChild(el('td', 'num', mult(r.implied_multiple)));
      var conf = el('td');
      conf.appendChild(el('span', 'conf ' + r.confidence, r.confidence));
      tr.appendChild(conf);
      tbody.appendChild(tr);
    });
  }

  // ---- Detail ---------------------------------------------------------------
  var detail = $('detail');
  function kv(label, value) {
    var tr = document.createElement('tr');
    tr.appendChild(el('td', 'k', label));
    tr.appendChild(el('td', 'v', value));
    return tr;
  }
  function openDetail(slug, scroll) {
    var r = null;
    R.rows.forEach(function (row) { if (row.slug === slug) r = row; });
    if (!r) return;
    state.selected = slug;
    detail.textContent = '';
    var close = el('button', 'close', 'Close ✕');
    close.addEventListener('click', function () {
      detail.hidden = true;
      state.selected = null;
      renderBoard();
    });
    detail.appendChild(close);
    detail.appendChild(el('h2', null, '#' + r.rank + ' · ' + r.name));
    detail.appendChild(el('p', 'sub',
      (r.category || 'Uncategorised') + ' · ' + r.chains.join(', ') +
      (r.watchlist ? ' · on the $50M watchlist' : ' · early find below the $50M floor')));

    var grid = el('div', 'detail-grid');
    var left = el('div');
    left.appendChild(el('h3', null, 'The valuation'));
    var table = el('table', 'kv');
    table.appendChild(kv('TVL (snapshot)', money(r.tvl_usd)));
    table.appendChild(kv('Category multiple', r.multiple.toFixed(3) + '×'));
    table.appendChild(kv('Momentum (7d ' + pct(r.change_7d) + ')', r.momentum_mult.toFixed(3) + '×'));
    table.appendChild(kv('Maturity', r.maturity_mult.toFixed(3) + '×' + (r.age_days !== null ? ' · ' + (r.age_days / 365.25).toFixed(1) + ' yrs tokenless' : ' · listing date unreported')));
    table.appendChild(kv('Breadth (' + r.chains.length + ' chains)', r.breadth_mult.toFixed(3) + '×'));
    table.appendChild(kv('Implied value', money(r.implied_value_usd)));
    table.appendChild(kv('Implied / TVL', mult(r.implied_multiple)));
    table.appendChild(kv('Confidence', r.confidence));
    table.appendChild(kv('Tracked since', r.listed_at || 'not reported'));
    left.appendChild(table);
    grid.appendChild(left);

    var right = el('div');
    right.appendChild(el('h3', null, 'The farm plan'));
    var list = el('ol');
    r.farm_steps.forEach(function (step) { list.appendChild(el('li', null, step)); });
    right.appendChild(list);
    grid.appendChild(right);

    detail.appendChild(grid);
    detail.hidden = false;
    renderBoard();
    if (scroll) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Set aside -------------------------------------------------------------
  var asideBox = $('aside-rows');
  R.aside.forEach(function (a) {
    var row = el('div', 'aside-row');
    var name = el('div', 'a-name');
    name.appendChild(document.createTextNode(a.name));
    name.appendChild(el('span', null, a.slug + (a.category ? ' · ' + a.category : '')));
    row.appendChild(name);
    row.appendChild(el('div', 'a-tvl', compact(a.tvl_usd)));
    row.appendChild(el('div', 'a-reason', a.reason));
    asideBox.appendChild(row);
  });

  // ---- Wiring -----------------------------------------------------------------
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  catSelect.addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
  chainSelect.addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });

  // Deep link: #p=<slug>, #cat=<category>, #chain=<chain>, #watch=1, #q=<text>, #sort=<key>
  var hash = {};
  location.hash.replace(/^#/, '').split('&').forEach(function (pair) {
    var at = pair.indexOf('=');
    if (at > 0) hash[decodeURIComponent(pair.slice(0, at))] = decodeURIComponent(pair.slice(at + 1));
  });
  if (hash.cat) { state.cat = hash.cat; catSelect.value = hash.cat; }
  if (hash.chain) { state.chain = hash.chain; chainSelect.value = hash.chain; }
  if (hash.watch === '1') { state.watch = true; $('watch').checked = true; }
  if (hash.q) { state.q = hash.q; $('q').value = hash.q; }
  if (hash.sort) { state.sort = hash.sort; $('sort').value = hash.sort; }
  renderBoard();
  if (hash.p) openDetail(hash.p, false);
})();
