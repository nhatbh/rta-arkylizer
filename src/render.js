/*
 * Render layer (isolated world). Builds the profile-dashboard overlay and draws it with Chart.js.
 * Scoped under .e7rta so it can't collide with the host page.
 *
 *   E7Render.mount(rootEl, { onClose })
 *   E7Render.update(data, profile)   // data = { meta, views }, profile = page-extracted player card
 */
(function () {
	'use strict';

	var ROOT = null, TIP = null, OPTS = {};
	var CHARTS = {};
	var pending = [];
	var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
	var state = { data: null, profile: null, view: null, session: 0, tab: 'matches', heroOpen: null, matchOpen: null, matchShown: 60, sig: null, renderTimer: null, loading: false };
	var COL = {}, EL = {}, RANK_COLORS = {};
	/* every user-visible string goes through T(); the dictionary lives in i18n.js */
	var T = function (k, p) { return E7I18n.t(k, p); };
	var localeOf = function () { return E7I18n.lang() === 'vi' ? 'vi-VN' : 'en-US'; };
	var weekday = function (i) { return T('day.' + i); };

	var $ = function (s) { return ROOT ? ROOT.querySelector(s) : null; };
	var signed = function (n) { return (n > 0 ? '+' : '') + n; };
	var fmtDate = function (t) { return new Date(t).toLocaleDateString(localeOf(), { month: 'short', day: 'numeric' }); };
	var fmtTime = function (t) { return new Date(t).toLocaleTimeString(localeOf(), { hour: '2-digit', minute: '2-digit', hour12: false }); };
	var fmtDateTime = function (t) { return new Date(t).toLocaleString(localeOf(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
	var cap = function (s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; };
	/** "2357 Victory Points / Top0.4 %" -> "2357 VP · Top 0.4%" */
	function fmtScore(s) {
		if (!s) return '';
		var pts = /([\d,]+)\s*(?:VP|Victory Points)/i.exec(s);
		var top = /Top\s*([\d.]+)/i.exec(s);
		var out = [];
		if (pts) out.push(pts[1] + ' VP');
		if (top) out.push('Top ' + top[1] + '%');
		return out.join(' · ') || String(s).replace(/\s+/g, ' ').trim();
	}
	var elColor = function (e) { return EL[String(e || '').toLowerCase()] || COL.faint; };
	function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
	function clear(node) { if (node) node.textContent = ''; }

	var THEME_KEYS = ['unranked', 'bronze', 'silver', 'gold', 'master', 'challenger', 'champion', 'warlord', 'emperor', 'legend'];
	/** The rank drives the whole card's theme — hue-tinted neutrals, accent, glows and chart lines. */
	function applyTheme(tierKey) {
		for (var i = 0; i < THEME_KEYS.length; i++) ROOT.classList.remove('e7rta--' + THEME_KEYS[i]);
		ROOT.classList.add('e7rta--' + (THEME_KEYS.indexOf(tierKey) >= 0 ? tierKey : 'unranked'));
		// chart colours are read from CSS vars, so re-read them for the new theme
		setupChartDefaults();
		// the sky (nebula shader + starfield) is tinted from the same vars: repaint once the theme has laid out
		raf(paintSky);
	}

	/* ---------- tooltip ---------- */
	function place(ev) {
		var pad = 14, r = TIP.getBoundingClientRect();
		var x = ev.clientX + pad, y = ev.clientY + pad;
		if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - pad;
		if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - pad;
		TIP.style.left = Math.max(8, x) + 'px';
		TIP.style.top = Math.max(8, y) + 'px';
	}
	function showTip(html, ev) { TIP.innerHTML = html; TIP.hidden = false; place(ev); }
	function hideTip() { TIP.hidden = true; }
	function bindTip(node, fn) {
		node.addEventListener('pointerenter', function (ev) { showTip(fn(), ev); });
		node.addEventListener('pointermove', place);
		node.addEventListener('pointerleave', hideTip);
		node.addEventListener('focus', function () { var r = node.getBoundingClientRect(); showTip(fn(), { clientX: r.left + r.width / 2, clientY: r.top }); });
		node.addEventListener('blur', hideTip);
	}

	/* ---------- chart plumbing ---------- */
	function setupChartDefaults() {
		var cs = getComputedStyle(ROOT);
		COL = {
			win: cs.getPropertyValue('--e7rta-win').trim(), loss: cs.getPropertyValue('--e7rta-loss').trim(),
			accent: cs.getPropertyValue('--e7rta-accent').trim(), accentSoft: cs.getPropertyValue('--e7rta-accent-soft').trim(),
			ink: cs.getPropertyValue('--e7rta-ink').trim(),
			muted: cs.getPropertyValue('--e7rta-muted').trim(), faint: cs.getPropertyValue('--e7rta-faint').trim(),
			line: cs.getPropertyValue('--e7rta-line').trim(), lineSoft: cs.getPropertyValue('--e7rta-line-soft').trim(),
			panel: cs.getPropertyValue('--e7rta-panel').trim()
		};
		EL = {
			fire: cs.getPropertyValue('--e7rta-fire').trim(), ice: cs.getPropertyValue('--e7rta-ice').trim(),
			earth: cs.getPropertyValue('--e7rta-earth').trim(), light: cs.getPropertyValue('--e7rta-light').trim(),
			dark: cs.getPropertyValue('--e7rta-dark').trim()
		};
		RANK_COLORS = {
			bronze: '#bd7f47', silver: '#c9d3de', gold: '#e0b64f', master: '#3ecf88', challenger: '#4a90e2',
			champion: '#ffdf8a', warlord: '#b06ce8', emperor: '#e8324f', legend: '#6fd7ff', unranked: '#8a8f98'
		};
		Chart.defaults.color = COL.faint;
		Chart.defaults.borderColor = COL.lineSoft;
		Chart.defaults.font.family = 'ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif';
		Chart.defaults.font.size = 11;
		/* Chart.js's own entrance tweening is left on (defaults). */
		/* Chart.js's responsive mode attaches a ResizeObserver to the chart's container. If anything in
		   that arrangement feeds size back into the container, the observer fires again on every
		   observation and the chart redraws forever — a permanent frame loop that never idles. Charts
		   are instead sized explicitly from their box (see sizeChart), so no observer exists at all. */
		Chart.defaults.responsive = false;
		Chart.defaults.maintainAspectRatio = false;
		Chart.defaults.plugins.legend.display = false;
		Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(16,16,20,0.97)';
		Chart.defaults.plugins.tooltip.borderColor = COL.line;
		Chart.defaults.plugins.tooltip.borderWidth = 1;
		Chart.defaults.plugins.tooltip.padding = 9;
		Chart.defaults.plugins.tooltip.titleColor = COL.ink;
		Chart.defaults.plugins.tooltip.bodyColor = COL.muted;
		/* the tooltip now lives on <body>, outside .e7rta, so the rank theme has to be carried over */
		if (TIP) {
			TIP.style.setProperty('--e7rta-line', COL.line);
			TIP.style.setProperty('--e7rta-ink', COL.ink);
		}
	}
	function destroyCharts() { pending.length = 0; for (var k in CHARTS) { try { CHARTS[k].destroy(); } catch (e) {} delete CHARTS[k]; } }
	function flush() { var q = pending; pending = []; q.forEach(function (f) { try { f(); } catch (e) {} }); }
	function scheduleFlush() { if (ROOT) void ROOT.offsetHeight; raf(flush); }
	/* Charts are queued and created after layout so canvases have a real size (avoids a 0x0 first paint). */
	function make(id, cfg) {
		if (CHARTS[id]) { try { CHARTS[id].destroy(); } catch (e) {} delete CHARTS[id]; }
		pending.push(function () {
			var cv = ROOT && ROOT.querySelector('#' + id);
			if (!cv) return;
			try {
				var chart = new Chart(cv.getContext('2d'), cfg);
				CHARTS[id] = chart;
				sizeChart(chart);
			} catch (e) {}
		});
		return true;
	}
	/** Size a chart's drawing buffer to its container — the job Chart.js's observer would otherwise do. */
	function sizeChart(chart) {
		var cv = chart && chart.canvas, box = cv && cv.parentNode;
		if (!box) return;
		try {
			chart.resize(Math.max(1, Math.round(box.clientWidth)), Math.max(1, Math.round(box.clientHeight)));
		} catch (e) {}
	}
	/* containers only change size on a window resize or a tab switch, so react to that directly */
	var resizeTimer = null;
	window.addEventListener('resize', function () {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(function () { for (var k in CHARTS) sizeChart(CHARTS[k]); paintSky(); drawConstellation(state.view ? signOf(state.view) : null); }, 150);
	});
	var axis = function (extra) {
		var o = { grid: { color: COL.lineSoft, drawTicks: false }, border: { display: false }, ticks: { color: COL.faint, font: { size: 10 } } };
		for (var k in (extra || {})) o[k] = extra[k];
		return o;
	};

	/* ---------- banner + rail ---------- */
	function renderBanner() {
		var m = state.data.meta, p = state.profile || {};
		var v = state.view;
		// The page's player card lags a battle or two behind, so the rank is read from the newest match
		// (meta.latestRank); the card is only the fallback when the latest match carries no usable grade.
		var fromMatch = m.latestRank && m.latestRank !== 'unranked' ? m.latestRank : null;
		/* A single season's view wears the tier that season ended on, so the banner, theme and journey
		   agree (a fresh pre-season Master must not re-skin a season you finished as Champion). */
		var ser = v && v.key !== 'all' ? v.series : null;
		var seasonRank = ser && ser.length && ser[ser.length - 1].rank && ser[ser.length - 1].rank !== 'unranked' ? ser[ser.length - 1].rank : null;
		if (m.forceRank) { fromMatch = m.forceRank; seasonRank = null; }
		fromMatch = seasonRank || fromMatch;
		var tierKey = fromMatch || E7Aggregate.rankKey(p.tier || '');
		var tierName = fromMatch ? cap(fromMatch) : (p.tier || T('banner.unranked'));

		var emblem = $('#e7rta-emblem');
		emblem.src = fromMatch ? E7Aggregate.emblemUrl(tierKey) : (p.emblem || E7Aggregate.emblemUrl(tierKey));
		emblem.alt = tierName + ' emblem';

		var avatar = $('#e7rta-avatar');
		if (p.avatar) { avatar.src = p.avatar; avatar.hidden = false; } else { avatar.hidden = true; }

		var who = p.name || (m.nick ? T('banner.player', { n: m.nick }) : T('banner.unknown'));
		$('#e7rta-name').textContent = who;
		$('#e7rta-meta').textContent = [p.server, p.clan].filter(Boolean).join(' · ') || (m.world || '');

		applyTheme(tierKey);
		$('#e7rta-tiername').textContent = tierName;
		// your sign: the zodiac of the hero you play most this view, drawn around the emblem
		var sign = v ? signOf(v) : null;
		raf(function () { drawConstellation(sign); });
		// the score itself is the season card's hero figure, so the tier line names the season instead
		$('#e7rta-points').textContent = p.score ? fmtScore(p.score) : (v ? v.label : '');
		// the banner already names the player; the top bar only says how much history was read
		$('#e7rta-identity').textContent = m.battleCount != null ? T('sub.gamesCaptured', { n: m.battleCount }) : '';
	}

	/* The season card leads with one hero figure (the score you're sitting on), a range meter that
	   places it between the season's low and peak, and a three-up record line. Sitting on the peak
	   earns a "season high" badge. */
	function renderSummary() {
		var v = state.view, s = v.summary, host = $('#e7rta-summary');
		clear(host);
		var atPeak = s.battles > 1 && s.lastScore != null && s.lastScore === s.peak;

		var hero = el('div', 'e7rta-hero' + (atPeak ? ' e7rta-hero--peak' : ''));
		var fig = el('span', 'e7rta-hero-v', String(s.lastScore));
		fig.setAttribute('data-count', String(s.lastScore));
		hero.appendChild(fig);
		var side = el('div', 'e7rta-hero-side');
		side.appendChild(el('span', 'e7rta-hero-k', T('season.score')));
		side.appendChild(el('span', 'e7rta-hero-d ' + (s.netDelta >= 0 ? 'e7rta-pos' : 'e7rta-neg'), signed(s.netDelta) + ' ' + T('season.sinceStart')));
		if (atPeak) side.appendChild(el('span', 'e7rta-hero-badge', T('season.high')));
		hero.appendChild(side);
		host.appendChild(hero);

		var span = s.peak - s.trough;
		var pos = span ? (100 * (s.lastScore - s.trough)) / span : 100;
		var range = el('div', 'e7rta-range');
		var track = el('div', 'e7rta-range-track');
		var fill = el('i', 'e7rta-range-fill'); fill.style.width = pos + '%';
		var mark = el('b', 'e7rta-range-mark'); mark.style.left = pos + '%';
		track.appendChild(fill); track.appendChild(mark);
		range.appendChild(track);
		var ends = el('div', 'e7rta-range-ends');
		ends.appendChild(el('span', null, T('season.low') + ' ' + s.trough));
		ends.appendChild(el('span', null, T('season.peak') + ' ' + s.peak));
		range.appendChild(ends);
		host.appendChild(range);

		var trio = el('div', 'e7rta-trio');
		[[T('season.record'), s.wins + '–' + s.losses], [T('season.winRate'), s.winRate + '%'], [T('season.sessions'), String(s.sessions)]].forEach(function (x) {
			var c = el('div', 'e7rta-trio-cell');
			c.appendChild(el('b', null, x[1]));
			c.appendChild(el('span', null, x[0]));
			trio.appendChild(c);
		});
		host.appendChild(trio);
	}

	/* Numbers that matter roll up into place on render. Proportional figures, no tabular-nums. */
	var reduceMotion = function () { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); };
	function countUp(scope) {
		if (!ROOT || reduceMotion()) return;
		Array.prototype.forEach.call((scope || ROOT).querySelectorAll('[data-count]'), function (node) {
			var to = Number(node.getAttribute('data-count'));
			if (!isFinite(to)) return;
			var pre = node.getAttribute('data-pre') || '', suf = node.getAttribute('data-suf') || '';
			var from = Math.abs(to) > 200 ? Math.round(to * 0.82) : 0;
			var t0 = null, dur = 900;
			var step = function (ts) {
				if (t0 == null) t0 = ts;
				var k = Math.min(1, (ts - t0) / dur);
				var e = k === 1 ? 1 : 1 - Math.pow(2, -10 * k);   // ease-out expo
				node.textContent = pre + Math.round(from + (to - from) * e) + suf;
				if (k < 1) raf(step);
			};
			raf(step);
		});
	}

	/* A pill list running to twenty tags is noise. Take the strongest from each category first so one
	   category can't crowd out the rest, then fill the remainder by impact strength. */
	var TAG_CAP = 5;
	var TAG_ORDER = { good: 0, neutral: 1, bad: 2 };

	/** Wry rules carry a straight fallback for weak signals, so the joke has to be earned. */
	function tagDetail(t) {
		var base = 'tag.' + t.key;
		var wry = T(base + '.detail', t.params);
		var dry = T(base + '.detailDry', t.params);
		var hasWry = wry !== base + '.detail';
		var hasDry = dry !== base + '.detailDry';
		if (t.impact >= 0.6 && hasWry) return wry;
		return hasDry ? dry : wry;
	}

	/** The evidence, drawn: for a comparison, a 0-100 track with the "rest" value as a hollow tick and
	    this slice as a solid dot, joined by a bar showing the gap; for a measured habit, a filled meter
	    (percent units only — counts and turns are just the figure). */
	function trendMarker(m) {
		var box = el('span', 'e7rta-trend-mk');
		if (!m) return box;
		var track = el('span', 'e7rta-mk-track');
		if (m.kind === 'versus') {
			var lo = Math.min(m.a.v, m.b.v), hi = Math.max(m.a.v, m.b.v);
			var gap = el('i', 'e7rta-mk-gap'); gap.style.left = lo + '%'; gap.style.width = (hi - lo) + '%';
			var b = el('i', 'e7rta-mk-b'); b.style.left = m.b.v + '%';
			var a = el('i', 'e7rta-mk-a'); a.style.left = m.a.v + '%';
			track.appendChild(gap); track.appendChild(b); track.appendChild(a);
		} else if (m.unit === '%') {
			var f = el('i', 'e7rta-mk-fill'); f.style.width = Math.max(0, Math.min(100, m.a.v)) + '%';
			track.appendChild(f);
		} else {
			box.classList.add('e7rta-trend-mk--none');
		}
		box.appendChild(track);
		return box;
	}

	function renderTags() {
		var host = $('#e7rta-tags');
		clear(host);
		var all = state.view.tags.slice();

		// expand params that need a translated word before they hit the template
		all.forEach(function (t) {
			if (!t.params || !t.params.elem) return;
			var p = {};
			for (var k in t.params) p[k] = t.params[k];
			p.elem = T('elem.' + t.params.elem);
			t.params = p;
		});

		var picked = [], used = {};
		['trend', 'playstyle', 'session', 'heroes'].forEach(function (c) {
			var best = null;
			all.forEach(function (t) { if (t.category === c && (!best || t.impact > best.impact)) best = t; });
			if (best) { picked.push(best); used[best.key] = 1; }
		});
		all.slice().sort(function (a, b) { return b.impact - a.impact; }).forEach(function (t) {
			if (picked.length < TAG_CAP && !used[t.key]) { picked.push(t); used[t.key] = 1; }
		});
		// a warning is the trend you most need to see: if the cap squeezed every one out, the strongest
		// warning takes the weakest slot
		if (!picked.some(function (t) { return t.tone === 'bad'; })) {
			var warn = all.filter(function (t) { return t.tone === 'bad'; }).sort(function (a, b) { return b.impact - a.impact; })[0];
			if (warn && picked.length >= TAG_CAP) {
				var weakest = picked.slice().sort(function (a, b) { return a.impact - b.impact; })[0];
				picked.splice(picked.indexOf(weakest), 1, warn);
			} else if (warn) picked.push(warn);
		}
		picked.sort(function (a, b) { return (TAG_ORDER[a.tone] - TAG_ORDER[b.tone]) || (b.impact - a.impact); });
		// an empty section is just a heading over nothing: hide the whole card instead
		if (host.parentNode) host.parentNode.hidden = !picked.length;
		// keep the columns level: with tags, the pick meters sit under the journey; without them, they
		// fill the middle column's gap and the journey takes the whole right column
		var cols = ROOT.querySelectorAll('.e7rta-col'), fpCard = $('#e7rta-fp') && $('#e7rta-fp').parentNode;
		if (fpCard && cols.length === 2) cols[picked.length ? 1 : 0].appendChild(fpCard);

		/* one row per trend: direction glyph, label, the evidence drawn as a mini marker, the figures, and
		   how sure we are. Tone colours only the glyph and the marker dot; text stays in ink. */
		picked.forEach(function (t) {
			var label = T('tag.' + t.key + '.label', t.params);
			var detail = tagDetail(t);
			var m = t.marker, heroes = (t.params && t.params.heroes) || [];
			var row = el('button', 'e7rta-trend e7rta-trend--' + t.tone);
			row.type = 'button';
			row.appendChild(el('span', 'e7rta-trend-ic', t.tone === 'good' ? '▲' : t.tone === 'bad' ? '▼' : '◆'));
			var name = el('span', 'e7rta-trend-name');
			heroes.forEach(function (h) { name.appendChild(icon(E7Aggregate.heroPortrait(h.code), h.name, 'e7rta-trend-hero')); });
			name.appendChild(el('span', null, label));
			row.appendChild(name);
			row.appendChild(trendMarker(m));
			var fig = el('span', 'e7rta-trend-fig');
			if (m) {
				var fmtV = function (x) { return m.unit === '%' ? x.v + '%' : x.v + ' ' + T('unit.' + m.unit); };
				fig.appendChild(el('b', null, fmtV(m.a)));
				if (m.b) fig.appendChild(el('em', null, T('tagm.vs') + ' ' + fmtV(m.b)));
			}
			row.appendChild(fig);
			if (m) row.appendChild(el('span', 'e7rta-trend-conf e7rta-trend-conf--' + m.conf, T('conf.' + m.conf)));
			var evidence = !m ? '' : '<br><span class="e7rta-tip-ev">' + T(m.a.k) + ': ' + m.a.v + (m.unit === '%' ? '%' : '') + ' · ' + T('fp.games', { n: m.a.n }) +
				(m.b ? '<br>' + T(m.b.k) + ': ' + m.b.v + '% · ' + T('fp.games', { n: m.b.n }) : '') +
				'<br>' + T('conf.label') + ': ' + T('conf.' + m.conf) + (m.z != null ? ' (z = ' + m.z + ')' : '') + '</span>';
			row.setAttribute('aria-label', label + ': ' + detail);
			bindTip(row, function () { return '<b>' + label + '</b><br>' + detail + evidence; });
			host.appendChild(row);
		});
	}

	/* ---------- recent form + knobs ---------- */
	function renderRecent() {
		var v = state.view, r = v.recent;
		$('#e7rta-recent-sub').textContent = T('sub.lastGames', { n: r.n });
		var strip = $('#e7rta-formstrip');
		clear(strip);
		// most recent game first, so the current run leads the strip
		var form = r.form.slice().reverse();
		form.forEach(function (w, i) {
			var d = el('span', 'e7rta-pip ' + (w ? 'e7rta-pip--win' : 'e7rta-pip--loss'));
			d.title = T('sess.gameN', { n: form.length - i }) + ': ' + (w ? T('match.win') : T('match.loss'));
			strip.appendChild(d);
		});
		var boxHost = $('#e7rta-recent-boxes');
		clear(boxHost);
		var cur = v.streaks.current;
		// the glow on each tile scales with its own metric; the extremes shimmer
		var boxes = [
			{ k: T('box.winRate'), v: r.winRate + '%', heat: heat(r.winRate, 50, 70), shimmer: r.winRate >= 70, count: r.winRate, suf: '%' },
			{ k: T('box.net'), v: signed(r.net), heat: heat(r.net, 0, 120), count: r.net, pre: r.net > 0 ? '+' : '' },
			{ k: T('box.avg'), v: signed(r.avgDelta) },
			{ k: T('box.streak'), v: (cur.win ? 'W' : 'L') + cur.length, heat: cur.win ? heat(cur.length, 2, 5) : 0, shimmer: cur.win && cur.length >= 5 }
		];
		boxes.forEach(function (b) {
			var box = el('div', 'e7rta-box');
			if (b.heat > 0) {
				box.classList.add('e7rta-box--hot');
				box.style.setProperty('--e7rta-heat', b.heat.toFixed(2));
			}
			if (b.shimmer) box.classList.add('e7rta-box--shimmer');
			var val = el('span', 'e7rta-box-v', b.v);
			if (b.count != null) {
				val.setAttribute('data-count', String(b.count));
				if (b.pre) val.setAttribute('data-pre', b.pre);
				if (b.suf) val.setAttribute('data-suf', b.suf);
			}
			box.appendChild(val);
			box.appendChild(el('span', 'e7rta-box-k', b.k));
			boxHost.appendChild(box);
		});
	}

	/* Trading-card holo: the card tilts toward the pointer and a foil light tracks it. No loop — it only
	   moves when you move. Skipped entirely under reduced motion. */
	function bindHolo(node) {
		node.classList.add('e7rta-holo');
		if (reduceMotion()) return;
		node.addEventListener('pointermove', function (ev) {
			var r = node.getBoundingClientRect();
			var x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
			var y = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
			node.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
			node.style.setProperty('--my', (y * 100).toFixed(1) + '%');
			node.style.setProperty('--ry', ((x - 0.5) * 10).toFixed(2) + 'deg');
			node.style.setProperty('--rx', ((0.5 - y) * 8).toFixed(2) + 'deg');
		});
		node.addEventListener('pointerleave', function () {
			['--mx', '--my', '--rx', '--ry'].forEach(function (k) { node.style.removeProperty(k); });
		});
	}

	/** Normalises a metric onto 0-1 so the glow can scale with it. */
	function heat(value, lo, hi) { return Math.max(0, Math.min(1, (value - lo) / (hi - lo))); }

	function renderKnobs() {
		var pl = state.view.playstyle, host = $('#e7rta-knobs');
		clear(host);
		var knobs = [
			{ title: T('knob.lineup'), left: T('knob.forcer'), right: T('knob.flexible'), value: pl.flex.value, note: pl.flex.n ? T('knob.lineupNote', { v: pl.flex.value, n: pl.flex.n }) : T('knob.noneGames') },
			{ title: T('knob.length'), left: T('knob.siege'), right: T('knob.blitz'), value: pl.tempo.value, note: pl.tempo.n ? T('knob.lengthNote', { turns: pl.tempo.avgTurns }) : T('knob.noTurns') },
			{ title: T('knob.turn'), left: T('knob.reaction'), right: T('knob.initiative'), value: pl.initiative.value, note: pl.initiative.n ? T('knob.turnNote', { v: pl.initiative.value, n: pl.initiative.n }) : T('knob.noGauge') }
		];
		knobs.forEach(function (k) {
			var wrap = el('div', 'e7rta-knob');
			var head = el('div', 'e7rta-knob-head');
			head.appendChild(el('span', 'e7rta-knob-title', k.title));
			head.appendChild(el('span', 'e7rta-knob-note', k.note));
			wrap.appendChild(head);
			var scale = el('div', 'e7rta-knob-scale');
			scale.appendChild(el('span', 'e7rta-knob-end', k.left));
			var track = el('div', 'e7rta-knob-track');
			var mark = el('i');
			mark.style.left = Math.max(0, Math.min(100, k.value)) + '%';
			track.appendChild(mark);
			scale.appendChild(track);
			scale.appendChild(el('span', 'e7rta-knob-end', k.right));
			wrap.appendChild(scale);
			host.appendChild(wrap);
		});
	}

	/* ---------- charts ---------- */
	/* The journey is the centrepiece: ONE axis (score), segments coloured by the tier held at each
	   match, faint bands behind each tier run, a flag where a higher tier is reached, the season peak
	   labelled, the current score labelled at the end, and a crosshair under the tooltip. */
	var journeyRegistered = false;
	function registerJourneyPlugin() {
		if (journeyRegistered) return;
		journeyRegistered = true;
		Chart.register({
			id: 'e7rtaJourney',
			beforeDatasetsDraw: function (chart) {
				var o = (chart.options.plugins || {}).e7rtaJourney;
				var a = chart.chartArea, meta = chart.getDatasetMeta(0);
				/* registered globally, so every other chart passes through here with empty options */
				if (!o || !o.runs || !a || !meta || !meta.data.length) return;
				var ctx = chart.ctx, pts = meta.data;
				ctx.save();
				o.runs.forEach(function (run) {
					var x0 = run.from === 0 ? a.left : (pts[run.from - 1].x + pts[run.from].x) / 2;
					var x1 = run.to === pts.length - 1 ? a.right : (pts[run.to].x + pts[run.to + 1].x) / 2;
					var g = ctx.createLinearGradient(0, a.top, 0, a.bottom);
					g.addColorStop(0, hexA(run.color, 0.13)); g.addColorStop(1, hexA(run.color, 0.02));
					ctx.fillStyle = g;
					ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
					if (run.up) {
						ctx.strokeStyle = hexA(run.color, 0.55); ctx.lineWidth = 1;
						ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, a.top); ctx.lineTo(Math.round(x0) + 0.5, a.bottom); ctx.stroke();
						ctx.fillStyle = run.color;
						ctx.beginPath(); ctx.moveTo(x0, a.top - 1); ctx.lineTo(x0 + 4, a.top + 3); ctx.lineTo(x0, a.top + 7); ctx.lineTo(x0 - 4, a.top + 3); ctx.closePath(); ctx.fill();
						/* the label sits at the BOTTOM of the plot: the peak and current-score labels own the top */
						ctx.fillStyle = COL.muted; ctx.font = '700 9.5px ui-sans-serif, system-ui, sans-serif';
						ctx.textAlign = x0 > a.right - 80 ? 'right' : 'left';
						ctx.fillText(run.label.toUpperCase(), x0 + (ctx.textAlign === 'right' ? -7 : 7), a.bottom - 6);
					}
				});
				ctx.restore();
			},
			afterDatasetsDraw: function (chart) {
				var o = (chart.options.plugins || {}).e7rtaJourney;
				var a = chart.chartArea, meta = chart.getDatasetMeta(0);
				if (!o || !o.runs || !a || !meta || !meta.data.length) return;
				var ctx = chart.ctx, pts = meta.data;
				ctx.save();
				var tip = chart.tooltip;
				if (tip && tip.getActiveElements && tip.getActiveElements().length) {
					var cx = Math.round(tip.getActiveElements()[0].element.x) + 0.5;
					ctx.strokeStyle = COL.line; ctx.lineWidth = 1;
					ctx.beginPath(); ctx.moveTo(cx, a.top); ctx.lineTo(cx, a.bottom); ctx.stroke();
				}
				var label = function (i, text, strong) {
					var p = pts[i]; if (!p) return;
					ctx.font = (strong ? '800 11px' : '700 10px') + ' ui-sans-serif, system-ui, sans-serif';
					ctx.fillStyle = strong ? COL.ink : COL.muted;
					var right = p.x > a.right - 60;
					ctx.textAlign = right ? 'right' : (p.x < a.left + 40 ? 'left' : 'center');
					ctx.fillText(text, right ? p.x - 8 : (ctx.textAlign === 'left' ? p.x + 8 : p.x), p.y - 11);
				};
				label(o.peak, T('journey.peak').toUpperCase() + ' ' + o.peakScore, true);
				if (o.last !== o.peak) label(o.last, String(o.lastScore), false);
				ctx.restore();
			}
		});
	}
	function hexA(hex, a) {
		var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
		return m ? 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',' + a + ')' : 'rgba(255,255,255,' + a + ')';
	}

	function renderJourney() {
		var rec = state.view.series;
		if (!rec.length) return;
		registerJourneyPlugin();
		var colors = rec.map(function (r) { return RANK_COLORS[r.rank] || RANK_COLORS.unranked; });
		var scores = rec.map(function (r) { return r.score; });
		var peak = 0;
		scores.forEach(function (s, i) { if (s >= scores[peak]) peak = i; });
		/* contiguous tier runs; a run starting on a higher tier than the one before is a rank-up */
		var runs = [];
		rec.forEach(function (r, i) {
			var k = r.rank || 'unranked';
			var cur = runs[runs.length - 1];
			if (cur && cur.rank === k) { cur.to = i; return; }
			var up = !!cur && THEME_KEYS.indexOf(k) > THEME_KEYS.indexOf(cur.rank);
			runs.push({ rank: k, from: i, to: i, color: RANK_COLORS[k] || RANK_COLORS.unranked, up: up, label: T('journey.rankUp', { rank: cap(k) }) });
		});
		var dot = function (i) { return i === peak || i === rec.length - 1 ? 4.5 : 0; };
		make('e7rta-c-journey', {
			type: 'line',
			data: {
				labels: rec.map(function (_, i) { return i + 1; }),
				datasets: [{
					data: scores,
					borderWidth: 2.25, tension: 0.28, fill: true, borderColor: COL.accent,
					pointRadius: rec.map(function (_, i) { return dot(i); }),
					pointHoverRadius: 5, pointHitRadius: 12,
					pointBackgroundColor: rec.map(function (_, i) { return i === peak ? COL.ink : colors[i]; }),
					pointBorderColor: COL.panel, pointBorderWidth: 2,
					backgroundColor: function (c) {
						var a = c.chart.chartArea; if (!a) return 'transparent';
						var g = c.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
						g.addColorStop(0, COL.accentSoft || 'transparent'); g.addColorStop(1, 'transparent');
						return g;
					},
					segment: { borderColor: function (c) { return colors[c.p1DataIndex] || COL.accent; } }
				}]
			},
			options: {
				layout: { padding: { top: 24, right: 6, left: 2 } },
				interaction: { intersect: false, mode: 'index' },
				plugins: {
					e7rtaJourney: { runs: runs, peak: peak, peakScore: scores[peak], last: rec.length - 1, lastScore: scores[rec.length - 1] },
					tooltip: {
						callbacks: {
							title: function (c) { return T('hero.message', { i: c[0].label }); },
							label: function (c) {
								var r = at(rec, c.dataIndex);
								if (!r) return '';
								return [T('hero.ptsRank', { score: r.score, rank: cap(r.rank || 'unranked') }), (r.win ? T('match.win') : T('match.loss')) + ' ' + signed(r.delta)];
							}
						}
					}
				},
				scales: {
					x: axis({ display: false }),
					y: axis({ grace: '4%', ticks: { color: COL.faint, font: { size: 10 }, maxTicksLimit: 6 } })
				}
			}
		});
	}
	/* Two win rates, each against 100%: a meter list, not a chart. The stronger side gets the accent;
	   the 50% tick on each track is the break-even line. */
	function renderFirstPick() {
		var f = state.view.firstPickAdvantage, host = $('#e7rta-fp');
		clear(host);
		var rows = [[T('hero.firstPick'), f.me], [T('hero.secondPick'), f.opp]];
		var best = f.me.games && f.opp.games ? (f.me.winRate >= f.opp.winRate ? 0 : 1) : -1;
		rows.forEach(function (r, i) {
			var d = r[1];
			var row = el('div', 'e7rta-meter' + (i === best ? ' e7rta-meter--best' : ''));
			row.tabIndex = 0;
			row.appendChild(el('span', 'e7rta-meter-k', r[0]));
			var track = el('div', 'e7rta-meter-track');
			var fill = el('i'); fill.style.width = (d.games ? d.winRate : 0) + '%';
			track.appendChild(fill);
			row.appendChild(track);
			var fig = el('span', 'e7rta-meter-v');
			fig.appendChild(el('b', null, d.games ? d.winRate + '%' : '—'));
			fig.appendChild(el('em', null, T('fp.games', { n: d.games })));
			row.appendChild(fig);
			bindTip(row, function () { return '<b>' + r[0] + '</b><br>' + T('hero.fpTip', { pct: d.winRate, games: d.games }) + '<br>' + T('hero.split', { w: d.wins, l: d.games - d.wins }); });
			host.appendChild(row);
		});
	}

	/* ---------- standout moments ----------
	   Six trophies pulled from the season: each is a real stat with a plain label; the kicker on top is
	   the flavour. A trophy past its "rare" bar shimmers in the rank's metal. Missing stats drop out. */
	function highlightsOf(v) {
		var rec = v.series, out = [];
		if (!rec.length) return out;
		var n = v.streaks.longestWin;
		if (n >= 2) out.push({ id: 'streak', value: 'W' + n, sub: T('hl.streak.s', { n: n }), rare: n >= 5 });

		// biggest climb: the largest rise from any low to a later high
		var low = rec[0].before != null ? rec[0].before : rec[0].score, best = 0, from = null, to = null;
		rec.forEach(function (r) {
			if (r.score - low > best) { best = r.score - low; from = low; to = r.score; }
			if (r.score < low) low = r.score;
		});
		if (best > 0) out.push({ id: 'climb', value: '+' + best, count: best, pre: '+', sub: T('hl.climb.s', { from: from, to: to }), rare: best >= 150 });

		var sess = v.sessions.slice().sort(function (a, b) { return b.netDelta - a.netDelta; })[0];
		if (sess && sess.netDelta > 0) out.push({ id: 'sess', value: signed(sess.netDelta), count: sess.netDelta, pre: '+', sub: T('hl.sess.s', { i: sess.i, w: sess.wins, l: sess.losses }), rare: sess.netDelta >= 80 });

		var bh = bestHour(v);
		if (bh && bh.winRate >= 50) out.push({ id: 'prime', value: bh.key + ':00', sub: T('hl.prime.s', { pct: bh.winRate, n: bh.battles }), rare: bh.winRate >= 65 });

		var mvp = v.heroes.slice().sort(function (a, b) { return (b.mvp || 0) - (a.mvp || 0); })[0];
		if (mvp && mvp.mvp > 0) out.push({ id: 'mvp', value: mvp.mvp + '×', sub: mvp.name, portrait: mvp.portrait, rare: mvp.mvp >= 5 });

		var fast = null;
		rec.forEach(function (r) { if (r.win && r.turns != null && r.turns > 0 && (!fast || r.turns < fast.turns)) fast = r; });
		if (fast) out.push({ id: 'fast', value: String(fast.turns), unit: T('unit.turns'), sub: fmtDate(fast.t), rare: fast.turns <= 8 });
		return out;
	}
	function renderHighlights() {
		var v = state.view, host = $('#e7rta-hl-cards');
		clear(host);
		var list = highlightsOf(v);
		$('#e7rta-hl-sub').textContent = v.label || '';
		list.forEach(function (h, i) {
			var c = el('div', 'e7rta-trophy e7rta-trophy--' + h.id + (h.rare ? ' e7rta-trophy--rare' : ''));
			c.style.setProperty('--i', i);
			c.appendChild(el('span', 'e7rta-trophy-kick', T('hl.' + h.id + '.k')));
			var row = el('div', 'e7rta-trophy-row');
			if (h.portrait) row.appendChild(icon(h.portrait, h.sub, 'e7rta-trophy-img'));
			var val = el('span', 'e7rta-trophy-v', h.value);
			if (h.count != null) { val.setAttribute('data-count', String(h.count)); if (h.pre) val.setAttribute('data-pre', h.pre); }
			row.appendChild(val);
			if (h.unit) row.appendChild(el('span', 'e7rta-trophy-unit', h.unit));
			c.appendChild(row);
			c.appendChild(el('span', 'e7rta-trophy-l', T('hl.' + h.id + '.l')));
			c.appendChild(el('span', 'e7rta-trophy-s', h.sub));
			if (h.rare) bindHolo(c);
			host.appendChild(c);
		});
		renderPrime(v);
	}

	/* Win rate by hour of day: emphasis form. Every hour in a quiet neutral, the best hour (3+ games)
	   in the accent; bar opacity follows sample size so a 1-game 100% can't shout. */
	/** The hour you win most in (3+ games); ties go to the hour with more games. Shared by the
	    trophy and the chart so they can never disagree. */
	function bestHour(v) {
		return (v.byHour || []).filter(function (h) { return h.battles >= 3; }).sort(function (a, b) { return (b.winRate - a.winRate) || (b.battles - a.battles); })[0] || null;
	}
	function renderPrime(v) {
		var hours = (v.byHour || []).slice().sort(function (a, b) { return a.key < b.key ? -1 : 1; });
		var bh = bestHour(v), bestKey = bh ? bh.key : null;
		var maxN = hours.reduce(function (m, h) { return Math.max(m, h.battles); }, 1);
		$('#e7rta-t-prime').textContent = T('prime.title');
		$('#e7rta-prime-note').textContent = T('prime.note');
		make('e7rta-c-prime', {
			type: 'bar',
			data: {
				labels: hours.map(function (h) { return h.key; }),
				datasets: [{
					data: hours.map(function (h) { return h.winRate; }),
					backgroundColor: hours.map(function (h) {
						if (h.key === bestKey) return COL.accent;
						return hexA(RANK_COLORS.unranked, h.battles < 3 ? 0.16 : 0.28 + 0.4 * (h.battles / maxN));
					}),
					borderRadius: 4, borderSkipped: false, barPercentage: 0.8, categoryPercentage: 0.92
				}]
			},
			options: {
				plugins: { tooltip: { callbacks: {
					title: function (c) { return c[0].label + ':00'; },
					label: function (c) { var h = at(hours, c.dataIndex); return h ? [T('prime.tip', { pct: h.winRate, w: h.wins, l: h.battles - h.wins }), T('fp.games', { n: h.battles })] : ''; }
				} } },
				scales: {
					x: axis({ grid: { display: false }, ticks: { color: COL.faint, font: { size: 9.5 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }),
					y: axis({ min: 0, max: 100, grid: { drawTicks: false, color: function (c) { return c.tick && c.tick.value === 50 ? COL.line : COL.lineSoft; } }, ticks: { color: COL.faint, font: { size: 10 }, stepSize: 25, callback: function (x) { return x + '%'; } } })
				}
			}
		});
	}

	function rolling(records, win) {
		var out = [];
		for (var i = win - 1; i < records.length; i++) { var w = 0; for (var j = i - win + 1; j <= i; j++) if (records[j].win) w++; out.push({ i: i, v: (100 * w) / win }); }
		return out;
	}
	function renderSessions() {
		var S = state.view.sessions;
		var stats = $('#e7rta-session-stats');
		clear(stats);
		if (!S.length) { stats.appendChild(el('span', 'e7rta-chip', T('chip.noSessions'))); return; }
		var best = S.slice().sort(function (a, b) { return b.netDelta - a.netDelta; })[0];
		var pool = S.filter(function (s) { return s.battles >= 8; });
		var worst = (pool.length ? pool : S).slice().sort(function (a, b) { return a.winRate - b.winRate; })[0];
		[[T('chip.sessions'), String(state.view.summary.sessions)], [T('chip.avgLength'), state.view.summary.avgSessionGames + ' ' + T('unit.games')], [T('chip.best'), 'S' + best.i + ' ' + signed(best.netDelta)], [T('chip.toughest'), 'S' + worst.i + ' ' + worst.winRate + '%']]
			.forEach(function (c) { var s = el('span', 'e7rta-chip'); s.appendChild(el('b', null, c[1])); var t = document.createTextNode(' ' + c[0]); s.appendChild(t); stats.appendChild(s); });
		var sel = state.view.sessions[state.session];
		var nav = $('#e7rta-session-nav');
		clear(nav);
		if (sel) {
			nav.appendChild(el('span', 'e7rta-chip e7rta-chip--' + (sel.winRate >= 50 ? 'win' : 'loss'), T('chip.session', { i: sel.i, w: sel.wins, l: sel.losses, pct: sel.winRate, net: signed(sel.netDelta) })));
			nav.appendChild(el('span', 'e7rta-chip', fmtDate(sel.start) + ' ' + fmtTime(sel.start) + '–' + fmtTime(sel.end) + ' · ' + sel.durationMin + T('unit.minShort')));
		}
		/* One axis: net points per session, diverging from zero. Win rate lives in the tooltip. The
		   selected session is ringed in ink rather than recoloured, so its sign still reads. */
		var bar = make('e7rta-c-sessions', {
			type: 'bar',
			data: {
				labels: S.map(function (s) { return 'S' + s.i; }),
				datasets: [{
					data: S.map(function (s) { return s.netDelta; }),
					backgroundColor: S.map(function (s, i) { return s.netDelta >= 0 ? COL.win : COL.loss; }),
					borderColor: S.map(function (s, i) { return i === state.session ? COL.ink : 'transparent'; }),
					borderWidth: S.map(function (s, i) { return i === state.session ? 2 : 0; }),
					borderRadius: 4, borderSkipped: false, barPercentage: 0.62, categoryPercentage: 0.9
				}]
			},
			options: {
				plugins: { tooltip: { callbacks: {
					title: function (c) { var s = S[c[0].dataIndex]; return T('chip.sessions') + ' ' + s.i + ' · ' + fmtDate(s.start) + ' ' + fmtTime(s.start); },
					label: function (c) { var s = S[c.dataIndex]; return [T('hero.split', { w: s.wins, l: s.losses }) + ' (' + s.winRate + '%)', T('sum.net') + ' ' + signed(s.netDelta), s.battles + ' ' + T('unit.games') + ' · ' + s.durationMin + T('unit.minShort')]; }
				} } },
				onClick: function (evt, els) {
					if (els && els.length) {
						var idx = els[0].index;
						// defer: rebuilding the chart from inside its own click handler tears down the
						// plugin registry while Chart.js is still dispatching the event
						setTimeout(function () {
							state.session = idx;
							renderTab();
							scheduleFlush();
						}, 0);
					}
				},
				scales: {
					x: axis({ grid: { display: false } }),
					y: axis({
						grace: '8%',
						grid: { drawTicks: false, color: function (c) { return c.tick && c.tick.value === 0 ? COL.line : COL.lineSoft; } },
						ticks: { color: COL.faint, font: { size: 10 }, maxTicksLimit: 5, callback: function (v) { return v > 0 ? '+' + v : v; } }
					})
				}
			}
		});
		return bar;
	}

	/* ---------- bottom tabs ---------- */
	function buildTablist() {
		var host = $('#e7rta-tablist');
		clear(host);
		[['matches', T('tab.matches')], ['heroes', T('tab.heroes')], ['sessions', T('tab.sessions')]].forEach(function (t) {
			var b = el('button', 'e7rta-tab', t[1]);
			b.type = 'button'; b.setAttribute('role', 'tab');
			b.setAttribute('aria-selected', String(state.tab === t[0]));
			b.addEventListener('click', function () { state.tab = t[0]; buildTablist(); renderTab(); scheduleFlush(); });
			host.appendChild(b);
		});
	}
	function renderTab() {
		var host = $('#e7rta-panel');
		clear(host);
		if (state.tab === 'sessions') sessionsTab(host);
		else if (state.tab === 'matches') matchesTab(host);
		else heroesTab(host);
	}

	function chartBlock(host, id, cls) {
		var wrap = el('div', 'e7rta-canvaswrap ' + (cls || ''));
		var cv = el('canvas'); cv.id = id;
		wrap.appendChild(cv); host.appendChild(wrap);
		return wrap;
	}

	var IMGS = {};
	var portraitsRegistered = false;
	function registerPortraitPlugin() {
		if (portraitsRegistered) return;
		portraitsRegistered = true;
		Chart.register({
			id: 'e7rtaPortraits',
			afterDatasetsDraw: function (chart) {
				var opts = (chart.options.plugins || {}).e7rtaPortraits;
				var codes = opts && opts.codes;
				if (!codes || !chart.chartArea) return;
				var meta = chart.getDatasetMeta(0);
				if (!meta || !meta.data) return;
				var ctx = chart.ctx;
				/* horizontal bars carry their labels in the left gutter; vertical ones keep them below */
				var side = chart.options.indexAxis === 'y';
				var size = side ? 20 : 28;
				var drawn = 0;
				meta.data.forEach(function (bar, i) {
					var x = side ? chart.chartArea.left - size - 6 : bar.x - size / 2;
					var y = side ? bar.y - size / 2 : chart.chartArea.bottom + 7;
					var radius = side ? 4 : 6;
					var img = IMGS[codes[i]];
					ctx.save();
					ctx.beginPath();
					if (ctx.roundRect) ctx.roundRect(x, y, size, size, radius); else ctx.rect(x, y, size, size);
					ctx.clip();
					/* the CDN sends no CORS headers, so drawing these taints the canvas — fine for display */
					if (img && img.complete && img.naturalWidth) { ctx.drawImage(img, x, y, size, size); drawn++; }
					else { ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(x, y, size, size); }
					ctx.restore();
					ctx.strokeStyle = 'rgba(255,255,255,.14)';
					ctx.lineWidth = 1;
					ctx.beginPath();
					if (ctx.roundRect) ctx.roundRect(x, y, size, size, radius); else ctx.rect(x, y, size, size);
					ctx.stroke();
				});
				chart.$e7PortraitsDrawn = drawn;
			}
		});
	}
	function preloadPortraits(heroes, done) {
		var cache = {}, left = heroes.length;
		if (!left) { done(cache); return; }
		heroes.forEach(function (h) {
			var img = new Image();
			img.onload = img.onerror = function () { if (--left <= 0) done(cache); };
			img.src = h.portrait;
			cache[h.code] = img;
		});
	}
	function fmtInt(n) { return Math.round(Number(n) || 0).toLocaleString(); }
	function ordinal(n) { return n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'; }
	/** Vietnamese doesn't take English ordinal suffixes on pick slots. */
	function slotName(n) { return E7I18n.lang() === 'vi' ? String(n) : n + ordinal(n); }
	/* Chart.js builds its tooltip model against the live chart, which can outrun the array a callback
	   closed over — so an indexed lookup is never trusted to be in range. */
	function at(list, i) { return (list && i >= 0 && i < list.length) ? list[i] : null; }
	function icon(src, label, cls) {
		var img = el('img', cls);
		img.src = src;
		img.alt = label || '';
		img.loading = 'lazy';
		img.addEventListener('error', function () {
			var fb = el('span', 'e7rta-icon-fb', String(label || '?').slice(0, 2).toUpperCase());
			if (img.parentNode) img.parentNode.replaceChild(fb, img);
		});
		return img;
	}
	function iconStrip(list, max) {
		var wrap = el('div', 'e7rta-iconstrip');
		if (!list || !list.length) { wrap.appendChild(el('span', 'e7rta-sub', '—')); return wrap; }
		list.slice(0, max).forEach(function (x) {
			var im = icon(x.icon, x.name, 'e7rta-iconstrip-img');
			bindTip(im, function () { return '<b>' + x.name + '</b><br>' + T('d.iconMeta', { games: x.games, pct: x.pct }); });
			wrap.appendChild(im);
		});
		return wrap;
	}
	function tile(k, v) {
		var d = el('div', 'e7rta-hd-tile');
		d.appendChild(el('span', 'e7rta-hd-tilev', String(v)));
		d.appendChild(el('span', 'e7rta-hd-tilek', k));
		return d;
	}
	function iconList(list, emptyMsg) {
		var box = el('div', 'e7rta-hd-icons');
		if (!list.length) { box.appendChild(el('span', 'e7rta-sub', emptyMsg)); return box; }
		list.slice(0, 10).forEach(function (x) {
			var row = el('div', 'e7rta-hd-icon');
			row.appendChild(icon(x.icon, x.name, 'e7rta-hd-iconimg'));
			var txt = el('div', 'e7rta-hd-icontext');
			txt.appendChild(el('span', 'e7rta-hd-iconname', x.name));
			txt.appendChild(el('span', 'e7rta-hd-iconmeta', T('d.iconMeta', { games: x.games, pct: x.pct })));
			row.appendChild(txt);
			box.appendChild(row);
		});
		return box;
	}
	/* The hero profile: who and how well (header), recent form with this hero, stats ranked against the
	   rest of your roster (so a number means something), the draft (which slot, which side) and the best
	   partners and build. Plain HTML — no generic charts. */
	function heroDetail(h) {
		var d = el('div', 'e7rta-hdetail e7rta-hp');
		var roster = state.view.heroes.filter(function (x) { return x.games >= 3; });

		var head = el('div', 'e7rta-hp-head');
		var face = el('div', 'e7rta-hp-face');
		face.appendChild(icon(h.portrait, h.name, 'e7rta-hp-img'));
		head.appendChild(face);
		var who = el('div', 'e7rta-hp-who');
		who.appendChild(el('strong', 'e7rta-hp-name', h.name));
		who.appendChild(el('span', 'e7rta-hp-role', [h.element || '', h.role || ''].filter(Boolean).join(' · ')));
		who.appendChild(wlBar(h.wins, h.games - h.wins, 1));
		head.appendChild(who);
		var figs = el('div', 'e7rta-hp-figs');
		[[h.winRate + '%', T('d.winShort')], [String(h.games), T('t.games')], [h.mvpRate + '%', T('d.mvp')], [signed(h.avgDelta), T('d.avgPts')]].forEach(function (f, i) {
			var c = el('div', 'e7rta-hp-fig' + (i === 0 ? ' e7rta-hp-fig--lead' : ''));
			c.appendChild(el('b', null, f[0])); c.appendChild(el('span', null, f[1]));
			figs.appendChild(c);
		});
		head.appendChild(figs);
		d.appendChild(head);

		var grid = el('div', 'e7rta-hp-grid');
		var section = function (title) { var s = el('div', 'e7rta-hp-sec'); s.appendChild(el('h5', 'e7rta-hd-h5', title)); grid.appendChild(s); return s; };

		/* recent form with this hero */
		var games = state.view.series.filter(function (r) { return (r.playedCodes || []).indexOf(h.code) >= 0; });
		var recent = games.slice(-16);
		var f1 = section(T('hp.form'));
		var pips = el('div', 'e7rta-hp-pips');
		recent.forEach(function (r) {
			var p = el('i', 'e7rta-pip ' + (r.win ? 'e7rta-pip--win' : 'e7rta-pip--loss'));
			p.title = fmtDate(r.t) + ' · ' + signed(r.delta);
			pips.appendChild(p);
		});
		f1.appendChild(pips);
		var net = recent.reduce(function (s, r) { return s + r.delta; }, 0), rw = recent.filter(function (r) { return r.win; }).length;
		f1.appendChild(el('p', 'e7rta-hp-note', T('hp.formNote', { n: recent.length, w: rw, l: recent.length - rw, net: signed(net) })));

		/* stats, ranked inside your roster */
		var f2 = section(T('hp.stats'));
		[['avgDamage', T('d.dmg')], ['avgDamageTaken', T('d.taken')], ['avgRecovery', T('d.heal')], ['avgKills', T('d.kills')], ['avgCR', T('d.cr')]].forEach(function (m) {
			var v = h[m[0]];
			if (v == null) return;
			var ranked = roster.filter(function (x) { return x[m[0]] != null; }).sort(function (a, b) { return b[m[0]] - a[m[0]]; });
			var idx = ranked.indexOf(h), top = ranked.length ? ranked[0][m[0]] : 0;
			var row = el('div', 'e7rta-hp-stat');
			row.appendChild(el('span', 'e7rta-hp-stat-k', m[1]));
			var tr = el('span', 'e7rta-hp-stat-track'), fi = el('i');
			fi.style.width = (top ? Math.round((100 * v) / top) : 0) + '%';
			tr.appendChild(fi); row.appendChild(tr);
			row.appendChild(el('b', 'e7rta-hp-stat-v', m[0] === 'avgKills' || m[0] === 'avgCR' ? String(v) : fmtInt(v)));
			row.appendChild(el('span', 'e7rta-hp-stat-rank' + (idx === 0 ? ' e7rta-hp-stat-rank--top' : ''), idx >= 0 ? '#' + (idx + 1) + ' / ' + ranked.length : '—'));
			f2.appendChild(row);
		});

		/* draft: which slot (heat strip) and which side (meters) */
		var f3 = section(T('hp.draft'));
		var heat = el('div', 'e7rta-hp-slots');
		var maxS = h.slots.reduce(function (m, s) { return Math.max(m, s.games); }, 1);
		h.slots.forEach(function (s) {
			var c = el('div', 'e7rta-hp-slot' + (s.games ? '' : ' e7rta-hp-slot--none'));
			c.style.setProperty('--a', (s.games / maxS).toFixed(2));
			c.appendChild(el('span', 'e7rta-hp-slot-n', slotName(s.slot)));
			c.appendChild(el('b', null, s.games ? s.winRate + '%' : '—'));
			c.appendChild(el('span', 'e7rta-hp-slot-g', T('fp.games', { n: s.games })));
			heat.appendChild(c);
		});
		f3.appendChild(heat);
		var side = el('div', 'e7rta-meters e7rta-meters--sm');
		[[T('hero.firstPick'), h.firstPickWinRate, h.firstPickGames], [T('hero.secondPick'), h.secondPickWinRate, h.secondPickGames]].forEach(function (x) {
			var row = el('div', 'e7rta-meter');
			row.appendChild(el('span', 'e7rta-meter-k', x[0]));
			var t = el('div', 'e7rta-meter-track'), i2 = el('i'); i2.style.width = (x[2] ? x[1] : 0) + '%'; t.appendChild(i2); row.appendChild(t);
			var v = el('span', 'e7rta-meter-v'); v.appendChild(el('b', null, x[2] ? x[1] + '%' : '—')); v.appendChild(el('em', null, T('fp.games', { n: x[2] }))); row.appendChild(v);
			side.appendChild(row);
		});
		f3.appendChild(side);

		/* partners and build */
		var f4 = section(T('hp.partners'));
		var comps = (h.companions || []).slice(0, 5);
		if (!comps.length) f4.appendChild(el('p', 'e7rta-sub', T('hero.noCompanions')));
		comps.forEach(function (c) {
			var row = el('div', 'e7rta-hp-partner');
			row.appendChild(icon(E7Aggregate.heroPortrait(c.code), c.name, 'e7rta-hp-partner-img'));
			row.appendChild(el('span', 'e7rta-hp-partner-name', c.name));
			row.appendChild(wlBar(c.wins, c.games - c.wins, 1));
			row.appendChild(el('b', 'e7rta-hp-partner-rec', c.winRate + '% · ' + c.wins + '–' + (c.games - c.wins)));
			f4.appendChild(row);
		});
		var build = el('div', 'e7rta-hp-build');
		(h.setsList || []).slice(0, 4).concat((h.artifactsList || []).slice(0, 2)).forEach(function (x) {
			var b = el('span', 'e7rta-hp-gear');
			b.appendChild(icon(x.icon, x.name, 'e7rta-hp-gear-img'));
			b.appendChild(el('span', null, x.name));
			b.appendChild(el('em', null, x.pct + '%'));
			build.appendChild(b);
		});
		if (build.childNodes.length) { var bh = el('h5', 'e7rta-hd-h5', T('hp.build')); f4.appendChild(bh); f4.appendChild(build); }

		d.appendChild(grid);
		return d;
	}

	/* ---------- matches tab ---------- */
	var MATCH_PAGE = 60;

	/* The game's own formation, read off the draft rows: position 1 sits nearest the enemy, 4 at the
	   back, with 3 above and 2 below in the middle column. The right-hand team is the mirror of that,
	   so 1 lands leftmost and 4 rightmost. */
	function posColumn(pos, mirror) {
		var col = pos === 4 ? 1 : pos === 1 ? 3 : 2;
		return mirror ? 4 - col : col;
	}
	function posRow(pos) { return pos === 3 ? '1' : pos === 2 ? '2' : '1 / span 2'; }
	function fmtClock(sec) {
		var s = Math.round(Number(sec) || 0);
		return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
	}

	/* Match history: a filter bar (result, pick order, hero) with a live record for the filtered set,
	   then the matches grouped by day — each day headed by its record and net points. */
	function matchesTab(host) {
		var all = state.view.series;
		if (!all.length) { host.appendChild(el('p', 'e7rta-sub', T('match.none'))); return; }
		var run = [], k = 0;   // the win streak each match extends (oldest -> newest)
		all.forEach(function (r) { k = r.win ? k + 1 : 0; run.push(k); });
		var f = state.matchFilter || (state.matchFilter = { res: 'all', pick: 'all', hero: '' });

		var bar = el('div', 'e7rta-mfilter');
		var seg = function (key, opts) {
			var g = el('div', 'e7rta-seg e7rta-seg--sm');
			opts.forEach(function (o) {
				var b = el('button', null, o[1]); b.type = 'button';
				b.setAttribute('aria-pressed', String(f[key] === o[0]));
				b.addEventListener('click', function () { f[key] = o[0]; state.matchShown = MATCH_PAGE; renderTab(); });
				g.appendChild(b);
			});
			return g;
		};
		bar.appendChild(seg('res', [['all', T('mf.all')], ['win', T('match.win')], ['loss', T('match.loss')]]));
		bar.appendChild(seg('pick', [['all', T('mf.anyPick')], ['me', T('match.firstPick')], ['opp', T('match.secondPick')]]));
		var sel = el('select', 'e7rta-mselect');
		var o0 = el('option', null, T('mf.anyHero')); o0.value = ''; sel.appendChild(o0);
		state.view.heroes.filter(function (h) { return h.games > 0; }).forEach(function (h) {
			var o = el('option', null, h.name + ' · ' + h.games); o.value = h.code; if (f.hero === h.code) o.selected = true; sel.appendChild(o);
		});
		sel.addEventListener('change', function () { f.hero = sel.value; state.matchShown = MATCH_PAGE; renderTab(); });
		bar.appendChild(sel);

		var list = [];
		all.forEach(function (r, i) {
			if (f.res === 'win' && !r.win) return;
			if (f.res === 'loss' && r.win) return;
			if (f.pick !== 'all' && r.fp !== f.pick) return;
			if (f.hero && (r.playedCodes || []).indexOf(f.hero) < 0) return;
			list.push({ r: r, streak: run[i] });
		});
		list.reverse();
		var w = list.filter(function (x) { return x.r.win; }).length;
		var sum = el('span', 'e7rta-mfilter-sum');
		sum.appendChild(el('b', null, w + '–' + (list.length - w)));
		sum.appendChild(document.createTextNode(' ' + T('mf.summary', { n: list.length, pct: list.length ? Math.round((100 * w) / list.length) : 0 })));
		bar.appendChild(sum);
		host.appendChild(bar);
		if (!list.length) { host.appendChild(el('p', 'e7rta-sub e7rta-mempty', T('mf.none'))); return; }

		var byDay = {};
		list.forEach(function (x) { var d = new Date(x.r.t).toDateString(); (byDay[d] || (byDay[d] = [])).push(x); });
		var wrap = el('div', 'e7rta-matches'), shown = list.slice(0, state.matchShown), day = null;
		shown.forEach(function (x) {
			var d = new Date(x.r.t).toDateString();
			if (d !== day) {
				day = d;
				var items = byDay[d], dw = items.filter(function (y) { return y.r.win; }).length;
				var net = items.reduce(function (s, y) { return s + y.r.delta; }, 0);
				var head = el('div', 'e7rta-mday');
				head.appendChild(el('span', 'e7rta-mday-date', new Date(x.r.t).toLocaleDateString(localeOf(), { weekday: 'short', month: 'short', day: 'numeric' })));
				head.appendChild(el('span', 'e7rta-mday-line'));
				head.appendChild(el('span', 'e7rta-mday-rec', dw + '–' + (items.length - dw)));
				head.appendChild(el('span', 'e7rta-mday-net ' + (net >= 0 ? 'e7rta-pos' : 'e7rta-neg'), signed(net)));
				wrap.appendChild(head);
			}
			wrap.appendChild(matchRow(x.r, x.streak));
		});
		host.appendChild(wrap);
		var left = list.length - shown.length;
		if (left > 0) {
			var more = el('button', 'e7rta-more', T('match.more') + ' (' + left + ')');
			more.type = 'button';
			more.addEventListener('click', function () { state.matchShown += MATCH_PAGE; renderTab(); });
			host.appendChild(more);
		}
	}

	function agoOf(t) {
		var mins = Math.round((Date.now() - new Date(t).getTime()) / 60000);
		if (mins < 1) return T('ago.now');
		if (mins < 60) return T('ago.min', { n: mins });
		var hrs = Math.round(mins / 60);
		if (hrs < 24) return T('ago.hour', { n: hrs });
		return T('ago.day', { n: Math.round(hrs / 24) });
	}

	function heroTip(r) {
		return function () {
			if (r.banned) return '<b>' + r.name + '</b><br>' + T('match.banned');
			return '<b>' + r.name + '</b><br>' +
				T('match.score') + ': ' + fmtInt(r.mvpPoint) + '<br>' +
				T('match.dealt') + ': ' + fmtInt(r.damage) + '<br>' +
				T('match.suffered') + ': ' + fmtInt(r.taken) + '<br>' +
				T('match.recovered') + ': ' + fmtInt(r.recovery) + '<br>' +
				T('match.revived') + ': ' + r.respawn + '<br>' +
				T('d.kills') + ': ' + r.kills;
		};
	}
	function gearIcon(src, label) {
		var im = icon(src, label, 'e7rta-hstat-ico');
		bindTip(im, function () { return '<b>' + label + '</b>'; });
		return im;
	}
	/** One hero's line in the expanded match: who, gear, then dealt / taken / healed as bars scaled to
	    the largest value across BOTH teams in this match, so the cards compare at a glance. */
	function heroStatCard(row, mx) {
		var c = el('div', 'e7rta-hstat' + (row.mvp ? ' e7rta-hstat--mvp' : ''));
		var top = el('div', 'e7rta-hstat-top');
		top.appendChild(icon(row.portrait, row.name, 'e7rta-hstat-img'));
		var who = el('div', 'e7rta-hstat-who');
		var nm = el('span', 'e7rta-hstat-name', row.name);
		if (row.mvp) nm.appendChild(el('em', 'e7rta-hstat-mvp', 'MVP'));
		who.appendChild(nm);
		var tags = [];
		if (row.position >= 1 && row.position <= 4) tags.push(T('match.slotN', { n: slotName(row.position) }));
		if (row.kills) tags.push(T('d.kills') + ' ' + row.kills);
		if (row.respawn) tags.push(T('d.respawns') + ' ' + row.respawn);
		who.appendChild(el('span', 'e7rta-hstat-tags', tags.join(' · ')));
		top.appendChild(who);
		var gear = el('span', 'e7rta-hstat-gear');
		(row.setIcons || []).forEach(function (s) { gear.appendChild(gearIcon(s.icon, s.name)); });
		if (row.artifactIco) gear.appendChild(gearIcon(row.artifactIco, row.artifactName || row.artifact));
		top.appendChild(gear);
		c.appendChild(top);
		var bars = el('div', 'e7rta-hbars');
		[['dmg', T('d.dmg'), row.damage, mx.dmg], ['taken', T('d.taken'), row.taken, mx.taken], ['heal', T('d.heal'), row.recovery, mx.heal]].forEach(function (b) {
			var line = el('div', 'e7rta-hbar e7rta-hbar--' + b[0]);
			line.appendChild(el('span', 'e7rta-hbar-k', b[1]));
			var tr = el('span', 'e7rta-hbar-track'), fi = el('i');
			fi.style.width = (b[3] ? Math.max(b[2] ? 2 : 0, Math.round((100 * b[2]) / b[3])) : 0) + '%';
			tr.appendChild(fi); line.appendChild(tr);
			line.appendChild(el('span', 'e7rta-hbar-v', fmtInt(b[2])));
			bars.appendChild(line);
		});
		c.appendChild(bars);
		bindTip(c, heroTip(row));
		return c;
	}
	/** A side's heroes as a stack of performance cards. */
	function cardColumn(rows, label, mx) {
		var box = el('div', 'e7rta-mcol');
		box.appendChild(el('h6', 'e7rta-team-title', label));
		var cards = el('div', 'e7rta-mcards');
		// a banned hero never took a turn, so it gets no performance card
		rows.filter(function (row) { return !row.banned; }).forEach(function (row) { cards.appendChild(heroStatCard(row, mx)); });
		box.appendChild(cards);
		return box;
	}

	/** One side of the formation. Bans are rendered in a sibling row, not here, so this box is exactly
	    the formation's height and the VS beside it centres on the formation rather than on the bans. */
	function formationHalf(rows, mirror) {
		var box = el('div', 'e7rta-mhalf' + (mirror ? ' e7rta-mhalf--foe' : ''));
		var grid = el('div', 'e7rta-form');
		var placed = rows.filter(function (x) { return x.position >= 1 && x.position <= 4; });
		[1, 2, 3, 4].forEach(function (p) {
			var row = null;
			for (var i = 0; i < placed.length; i++) if (placed[i].position === p) { row = placed[i]; break; }
			if (!row) return;
			var cell = unitCell(row);
			cell.style.gridColumn = String(posColumn(p, mirror));
			cell.style.gridRow = posRow(p);
			grid.appendChild(cell);
		});
		box.appendChild(grid);
		return box;
	}

	/** Anything without a formation slot: the ban, or an opponent payload we could not parse. */
	function sideBans(rows) { return rows.filter(function (x) { return !(x.position >= 1 && x.position <= 4); }); }
	function banChips(rows, mirror) {
		var wrap = el('div', 'e7rta-team-bans' + (mirror ? ' e7rta-team-bans--foe' : ''));
		rows.forEach(function (row) {
			var im = icon(row.portrait, row.name, 'e7rta-mstrip-img e7rta-mstrip-img--ban');
			bindTip(im, heroTip(row));
			wrap.appendChild(im);
		});
		return wrap;
	}

	/** Middle column: the draft as it happened, the formation, the tale of the tape and the gauge. */
	function midColumn(r) {
		var box = el('div', 'e7rta-mmid');
		box.appendChild(draftTimeline(r));
		var form = el('div', 'e7rta-mform');
		form.appendChild(formationHalf(r.myRows, false));
		form.appendChild(el('span', 'e7rta-mform-vs', T('match.vs')));
		form.appendChild(formationHalf(r.foeRows, true));
		box.appendChild(form);
		box.appendChild(taleOfTape(r));
		var gauge = energyGauge(r);
		if (gauge) box.appendChild(gauge);
		return box;
	}

	/* The draft in order. RTA picks go 1-2-2-2-2-1: the first-pick side takes overall picks 1,4,5,8,9
	   and the other side 2,3,6,7,10. Each side's own pick_order maps onto that sequence. Pre-bans lead,
	   the protected (3rd) pick wears a lock, and the post-banned hero is struck out. */
	var FP_SEQ = { 1: 1, 2: 4, 3: 5, 4: 8, 5: 9 }, SP_SEQ = { 1: 2, 2: 3, 3: 6, 4: 7, 5: 10 };
	function draftTimeline(r) {
		var box = el('div', 'e7rta-draft');
		box.appendChild(el('h6', 'e7rta-team-title', T('md.draft')));
		var meFirst = r.fp === 'me', picks = [];
		r.myRows.forEach(function (x) { if (x.slot >= 1 && x.slot <= 5) picks.push({ row: x, mine: true, at: (meFirst ? FP_SEQ : SP_SEQ)[x.slot] }); });
		r.foeRows.forEach(function (x) { if (x.slot >= 1 && x.slot <= 5) picks.push({ row: x, mine: false, at: (meFirst ? SP_SEQ : FP_SEQ)[x.slot] }); });
		picks.sort(function (a, b) { return a.at - b.at; });
		var line = el('div', 'e7rta-draft-line');
		var pre = (r.prebanRows || []).map(function (p) { return { p: p, mine: true }; }).concat((r.foePrebanRows || []).map(function (p) { return { p: p, mine: false }; }));
		if (pre.length) {
			var pb = el('div', 'e7rta-draft-pre');
			pre.forEach(function (x) {
				var c = el('span', 'e7rta-dpick e7rta-dpick--pre' + (x.mine ? ' e7rta-dpick--me' : ' e7rta-dpick--foe'));
				c.appendChild(icon(x.p.portrait, x.p.name, 'e7rta-dpick-img'));
				bindTip(c, function () { return '<b>' + x.p.name + '</b><br>' + T('match.prebans') + ' · ' + (x.mine ? T('match.you') : T('match.opponent')); });
				pb.appendChild(c);
			});
			line.appendChild(pb);
			line.appendChild(el('span', 'e7rta-draft-sep'));
		}
		picks.forEach(function (x) {
			var c = el('span', 'e7rta-dpick' + (x.mine ? ' e7rta-dpick--me' : ' e7rta-dpick--foe') + (x.row.banned ? ' e7rta-dpick--ban' : '') + (x.row.slot === 3 ? ' e7rta-dpick--lock' : ''));
			c.appendChild(icon(x.row.portrait, x.row.name, 'e7rta-dpick-img'));
			c.appendChild(el('i', 'e7rta-dpick-n', String(x.at)));
			bindTip(c, function () {
				return '<b>' + x.at + '. ' + x.row.name + '</b><br>' + (x.mine ? T('match.you') : T('match.opponent')) +
					(x.row.slot === 3 ? ' · ' + T('md.protected') : '') + (x.row.banned ? ' · ' + T('match.banned') : '');
			});
			line.appendChild(c);
		});
		box.appendChild(line);
		return box;
	}

	/* Team totals, mirrored: your bar grows left, theirs right, both against the larger of the two. */
	function taleOfTape(r) {
		var box = el('div', 'e7rta-tape');
		box.appendChild(el('h6', 'e7rta-team-title', T('md.tape')));
		var tot = function (rows, k) { return rows.filter(function (x) { return !x.banned; }).reduce(function (s, x) { return s + (x[k] || 0); }, 0); };
		[['d.dmg', 'damage'], ['d.taken', 'taken'], ['d.heal', 'recovery'], ['d.kills', 'kills']].forEach(function (m) {
			var a = tot(r.myRows, m[1]), b = tot(r.foeRows, m[1]), mx = Math.max(a, b) || 1;
			var row = el('div', 'e7rta-tape-row');
			row.appendChild(el('span', 'e7rta-tape-v' + (a >= b && a ? ' e7rta-tape-v--lead' : ''), fmtInt(a)));
			var l = el('span', 'e7rta-tape-bar e7rta-tape-bar--me'), li = el('i'); li.style.width = Math.round((100 * a) / mx) + '%'; l.appendChild(li); row.appendChild(l);
			row.appendChild(el('span', 'e7rta-tape-k', T(m[0])));
			var rr = el('span', 'e7rta-tape-bar e7rta-tape-bar--foe'), ri = el('i'); ri.style.width = Math.round((100 * b) / mx) + '%'; rr.appendChild(ri); row.appendChild(rr);
			row.appendChild(el('span', 'e7rta-tape-v' + (b > a ? ' e7rta-tape-v--lead' : ''), fmtInt(b)));
			box.appendChild(row);
		});
		return box;
	}

	/** Opening combat readiness on a single straight line. The axis spans the observed range — the
	    leftmost hero is the lowest energy and the rightmost the highest — so the spread is readable
	    even though opening energies cluster tightly. Overlapping portraits are intentional. */
	function energyGauge(r) {
		var list = (r.readiness || []).slice();
		if (!list.length) return null;
		var box = el('div', 'e7rta-gauge');
		box.appendChild(el('h6', 'e7rta-team-title', T('match.readiness')));

		list.sort(function (a, b) { return a.energy - b.energy; });
		var minE = list[0].energy, maxE = list[list.length - 1].energy;
		var span = maxE - minE;

		var track = el('div', 'e7rta-gauge-track');
		list.forEach(function (h) {
			var pos = span ? (100 * (h.energy - minE)) / span : 50;
			var im = icon(h.portrait, h.name, 'e7rta-gauge-img' + (h.mine ? '' : ' e7rta-gauge-img--foe'));
			im.style.left = pos + '%';
			bindTip(im, function () { return '<b>' + h.name + '</b><br>' + h.energy + '%'; });
			track.appendChild(im);
		});
		box.appendChild(track);

		var axis = el('div', 'e7rta-gauge-axis');
		axis.appendChild(el('span', null, minE + '%'));
		axis.appendChild(el('span', null, maxE + '%'));
		box.appendChild(axis);
		return box;
	}
	function prebanStrip(r) {
		var rows = (r.prebanRows || []).concat(r.foePrebanRows || []);
		if (!rows.length) return null;
		var box = el('div', 'e7rta-mpre');
		box.appendChild(el('span', 'e7rta-mpre-label', T('match.prebans')));
		rows.forEach(function (p) {
			var im = icon(p.portrait, p.name, 'e7rta-mpre-img');
			bindTip(im, function () { return '<b>' + p.name + '</b>'; });
			box.appendChild(im);
		});
		return box;
	}
	function sideStrip(rows) {
		var box = el('div', 'e7rta-mstrip-side');
		rows.forEach(function (row) {
			var cls = 'e7rta-mstrip-img' + (row.banned ? ' e7rta-mstrip-img--ban' : '') + (row.mvp ? ' e7rta-mstrip-img--mvp' : '');
			var im = icon(row.portrait, row.name, cls);
			bindTip(im, heroTip(row));
			box.appendChild(im);
		});
		return box;
	}

	function matchRow(r, streak) {
		var open = state.matchOpen === r.seq;
		var hot = streak >= 3;
		var card = el('div', 'e7rta-match ' + (r.win ? 'e7rta-match--win' : 'e7rta-match--loss') + (hot ? ' e7rta-match--hot' : '') + (open ? ' e7rta-match--open' : ''));
		var head = el('button', 'e7rta-match-head');
		head.type = 'button';
		head.setAttribute('aria-expanded', String(open));
		head.setAttribute('aria-label', T('match.openMatch'));

		var badge = el('div', 'e7rta-match-badge');
		badge.appendChild(el('span', 'e7rta-match-res', r.win ? T('match.win') : T('match.loss')));
		badge.appendChild(el('span', 'e7rta-match-delta', signed(r.delta)));
		if (hot) badge.appendChild(el('span', 'e7rta-match-streak', T('match.streak', { n: streak })));
		head.appendChild(badge);

		var strip = el('div', 'e7rta-mstrip');
		strip.appendChild(sideStrip(r.myRows));
		strip.appendChild(el('span', 'e7rta-mstrip-vs', T('match.vs')));
		strip.appendChild(sideStrip(r.foeRows));
		head.appendChild(strip);

		var meta = el('div', 'e7rta-match-meta');
		meta.appendChild(el('span', 'e7rta-match-when', agoOf(r.t) + ' · ' + fmtDateTime(r.t)));
		var facts = [];
		if (r.turns != null) facts.push(T('match.turnsN', { n: r.turns }));
		if (r.seconds != null) facts.push(T('match.timeN', { t: fmtClock(r.seconds) }));
		facts.push(T('match.scoreLine', { from: r.before, to: r.score }));
		meta.appendChild(el('span', 'e7rta-match-facts', facts.join(' · ')));

		// meta + chevron share the right column so the team-vs-team strip can sit dead centre
		var tail = el('div', 'e7rta-match-tail');
		tail.appendChild(meta);
		tail.appendChild(el('span', 'e7rta-match-chev', open ? '▴' : '▾'));
		head.appendChild(tail);
		head.addEventListener('click', function () { state.matchOpen = open ? null : r.seq; renderTab(); });
		card.appendChild(head);
		if (open) card.appendChild(matchDetail(r));
		return card;
	}

	function unitCell(row) {
		var cell = el('div', 'e7rta-unit' + (row.banned ? ' e7rta-unit--ban' : '') + (row.mvp ? ' e7rta-unit--mvp' : ''));
		cell.appendChild(icon(row.portrait, row.name, 'e7rta-unit-img'));
		cell.appendChild(el('span', 'e7rta-unit-name', row.name));
		bindTip(cell, heroTip(row));
		return cell;
	}

	function matchDetail(r) {
		var d = el('div', 'e7rta-mdetail');
		/* header band: the result, the points, where it left you, and the facts */
		var hdr = el('div', 'e7rta-mhdr');
		var res = el('div', 'e7rta-mhdr-res');
		res.appendChild(el('span', 'e7rta-mhdr-word', r.win ? T('match.win') : T('match.loss')));
		res.appendChild(el('span', 'e7rta-mhdr-delta', signed(r.delta)));
		hdr.appendChild(res);
		var mid = el('div', 'e7rta-mhdr-mid');
		mid.appendChild(el('span', 'e7rta-mhdr-score', r.before + ' → ' + r.score + (r.rank ? ' · ' + cap(r.rank) : '')));
		var chips = el('div', 'e7rta-mmeta-chips');
		if (r.turns != null) chips.appendChild(el('span', 'e7rta-mmeta-chip', T('match.turnsN', { n: r.turns })));
		if (r.seconds != null) chips.appendChild(el('span', 'e7rta-mmeta-chip', T('match.timeN', { t: fmtClock(r.seconds) })));
		chips.appendChild(el('span', 'e7rta-mmeta-chip e7rta-mmeta-chip--ours', r.fp === 'me' ? T('match.firstPick') : T('match.secondPick')));
		if (r.openingRule) chips.appendChild(el('span', 'e7rta-mmeta-chip', T('rule.' + r.openingRule)));
		mid.appendChild(chips);
		hdr.appendChild(mid);
		hdr.appendChild(el('span', 'e7rta-mhdr-when', fmtDateTime(r.t) + (r.foeNick ? ' · ' + T('banner.player', { n: r.foeNick }) : '') + (r.foeWorld ? ' · ' + String(r.foeWorld).replace(/^world_/, '') : '')));
		d.appendChild(hdr);

		var live = r.myRows.concat(r.foeRows).filter(function (x) { return !x.banned; });
		var mx = { dmg: 0, taken: 0, heal: 0 };
		live.forEach(function (x) { mx.dmg = Math.max(mx.dmg, x.damage || 0); mx.taken = Math.max(mx.taken, x.taken || 0); mx.heal = Math.max(mx.heal, x.recovery || 0); });
		var body = el('div', 'e7rta-mbody');
		body.appendChild(cardColumn(r.myRows, T('match.myTeam'), mx));
		body.appendChild(midColumn(r));
		body.appendChild(cardColumn(r.foeRows, T('match.foeTeam'), mx));
		d.appendChild(body);
		return d;
	}

	function heroesTab(host) {
		var v = state.view;
		var heroes = v.heroes.filter(function (h) { return h.games > 0; });

		// row 1 — the podium: your three most-played heroes (3+ games), the trophy shelf of the tab
		var tableHost = el('div');
		tableHost.id = 'e7rta-hero-table';
		var sig = heroes.filter(function (h) { return h.games >= 3; }).slice().sort(function (a, b) { return (b.games - a.games) || (b.winRate - a.winRate); }).slice(0, 3);
		if (sig.length) {
			var s1 = el('div', 'e7rta-hsection');
			var h4 = el('h4', 'e7rta-h4 e7rta-h4--split');
			h4.appendChild(el('span', null, T('hero.signature')));
			h4.appendChild(el('em', null, T('hero.signatureNote')));
			s1.appendChild(h4);
			var pod = el('div', 'e7rta-podium');
			sig.forEach(function (h, i) { pod.appendChild(signatureCard(h, i, function () { openHero(h.code, tableHost, heroes); })); });
			s1.appendChild(pod);
			host.appendChild(s1);
		}

		// row 2 — ledger table with an expanding per-hero panel
		var s3 = el('div', 'e7rta-hsection');
		s3.appendChild(el('h4', 'e7rta-h4', T('hero.ledger')));
		s3.appendChild(tableHost);
		host.appendChild(s3);
		buildHeroTable(tableHost, heroes);
		countUp(host);
	}

	function openHero(code, tableHost, heroes) {
		state.heroOpen = code;
		buildHeroTable(tableHost, heroes);
		var row = tableHost.querySelector('.e7rta-hrow[aria-expanded="true"]');
		if (row && row.scrollIntoView) row.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
	}

	/** One podium card: portrait, the win rate as the card's hero figure, the record as a thin bar. */
	function signatureCard(h, i, onOpen) {
		var c = el('button', 'e7rta-sig' + (i === 0 ? ' e7rta-sig--top' : ''));
		c.type = 'button';
		c.appendChild(el('span', 'e7rta-sig-rank', '#' + (i + 1)));
		var face = el('div', 'e7rta-sig-face');
		face.appendChild(icon(h.portrait, h.name, 'e7rta-sig-img'));
		c.appendChild(face);
		var body = el('div', 'e7rta-sig-body');
		body.appendChild(el('strong', 'e7rta-sig-name', h.name));
		var fig = el('span', 'e7rta-sig-v', h.winRate + '%');
		fig.setAttribute('data-count', String(h.winRate)); fig.setAttribute('data-suf', '%');
		body.appendChild(fig);
		body.appendChild(el('span', 'e7rta-sig-k', T('d.winShort')));
		body.appendChild(wlBar(h.wins, h.games - h.wins, 1));
		var facts = el('div', 'e7rta-sig-facts');
		[[T('hero.split', { w: h.wins, l: h.games - h.wins })], ['MVP ' + h.mvpRate + '%'], [signed(h.avgDelta) + ' ' + T('unit.pts')]].forEach(function (f) { facts.appendChild(el('span', null, f[0])); });
		body.appendChild(facts);
		c.appendChild(body);
		c.addEventListener('click', onOpen);
		return c;
	}

	/** Thin segmented win/loss bar, no text: the figures beside it carry the numbers. `scale` is the
	    bar's share of its track (games / most games in the table), so rows compare by length. */
	function wlBar(w, l, scale) {
		var bar = el('span', 'e7rta-wl');
		var inner = el('span', 'e7rta-wl-in');
		inner.style.width = Math.max(4, Math.round(100 * scale)) + '%';
		var n = w + l;
		if (w) { var a = el('i', 'e7rta-wl-w'); a.style.flexGrow = String(w); inner.appendChild(a); }
		if (l) { var b = el('i', 'e7rta-wl-l'); b.style.flexGrow = String(l); inner.appendChild(b); }
		bar.appendChild(inner);
		bar.setAttribute('aria-label', w + '–' + l);
		bar.title = n ? (w + '–' + l) : '';
		return bar;
	}

	function buildHeroTable(host, heroes) {
		clear(host);
		var wrap = el('div', 'e7rta-tablewrap');
		var tbl = el('table', 'e7rta-ledger');
		var thead = el('thead'); var tr = el('tr');
		/* sortable: click a numeric header to sort by it, click again to flip; the active one shows ▾/▴ */
		var hs = state.heroSort;
		[[T('t.hero')], [T('t.games'), 'games'], [T('t.winPct'), 'winRate'], [T('t.mvpPct'), 'mvpRate'], [T('t.avgDmg'), 'avgDamage'], [T('t.avgTaken'), 'avgDamageTaken'], [T('t.avgHeal'), 'avgRecovery'], [T('t.kills'), 'avgKills'], [T('t.slot')], [T('t.cr'), 'avgCR'], [T('t.sets')], [T('t.artifact')]].forEach(function (c) {
			var th = el('th', c[1] ? 'e7rta-sortable' : null, c[0]);
			if (c[1]) {
				var on = hs && hs.key === c[1];
				if (on) { th.classList.add('e7rta-sorted'); th.appendChild(el('i', null, hs.dir < 0 ? ' ▾' : ' ▴')); }
				th.setAttribute('aria-sort', on ? (hs.dir < 0 ? 'descending' : 'ascending') : 'none');
				th.tabIndex = 0;
				var go = function () { state.heroSort = { key: c[1], dir: on ? -hs.dir : -1 }; buildHeroTable(host, heroes); };
				th.addEventListener('click', go);
				th.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
			}
			tr.appendChild(th);
		});
		thead.appendChild(tr); tbl.appendChild(thead);
		var tb = el('tbody');
		var maxGames = heroes.reduce(function (m, h) { return Math.max(m, h.games); }, 1);
		var rows = heroes.slice();
		if (hs) rows.sort(function (a, b) { return hs.dir * (((a[hs.key] == null) ? -1 : a[hs.key]) - ((b[hs.key] == null) ? -1 : b[hs.key])); });
		rows.forEach(function (h) {
			var row = el('tr', 'e7rta-hrow');
			row.tabIndex = 0;
			row.setAttribute('role', 'button');
			row.setAttribute('aria-expanded', String(state.heroOpen === h.code));
			// the cell stays a real table cell (a flex <td> stops the column sizing to its content and lets
			// the name spill into the next column); the flex layout lives on a wrapper inside it
			var td0 = el('td', 'e7rta-hero-td');
			var hc = el('div', 'e7rta-hero-cell');
			hc.appendChild(icon(h.portrait, h.name, 'e7rta-portrait'));
			var hn = el('span', 'e7rta-hero-name', h.name);
			hn.title = h.name;
			hc.appendChild(hn);
			td0.appendChild(hc);
			row.appendChild(td0);
			var best = h.slots.slice().sort(function (a, b) { return b.games - a.games; })[0];
			var gcell = el('td');
			var gin = el('div', 'e7rta-gcell');
			gin.appendChild(wlBar(h.wins, h.games - h.wins, h.games / maxGames));
			gin.appendChild(el('b', null, String(h.games)));
			gcell.appendChild(gin);
			row.appendChild(gcell);
			[h.winRate + '%', h.mvpRate + '%', fmtInt(h.avgDamage), fmtInt(h.avgDamageTaken), fmtInt(h.avgRecovery), h.avgKills, best && best.games ? slotName(best.slot) + ' · ' + pctOf(best.games, h.games) + '%' : '—', h.avgCR == null ? '—' : String(h.avgCR)].forEach(function (t) { row.appendChild(el('td', null, String(t))); });
			var setCell = el('td', 'e7rta-iconcell');
			setCell.appendChild(iconStrip(h.setsList, 3));
			row.appendChild(setCell);
			var artCell = el('td', 'e7rta-iconcell');
			artCell.appendChild(iconStrip(h.artifactsList, 2));
			row.appendChild(artCell);
			var toggle = (function (code) { return function () { state.heroOpen = state.heroOpen === code ? null : code; buildHeroTable(host, heroes); }; })(h.code);
			row.addEventListener('click', toggle);
			row.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
			tb.appendChild(row);
			if (state.heroOpen === h.code) {
				var dr = el('tr', 'e7rta-hdetailrow');
				var dc = el('td'); dc.colSpan = 12;
				dc.appendChild(heroDetail(h));
				dr.appendChild(dc); tb.appendChild(dr);
			}
		});
		tbl.appendChild(tb); wrap.appendChild(tbl); host.appendChild(wrap);
		if (state.heroOpen) countUp(host);
	}
	function pctOf(w, n) { return n ? Math.round((100 * w) / n) : 0; }


	/** Rolling win-rate series aligned to the match index (leading nulls while the window fills). */
	function rollingAligned(records, win) {
		var out = [], count = 0;
		for (var i = 0; i < records.length; i++) {
			if (records[i].win) count++;
			if (i >= win && records[i - win].win) count--;
			out.push(i >= win - 1 ? Math.round((1000 * count) / win) / 10 : null);
		}
		return out;
	}

	/* Sessions: a compact picker (net points per session, click to choose), then the chosen session told
	   as a story — a summary panel beside a straight-line score track, and one card per game (result,
	   points, your heroes with the MVP marked, turns and time; click a card to open that match) — and
	   finally the warm-up curve across every session. */
	function sessionsTab(host) {
		var v = state.view, S = v.sessions, sel = S[state.session];
		if (!sel) { host.appendChild(el('p', 'e7rta-sub', T('sess.none'))); return; }

		var s0 = el('div', 'e7rta-hsection');
		s0.innerHTML = '<h4 class="e7rta-h4 e7rta-h4--split"><span>' + T('card.sessions') + '</span><em>' + T('sub.sessionsHint') + '</em></h4>' +
			'<div class="e7rta-chips" id="e7rta-session-stats"></div><div class="e7rta-canvaswrap e7rta-canvaswrap--sessions"><canvas id="e7rta-c-sessions"></canvas></div><div class="e7rta-chips" id="e7rta-session-nav" hidden></div>';
		host.appendChild(s0);
		renderSessions();

		var story = el('div', 'e7rta-story');
		/* summary panel */
		var sum = el('div', 'e7rta-story-sum');
		sum.appendChild(el('span', 'e7rta-story-k', T('sess.header', { i: sel.i, n: S.length, date: fmtDate(sel.start), from: fmtTime(sel.start), to: fmtTime(sel.end) })));
		var big = el('div', 'e7rta-story-big');
		big.appendChild(el('b', sel.netDelta >= 0 ? 'e7rta-pos' : 'e7rta-neg', signed(sel.netDelta)));
		big.appendChild(el('span', null, T('sess.net')));
		sum.appendChild(big);
		var facts = el('div', 'e7rta-story-facts');
		[[T('sess.record'), sel.wins + '–' + sel.losses], [T('sess.winRate'), sel.winRate + '%'], [T('sess.length'), T('sess.minutes', { n: sel.durationMin })], [T('sess.score'), sel.startScore + ' → ' + sel.endScore]].forEach(function (f) {
			var c = el('div'); c.appendChild(el('span', null, f[0])); c.appendChild(el('b', null, f[1])); facts.appendChild(c);
		});
		sum.appendChild(facts);
		sum.appendChild(el('h5', 'e7rta-hd-h5', T('hero.usedThisSession')));
		var hl = el('div', 'e7rta-story-heroes');
		sel.heroes.slice().sort(function (a, b) { return (b.games - a.games) || (b.wins - a.wins); }).slice(0, 8).forEach(function (h) {
			var c = el('div', 'e7rta-story-hero');
			c.appendChild(icon(h.portrait, h.name, 'e7rta-story-hero-img'));
			c.appendChild(el('span', 'e7rta-story-hero-name', h.name));
			c.appendChild(el('b', null, h.wins + '–' + (h.games - h.wins)));
			hl.appendChild(c);
		});
		sum.appendChild(hl);
		story.appendChild(sum);

		/* the track + the game cards */
		var main = el('div', 'e7rta-story-main');
		var cw = el('div', 'e7rta-canvaswrap e7rta-canvaswrap--sess');
		var cv = el('canvas'); cv.id = 'e7rta-c-sess-journey'; cw.appendChild(cv); main.appendChild(cw);
		var bySeq = {};
		v.series.forEach(function (r) { bySeq[r.seq] = r; });
		var cards = el('div', 'e7rta-gcards');
		sel.games.forEach(function (g, i) {
			var r = bySeq[g.seq];
			var c = el('button', 'e7rta-gcard ' + (g.win ? 'e7rta-gcard--win' : 'e7rta-gcard--loss'));
			c.type = 'button';
			var top = el('div', 'e7rta-gcard-top');
			top.appendChild(el('span', 'e7rta-gcard-n', T('sess.gameN', { n: i + 1 })));
			top.appendChild(el('b', 'e7rta-gcard-d', signed(g.delta)));
			c.appendChild(top);
			var team = el('div', 'e7rta-gcard-team');
			(r ? r.myRows.filter(function (x) { return !x.banned; }) : []).forEach(function (x) {
				var im = icon(x.portrait, x.name, 'e7rta-gcard-img' + (x.mvp ? ' e7rta-gcard-img--mvp' : ''));
				team.appendChild(im);
			});
			c.appendChild(team);
			c.appendChild(el('span', 'e7rta-gcard-meta', fmtTime(g.t) + (g.turns != null ? ' · ' + T('match.turnsN', { n: g.turns }) : '')));
			c.addEventListener('click', function () {
				state.tab = 'matches'; state.matchOpen = g.seq; state.matchFilter = null; state.matchShown = Math.max(state.matchShown, MATCH_PAGE);
				buildTablist(); renderTab(); scheduleFlush();
				var open = ROOT.querySelector('.e7rta-match--open');
				if (open && open.scrollIntoView) open.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
			});
			cards.appendChild(c);
		});
		main.appendChild(cards);
		story.appendChild(main);
		host.appendChild(story);

		var s4 = el('div', 'e7rta-hsection');
		var wh = el('h4', 'e7rta-h4 e7rta-h4--split');
		wh.appendChild(el('span', null, T('hero.warmup')));
		wh.appendChild(el('em', null, T('hero.warmupNote')));
		s4.appendChild(wh);
		var ww = el('div', 'e7rta-canvaswrap e7rta-canvaswrap--warmup');
		var wc = el('canvas'); wc.id = 'e7rta-c-warmup';
		ww.appendChild(wc); s4.appendChild(ww);
		host.appendChild(s4);

		make('e7rta-c-sess-journey', sessJourneyCfg(sel));
		make('e7rta-c-warmup', warmupChartCfg(v.byBucket));
	}

	function sessJourneyCfg(s) {
		return {
			type: 'line',
			data: {
				labels: s.games.map(function (_, i) { return i + 1; }),
				datasets: [{
					data: s.games.map(function (g) { return g.score; }),
					borderColor: COL.accent, borderWidth: 2, pointRadius: 4.5, pointHoverRadius: 6, tension: 0, fill: false,
					pointBackgroundColor: s.games.map(function (g) { return g.win ? COL.win : COL.loss; }),
					pointBorderColor: s.games.map(function (g) { return g.win ? COL.win : COL.loss; })
				}]
			},
			options: {
				plugins: {
					tooltip: {
						callbacks: {
							title: function (c) {
								var g = at(s.games, c[0] && c[0].dataIndex);
								return T('sess.gameN', { n: c[0] && c[0].label }) + (g ? ' · ' + fmtTime(g.t) : '');
							},
							label: function (c) {
								var g = at(s.games, c.dataIndex);
								if (!g) return '';
								return [(g.win ? T('sess.playedWin') : T('sess.playedLoss')) + ' ' + signed(g.delta), T('sess.score') + ' ' + g.score, (g.turns == null ? '—' : g.turns) + ' ' + T('unit.turns')];
							}
						}
					}
				},
				scales: {
					x: axis({ grid: { display: false }, title: { display: true, text: T('sess.axis'), color: COL.faint, font: { size: 10 } } }),
					y: axis({ ticks: { color: COL.faint, font: { size: 10 } } })
				}
			}
		};
	}
	function warmupChartCfg(byBucket) {
		return {
			type: 'bar',
			data: {
				labels: byBucket.map(function (b) { return b.label; }),
				datasets: [{ data: byBucket.map(function (b) { return b.winRate; }), backgroundColor: byBucket.map(function (b) { return b.winRate >= 50 ? COL.win : COL.loss; }), borderRadius: 4, barPercentage: 0.7 }]
			},
			options: {
				plugins: {
					tooltip: {
						callbacks: {
							label: function (c) { var b = byBucket[c.dataIndex]; return [b.winRate + '% win rate', 'n=' + b.battles + ' · net ' + signed(b.netDelta)]; }
						}
					}
				},
				scales: { x: axis({ grid: { display: false } }), y: axis({ min: 0, max: 100, ticks: { color: COL.faint, font: { size: 10 }, callback: function (x) { return x + '%'; } } }) }
			}
		};
	}

	/* ---------- season filter ---------- */
	function renderSeasonFilter() {
		var host = $('#e7rta-season');
		clear(host);
		state.data.views.forEach(function (v) {
			var b = el('button', null, v.label);
			b.type = 'button';
			b.setAttribute('aria-pressed', String(state.view.key === v.key));
			b.addEventListener('click', function () {
				state.view = v; state.session = v.sessions.length ? v.sessions.length - 1 : 0;
				Array.prototype.forEach.call(host.querySelectorAll('button'), function (x) { x.setAttribute('aria-pressed', 'false'); });
				b.setAttribute('aria-pressed', 'true');
				render();
			});
			host.appendChild(b);
		});
	}

	/* ---------- orchestration ---------- */
	/* Three overlay states: 'data' (the dashboard), 'loading' (spinner while the history streams in),
	   and 'empty' (nothing captured for this player). */
	function setState(mode) {
		renderChrome();
		var rail = $('.e7rta-rail'), main = $('.e7rta-main'), tabs = $('.e7rta-tabs'), hl = $('.e7rta-hl'),
			emp = $('#e7rta-empty'), load = $('#e7rta-loading');
		var showData = mode === 'data';
		if (main) main.hidden = !showData;
		if (tabs) tabs.hidden = !showData;
		if (hl) hl.hidden = !showData;
		if (emp) emp.hidden = mode !== 'empty';
		if (load) load.hidden = mode !== 'loading';
		if (rail) rail.hidden = mode === 'loading';   // the spinner takes the whole card
		if (!showData) {
			destroyCharts();
			['#e7rta-summary', '#e7rta-tags', '#e7rta-formstrip', '#e7rta-recent-boxes', '#e7rta-knobs', '#e7rta-session-stats', '#e7rta-session-nav', '#e7rta-tabpanel'].forEach(function (s) { clear($(s)); });
			renderBanner();
		}
	}
	function render() {
		if (state.loading) { setState('loading'); return; }   // never reveal a half-streamed board
		if (!state.view) { setState('empty'); return; }
		setState('data');
		renderBanner();
		renderSummary();
		renderTags();
		renderRecent();
		renderKnobs();
		destroyCharts();
		buildTablist();
		renderTab();
		renderJourney();
		renderFirstPick();
		renderHighlights();
		scheduleFlush();
		countUp();
	}

	/* ---------- the sky ----------
	   Nebula: a WebGL fragment shader — domain-warped fractal noise (filaments, voids, dark dust lanes,
	   glowing cores) coloured from the rank's accent, second colour and metal, rendered at half
	   resolution (it's soft anyway) and animated very slowly; it pauses whenever the dashboard is
	   hidden, and draws one still frame under reduced motion. Stars: a crisp 2D canvas drawn once per
	   theme/size. Without WebGL the stars still render; the nebula is simply absent. */
	function seeded(s) { return function () { s |= 0; s = (s + 0x6D2B79F5) | 0; var t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
	function skyMarkup() {
		return '<div class="e7rta-sky"><canvas class="e7rta-neb-gl"></canvas><canvas class="e7rta-stars"></canvas></div>';
	}
	var NEB = { gl: null, prog: null, u: {}, raf: 0, last: 0, t0: 0, cols: null, k: 1 };
	/* Smooth simplex noise (Gustavson / Ashima, public domain) at high precision: value noise with a
	   sine hash breaks into blocky, grid-aligned fragments, which is what made the old clouds look torn. */
	var NEB_FS = [
		'#ifdef GL_FRAGMENT_PRECISION_HIGH',
		'precision highp float;',
		'#else',
		'precision mediump float;',
		'#endif',
		'uniform vec2 r; uniform float t; uniform vec3 c1, c2, c3; uniform float k;',
		'vec3 perm(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }',
		'float sn(vec2 v) {',
		'  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);',
		'  vec2 i = floor(v + dot(v, C.yy)); vec2 x0 = v - i + dot(i, C.xx);',
		'  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);',
		'  vec4 x12 = x0.xyxy + C.xxzz; x12.xy -= i1; i = mod(i, 289.0);',
		'  vec3 p = perm(perm(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));',
		'  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0); m = m * m; m = m * m;',
		'  vec3 x = 2.0 * fract(p * C.www) - 1.0; vec3 h = abs(x) - 0.5; vec3 a0 = x - floor(x + 0.5);',
		'  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);',
		'  vec3 g; g.x = a0.x * x0.x + h.x * x0.y; g.yz = a0.yz * x12.xz + h.yz * x12.yw;',
		'  return 130.0 * dot(m, g); }',
		'float fbm(vec2 p) { float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6);',
		'  for (int i = 0; i < 5; i++) { v += a * sn(p); p = m * p; a *= 0.5; } return v * 0.5 + 0.5; }',
		/* low-detail fbm for the warp fields: high octaves there are what turn gas into marble veins */
		'float fbl(vec2 p) { float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6);',
		'  for (int i = 0; i < 3; i++) { v += a * sn(p); p = m * p; a *= 0.5; } return v * 0.57 + 0.5; }',
		'void main() {',
		'  vec2 uv = gl_FragCoord.xy / r;',
		'  vec2 p = vec2(uv.x * r.x / r.y, uv.y) * 1.5;',
		'  float s = t * 0.006;',
		'  vec2 q = vec2(fbl(p + vec2(0.0, s)), fbl(p + vec2(5.2, 1.3) - s));',
		'  vec2 w = vec2(fbl(p + 1.6 * q + vec2(1.7, 9.2) + s), fbl(p + 1.6 * q + vec2(8.3, 2.8)));',
		'  float d = fbm(p + 1.3 * w);',
		'  float top = smoothstep(-0.05, 0.9, uv.y);',
		'  float region = smoothstep(0.3, 0.75, fbm(p * 0.4 + vec2(3.1, 7.7)));',
		'  float body = pow(smoothstep(0.24, 0.98, d), 1.35);',
		'  float dens = body * top * (0.25 + 0.75 * region);',
		'  dens *= 1.0 - 0.35 * smoothstep(0.42, 0.85, fbl(p * 1.1 + w + 11.0));',   /* soft dust lanes */
		'  vec3 col = mix(c1, c2, smoothstep(0.3, 0.7, q.x));',
		'  col = mix(col, c3, 0.5 * smoothstep(0.55, 0.9, w.y));',
		'  float wash = smoothstep(0.35, 0.8, fbm(p * 0.6 - s)) * top * 0.26;',          /* continuous glow beneath */
		'  vec3 o = col * (dens * 1.1 + wash) + c3 * pow(dens, 2.5) * 0.7;',
		'  o += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;',   /* dither */
		'  gl_FragColor = vec4(o * k, 1.0);',
		'}'
	].join('\n');
	function rgbOf(c) {
		var cv = document.createElement('canvas'); cv.width = cv.height = 1;
		var x = cv.getContext('2d'); x.fillStyle = '#000'; x.fillStyle = c || '#fff'; x.fillRect(0, 0, 1, 1);
		var d = x.getImageData(0, 0, 1, 1).data;
		return [d[0] / 255, d[1] / 255, d[2] / 255];
	}
	function initNebula() {
		var cv = ROOT && ROOT.querySelector('.e7rta-neb-gl');
		if (!cv || NEB.gl) return;
		var gl = cv.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: false });
		if (!gl) { cv.hidden = true; return; }
		var sh = function (type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
		var vs = sh(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }');
		var fs = sh(gl.FRAGMENT_SHADER, NEB_FS);
		if (!vs || !fs) { cv.hidden = true; return; }
		var prog = gl.createProgram();
		gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { cv.hidden = true; return; }
		gl.useProgram(prog);
		var buf = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buf);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		var loc = gl.getAttribLocation(prog, 'a');
		gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
		['r', 't', 'c1', 'c2', 'c3', 'k'].forEach(function (k) { NEB.u[k] = gl.getUniformLocation(prog, k); });
		NEB.gl = gl; NEB.prog = prog; NEB.t0 = performance.now();
	}
	/* (re)read the rank's colours and intensity, resize the buffer, and keep the loop running */
	function paintSky() {
		if (!ROOT) return;
		initNebula();
		drawStars();
		if (!NEB.gl) return;
		var cs = getComputedStyle(ROOT);
		NEB.cols = [rgbOf(cs.getPropertyValue('--e7rta-accent').trim()), rgbOf(cs.getPropertyValue('--e7rta-accent-2').trim()), rgbOf(cs.getPropertyValue('--rk1').trim())];
		var tier = (/e7rta--(\w+)/.exec(ROOT.className) || [])[1] || 'unranked';
		// kept well below full strength: the sky is atmosphere, the data is the subject
		NEB.k = 0.7 * (({ unranked: 0.45, bronze: 0.5, silver: 0.55, gold: 0.75, master: 0.8, challenger: 0.85, champion: 0.95, warlord: 1, emperor: 1, legend: 1.05 })[tier] || 0.7);
		var cv = NEB.gl.canvas, w = Math.max(1, Math.round(cv.clientWidth * 0.65)), h = Math.max(1, Math.round(cv.clientHeight * 0.65));
		if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
		frameNebula(performance.now());
		if (!NEB.raf && !reduceMotion()) NEB.raf = raf(loopNebula);
	}
	function frameNebula(now) {
		var gl = NEB.gl, c = NEB.cols;
		if (!gl || !c) return;
		gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
		gl.uniform2f(NEB.u.r, gl.canvas.width, gl.canvas.height);
		gl.uniform1f(NEB.u.t, (now - NEB.t0) / 1000);
		gl.uniform3fv(NEB.u.c1, c[0]); gl.uniform3fv(NEB.u.c2, c[1]); gl.uniform3fv(NEB.u.c3, c[2]);
		gl.uniform1f(NEB.u.k, NEB.k);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}
	function loopNebula(now) {
		NEB.raf = 0;
		var visible = ROOT && ROOT.offsetParent !== null && !document.hidden;
		if (visible && now - NEB.last > 50) { NEB.last = now; frameNebula(now); }   // ~20 fps is plenty for drifting gas
		if (visible || ROOT) NEB.raf = visible ? raf(loopNebula) : setTimeout(function () { NEB.raf = raf(loopNebula); }, 500);
	}
	function drawStars() {
		var cv = ROOT && ROOT.querySelector('.e7rta-stars');
		if (!cv) return;
		var w = cv.clientWidth, h = cv.clientHeight;
		if (!w || !h) return;
		var dpr = Math.min(2, window.devicePixelRatio || 1);
		cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
		var ctx = cv.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		var cs = getComputedStyle(ROOT), K1 = cs.getPropertyValue('--rk1').trim() || '#ffffff', B = cs.getPropertyValue('--e7rta-accent-2').trim() || '#ffffff';
		var rnd = seeded(97), n = Math.round((w * h) / 2600);
		var gauss = function () { return rnd() + rnd() + rnd() - 1.5; };
		for (var i = 0; i < n; i++) {
			var x, y;
			if (rnd() < 0.36) { var t = rnd(); x = t * w; y = h * 0.06 + t * h * 0.34 + gauss() * h * 0.05; }
			else { x = rnd() * w; y = rnd() * h; }
			var r = Math.pow(rnd(), 3.4) * 1.5 + 0.22, c = rnd();
			var col = c < 0.72 ? '#ffffff' : c < 0.86 ? K1 : B;
			ctx.globalAlpha = 0.18 + rnd() * 0.7;
			ctx.fillStyle = col;
			ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
			if (r > 1.4) {
				var g = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
				g.addColorStop(0, col); g.addColorStop(1, 'transparent');
				ctx.globalAlpha = 0.3; ctx.fillStyle = g;
				ctx.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
			}
		}
		ctx.globalAlpha = 1;
	}

	/* ---------- the constellation: your most-played hero's zodiac sign, drawn around the emblem ----------
	   Stick figures approximate the real constellations; each sign is a list of polylines in a 0-1 box. */
	var SIGNS = {
		ram: [[[0, 0.62], [0.42, 0.4], [0.72, 0.42], [1, 0.62]]],
		bull: [[[0, 0], [0.32, 0.45], [0.48, 0.58], [0.62, 0.46], [1, 0.08]], [[0.48, 0.58], [0.5, 1]]],
		twins: [[[0.18, 0], [0.24, 0.5], [0.16, 1]], [[0.74, 0.04], [0.72, 0.52], [0.84, 1]], [[0.18, 0], [0.74, 0.04]], [[0.24, 0.5], [0.72, 0.52]]],
		crab: [[[0.5, 0.48], [0.18, 0]], [[0.5, 0.48], [0.88, 0.08]], [[0.5, 0.48], [0.4, 1]]],
		lion: [[[0.16, 0.1], [0.06, 0.34], [0.2, 0.56], [0.42, 0.52], [0.78, 0.62], [1, 0.92]], [[0.42, 0.52], [0.34, 0.86], [0.72, 0.96], [1, 0.92]]],
		maiden: [[[0, 0.3], [0.28, 0.42], [0.5, 0.3], [0.72, 0.52], [1, 0.44]], [[0.5, 0.3], [0.44, 0.7], [0.36, 1]]],
		scales: [[[0.5, 0], [0.1, 0.42], [0.9, 0.36], [0.5, 0]], [[0.1, 0.42], [0.2, 1]], [[0.9, 0.36], [0.84, 0.94]]],
		scorpion: [[[0, 0.18], [0.16, 0.26], [0.3, 0.36], [0.4, 0.56], [0.46, 0.8], [0.62, 0.96], [0.82, 0.9], [0.92, 0.7]], [[0.16, 0.26], [0.04, 0.44]]],
		archer: [[[0.08, 0.64], [0.3, 0.46], [0.56, 0.42], [0.62, 0.72], [0.3, 0.82], [0.08, 0.64]], [[0.56, 0.42], [0.82, 0.26]], [[0.62, 0.72], [1, 0.56]]],
		goat: [[[0, 0.1], [0.22, 0.52], [0.5, 0.9], [0.76, 0.7], [1, 0.2], [0.56, 0.34], [0, 0.1]]],
		waterbearer: [[[0, 0.3], [0.24, 0.18], [0.4, 0.46], [0.6, 0.34], [0.76, 0.62], [0.9, 0.5], [1, 0.92]]],
		fish: [[[0, 0.02], [0.14, 0.18], [0.4, 0.52], [0.6, 0.96], [0.8, 0.72], [1, 0.78]], [[0.14, 0.18], [0.04, 0.34]]]
	};
	function topHero(v) { return (v && v.heroes || []).slice().sort(function (a, b) { return b.games - a.games; })[0] || null; }
	function signOf(v) { var h = topHero(v); var z = h && window.E7_ZODIAC ? window.E7_ZODIAC[h.code] : null; return z && SIGNS[z] ? { sign: z, hero: h } : null; }
	/* Animated SVG: the lines draw themselves in when the dashboard opens, each star twinkles on its own
	   rhythm, and now and then a faint light travels along a line. No label: the sign is for the player to
	   recognise. */
	function drawConstellation(info) {
		var host = ROOT && ROOT.querySelector('.e7rta-const');
		if (!host) return;
		if (!info) { host.innerHTML = ''; return; }
		if (host.getAttribute('data-sign') === info.sign) return;   // same sign: keep the running animation
		host.setAttribute('data-sign', info.sign);
		var W = 300, H = 176, px = 30, py = 16, rnd = seeded(info.sign.length * 131 + 7);
		var P = function (pt) { return (px + pt[0] * (W - px * 2)).toFixed(1) + ',' + (py + pt[1] * (H - py * 2)).toFixed(1); };
		var lines = '', pulses = '', stars = '', seen = {}, n = 0;
		SIGNS[info.sign].forEach(function (line, i) {
			var pts = line.map(P).join(' ');
			lines += '<polyline class="e7rta-cl-line" pathLength="1" points="' + pts + '" style="animation-delay:' + (0.35 + i * 0.25).toFixed(2) + 's"/>';
			pulses += '<polyline class="e7rta-cl-pulse" pathLength="1" points="' + pts + '" style="--d:' + (2.5 + rnd() * 6).toFixed(2) + 's;--p:' + (8 + rnd() * 6).toFixed(1) + 's"/>';
			line.forEach(function (pt) {
				var k = pt.join(','); if (seen[k]) return; seen[k] = 1;
				var c = P(pt).split(',');
				stars += '<circle class="e7rta-cl-star" cx="' + c[0] + '" cy="' + c[1] + '" r="' + (1.4 + rnd() * 0.9).toFixed(2) + '" style="--d:' + (0.4 + n++ * 0.14).toFixed(2) + 's;--p:' + (3 + rnd() * 3).toFixed(2) + 's"/>';
			});
		});
		host.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' + lines + pulses + stars + '</svg>';
	}
	function withA(c, a) {
		var m = /^#([0-9a-f]{6})$/i.exec(c || '');
		if (m) { var n = parseInt(m[1], 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }
		return 'rgba(255,255,255,' + a + ')';
	}

	function mount(rootEl, opts) {
		ROOT = rootEl; OPTS = opts || {};
		rootEl.classList.add('e7rta');
		rootEl.innerHTML =
			'<div class="e7rta-bgfx" aria-hidden="true">' + skyMarkup() + '</div>' +
			'<header class="e7rta-top"><div class="e7rta-brand"><span class="e7rta-brand-icon" aria-hidden="true"></span><img class="e7rta-avatar" id="e7rta-avatar" alt="" /><div class="e7rta-who"><h2 class="e7rta-name" id="e7rta-name"></h2><p class="e7rta-meta" id="e7rta-meta"></p></div><p class="e7rta-sub" id="e7rta-identity"></p></div>' +
			'<div class="e7rta-topctl"><div class="e7rta-seg e7rta-seg--lang" id="e7rta-lang" role="group"></div><div class="e7rta-seg" id="e7rta-season" role="group"></div><button class="e7rta-close" id="e7rta-close" type="button">✕</button></div></header>' +
			'<div class="e7rta-layout">' +
				'<aside class="e7rta-rail">' +
					'<section class="e7rta-banner" id="e7rta-banner">' +
						'<div class="e7rta-stage"><div class="e7rta-const" aria-hidden="true"></div><img class="e7rta-emblem" id="e7rta-emblem" alt="" /></div>' +
						'<div class="e7rta-tierbox"><span class="e7rta-tiername" id="e7rta-tiername"></span><span class="e7rta-points" id="e7rta-points"></span></div>' +
					'</section>' +
					'<section class="e7rta-card e7rta-seasoncard"><h3 class="e7rta-cardtitle" id="e7rta-t-summary"></h3><div class="e7rta-season" id="e7rta-summary"></div></section>' +
				'</aside>' +
				'<main class="e7rta-main">' +
					'<div class="e7rta-col">' +
						'<section class="e7rta-card"><h3 class="e7rta-cardtitle"><span id="e7rta-t-recent"></span><em id="e7rta-recent-sub"></em></h3><div class="e7rta-formstrip" id="e7rta-formstrip"></div><div class="e7rta-boxes" id="e7rta-recent-boxes"></div><div class="e7rta-knobs" id="e7rta-knobs"></div></section>' +
							'<section class="e7rta-card e7rta-card--grow"><h3 class="e7rta-cardtitle" id="e7rta-t-tags"></h3><div class="e7rta-taglist" id="e7rta-tags"></div></section>' +
					'</div>' +
					'<div class="e7rta-col">' +
						'<section class="e7rta-card e7rta-card--grow"><h3 class="e7rta-cardtitle" id="e7rta-t-journey"></h3><div class="e7rta-canvaswrap e7rta-canvaswrap--journey"><canvas id="e7rta-c-journey"></canvas></div></section>' +
							'<section class="e7rta-card"><h3 class="e7rta-cardtitle" id="e7rta-t-fp"></h3><div class="e7rta-meters" id="e7rta-fp"></div></section>' +
					'</div>' +
				'</main>' +
				'<div class="e7rta-empty" id="e7rta-empty" hidden><p id="e7rta-empty-title"></p><p class="e7rta-sub" id="e7rta-empty-hint"></p></div>' +
				'<div class="e7rta-loading" id="e7rta-loading" hidden><div class="e7rta-loader" aria-hidden="true"><span class="e7rta-loader-glow"></span><span class="e7rta-loader-ring"></span><span class="e7rta-loader-ring e7rta-loader-ring--2"></span><span class="e7rta-loader-mark"></span></div><p id="e7rta-loading-title"></p><p class="e7rta-sub" id="e7rta-loading-hint"></p></div>' +
			'</div>' +
			'<section class="e7rta-hl" id="e7rta-hl"><h3 class="e7rta-cardtitle"><span id="e7rta-t-hl"></span><em id="e7rta-hl-sub"></em></h3>' +
				'<div class="e7rta-hl-body"><div class="e7rta-hl-cards" id="e7rta-hl-cards"></div>' +
				'<div class="e7rta-hl-prime"><h4 class="e7rta-h4" id="e7rta-t-prime"></h4><div class="e7rta-canvaswrap e7rta-canvaswrap--prime"><canvas id="e7rta-c-prime"></canvas></div><p class="e7rta-sub" id="e7rta-prime-note"></p></div></div>' +
			'</section>' +
			'<section class="e7rta-tabs"><div class="e7rta-tablist" role="tablist" id="e7rta-tablist"></div><div class="e7rta-tabpanel" id="e7rta-panel" role="tabpanel"></div></section>' +
			'<div class="e7rta-tooltip" id="e7rta-tooltip" hidden></div>';

		TIP = $('#e7rta-tooltip');
		/* The overlay carries a backdrop-filter, and a filtered ancestor becomes the containing block
		   for fixed-position descendants — so a tooltip parked inside it gets positioned against the
		   scrolling panel instead of the viewport. Reparent it to <body> to escape that. */
		if (TIP && TIP.parentNode !== document.body) document.body.appendChild(TIP);
		setupChartDefaults();
		renderLang();
		$('#e7rta-close').addEventListener('click', function () { hideTip(); if (OPTS.onClose) OPTS.onClose(); });
	}

	/** Static chrome: everything in the markup that isn't rebuilt by the data renderers. */
	function renderChrome() {
		$('#e7rta-t-summary').textContent = T('card.season');
		$('#e7rta-t-hl').textContent = T('card.highlights');
		$('#e7rta-t-tags').textContent = T('card.tags');
		$('#e7rta-t-recent').textContent = T('card.recentForm');
		$('#e7rta-t-journey').textContent = T('card.journey');
		$('#e7rta-t-fp').textContent = T('hero.firstVsSecond');
		$('#e7rta-empty-title').textContent = T('empty.title');
		$('#e7rta-empty-hint').textContent = T('empty.hint');
		var loadTitle = $('#e7rta-loading-title'), loadHint = $('#e7rta-loading-hint');
		var soFar = state.data && state.data.meta.battleCount;
		if (loadTitle) loadTitle.textContent = T('load.title');
		if (loadHint) loadHint.textContent = soFar ? T('load.count', { n: soFar }) : T('load.hint');
		var close = $('#e7rta-close');
		if (close) close.setAttribute('aria-label', T('close.label'));
		var season = $('#e7rta-season');
		if (season) season.setAttribute('aria-label', T('season.label'));
	}

	/** Language switch in the header. */
	function renderLang() {
		var host = $('#e7rta-lang');
		if (!host) return;
		host.setAttribute('aria-label', T('lang.label'));
		clear(host);
		E7I18n.langs().forEach(function (l) {
			var b = el('button', null, E7I18n.label(l));
			b.type = 'button';
			b.setAttribute('aria-pressed', String(E7I18n.lang() === l));
			b.addEventListener('click', function () { E7I18n.setLang(l); });
			host.appendChild(b);
		});
	}

	function update(data, profile, loading) {
		state.loading = !!loading;
		var prev = state.data && state.data.meta;
		/* A rebuild destroys and recreates every chart, so do nothing at all unless something that
		   actually affects the view moved. The host page's card churns constantly. Only the *display
		   mode* is part of the signature, so a loading→empty hand-off repaints while a sync starting
		   mid-view does not. */
		var p = profile || state.profile || {};
		var mode = state.loading ? 'loading' : (data.views.length ? 'data' : 'empty');
		var sig = [data.meta.battleCount, data.meta.world, data.meta.nick, data.meta.latestGrade,
			p.name, p.tier, p.score, p.emblem, p.avatar, mode].join('|');
		if (sig === state.sig) return;
		state.sig = sig;

		/* The host page's profile observer fires constantly, so an update is usually just a refresh of
		   the same player. Resetting the UI state every time would close whatever the user opened — only
		   a genuine player change should reset the season, tab and expanded rows. */
		var samePlayer = !!(prev && state.view && prev.world === data.meta.world && prev.nick === data.meta.nick);
		var prevKey = samePlayer ? state.view.key : null;
		var prevSession = state.session;

		state.data = data;
		if (profile !== undefined) state.profile = profile;

		var preferred = null;
		for (var i = 0; i < data.views.length; i++) {
			if (prevKey && data.views[i].key === prevKey) { preferred = data.views[i]; break; }
			if (!prevKey && !preferred && data.views[i].key !== 'all') preferred = data.views[i];
		}
		state.view = preferred || data.views[0] || null;

		var count = state.view && state.view.sessions.length ? state.view.sessions.length : 0;
		state.session = samePlayer
			? Math.max(0, Math.min(prevSession, count - 1))
			: Math.max(0, count - 1);

		if (!samePlayer) {
			state.tab = 'matches';
			state.matchOpen = null;
			state.matchShown = 60;
			state.matchFilter = null;
			state.heroOpen = null;
		}
		/* Battle pages stream in bursts. Rebuilding re-creates every chart, so coalesce the burst
		   instead of tearing the whole board down once per page. */
		if (!prev) { renderSeasonFilter(); render(); return; }
		clearTimeout(state.renderTimer);
		state.renderTimer = setTimeout(function () {
			state.renderTimer = null;
			renderSeasonFilter();
			render();
		}, 150);
	}

	/* switching language re-renders everything that carries text, including the launcher (content.js) */
	E7I18n.onChange(function () {
		renderLang();
		if (state.data) render(); else setState(state.loading ? 'loading' : 'empty');
	});

	/* Dashboard entrance: order the components by their on-screen top, hand each a stagger index, and
	   let the CSS animations run — they replay on every open, since the overlay is display:none while
	   closed. Called by content.js when the launcher opens the dashboard. */
	function playEntrance() {
		if (!ROOT) return;
		var nodes = Array.prototype.slice.call(
			ROOT.querySelectorAll('.e7rta-top, .e7rta-banner, .e7rta-card, .e7rta-hl, .e7rta-tabs, .e7rta-empty')
		).filter(function (el) { return el.offsetParent !== null; });
		ROOT.classList.remove('e7rta--enter');
		void ROOT.offsetWidth;
		nodes.sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
		nodes.forEach(function (el, i) {
			el.style.setProperty('--i', i);
			el.classList.remove('e7rta-anim');
		});
		void ROOT.offsetWidth;
		ROOT.classList.add('e7rta--enter');
		nodes.forEach(function (el) { el.classList.add('e7rta-anim'); });
		countUp();
	}

	window.E7Render = { mount: mount, update: update, hideTip: hideTip, enter: playEntrance };
})();
