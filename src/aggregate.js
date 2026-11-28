/*
 * Aggregation layer (isolated world). Pure functions over raw getBattleList records — the browser
 * twin of scratch/build_dashboard_data.ts, plus playstyle metrics and tag generation.
 * Resolves hero codes via window.E7_HEROES.
 *
 *   window.E7Aggregate.build(rawBattles, { gapMinutes }) -> DASH object
 */
(function () {
	'use strict';

	var HEROES = window.E7_HEROES || {};
	function heroOf(code) {
		var h = HEROES[code];
		return h ? { name: h[0], element: h[1], role: h[2] } : { name: code, element: null, role: null };
	}
	var ARTIFACTS = window.E7_ARTIFACTS || {};
	function artifactOf(code) {
		var a = ARTIFACTS[code];
		return a ? { code: code, name: a[0], role: a[1] || null, rarity: a[2] == null ? null : a[2] } : { code: code, name: code, role: null, rarity: null };
	}
	/** Gear-set codes have no name source in the repo — canonical alias table + prettified fallback. */
	var SET_NAMES = {
		set_speed: 'Speed', set_max_hp: 'Health', set_atk: 'Attack', set_def: 'Defense', set_cri: 'Crit Rate',
		set_cri_dmg: 'Crit Damage', set_acc: 'Effectiveness', set_res: 'Effect Resistance', set_hit: 'Hit Rate',
		set_penetrate: 'Penetration', set_counter: 'Counter', set_immune: 'Immunity', set_torrent: 'Torrent',
		set_chase: 'Pursuit', set_scar: 'Injury', set_shield: 'Protection', set_opener: 'Opening',
		set_revenant: 'Revenge', set_might: 'Rage', set_lifesteal: 'Lifesteal', set_reflect: 'Reflect', set_unit: 'Unity'
	};
	function setName(code) {
		if (SET_NAMES[code]) return SET_NAMES[code];
		return String(code || '').replace(/^set_/, '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
	}
	/** packed payload strings look like `"my_team":[…]` — wrap and parse. */
	function parseInner(s) {
		if (typeof s !== 'string') return null;
		try { return JSON.parse('{' + s + '}'); } catch (e) { return null; }
	}
	var CDN = 'https://static-pubcomm.onstove.com/event/live/epic7/guide/';
	function heroPortrait(code) { return CDN + 'images/hero/' + code + '_s.png'; }
	/** One side's battle row, carrying the game's own formation position (0 = banned, null = unknown). */
	function teamRow(h, crAll) {
		var pos = Number(h.position) || 0;
		var cr = crAll ? crAll[h.hero_code] : null;
		return {
			code: h.hero_code,
			name: heroOf(h.hero_code).name,
			portrait: heroPortrait(h.hero_code),
			level: Number(h.level) || null,
			slot: Number(h.pick_order) || 0,
			position: pos,
			banned: pos === 0,
			mvp: h.mvp === 1,
			damage: Number(h.attack_damage) || 0,
			taken: Number(h.receive_damage) || 0,
			recovery: Number(h.recovery) || 0,
			mvpPoint: Number(h.mvp_point) || 0,
			kills: Number(h.kill_count) || 0,
			respawn: Number(h.respawn) || 0,
			artifact: h.artifact || null,
			artifactIco: h.artifact ? artifactIcon(h.artifact) : null,
			artifactName: h.artifact ? artifactOf(h.artifact).name : null,
			setIcons: (Array.isArray(h.equip) ? h.equip : []).map(function (sc) { return { icon: setIcon(sc), name: setName(sc) }; }),
			sets: Array.isArray(h.equip) ? h.equip : [],
			cr: cr === undefined ? null : cr
		};
	}
	function setIcon(code) { return CDN + 'wearingStatus/images/sets/' + code + '.png'; }
	/** The warfare-rule title is an i18n token; the desc tid is what identifies the actual modifier. */
	function ruleKey(raw) {
		var tid = String(raw.opening_rule_desc_tid || '');
		if (/soulburn_dmg_up/.test(tid)) return 'soulburn';
		if (/heal_shield_up/.test(tid)) return 'heal';
		if (/resist_up/.test(tid)) return 'resist';
		if (/dodge_down/.test(tid)) return 'evade';
		return null;
	}
	function artifactIcon(code) { return CDN + 'wearingStatus/images/artifact/' + code + '_ico.png'; }
	/** 1-2-2-2-2-1: our draft slot → the global pick number, by which side holds first pick. */
	var GLOBAL_FP = { 1: 1, 2: 4, 3: 5, 4: 8, 5: 9 };
	var GLOBAL_SP = { 1: 2, 2: 3, 3: 6, 4: 7, 5: 10 };
	var round = function (n, d) { d = d || 1; var f = Math.pow(10, d); return Math.round(n * f) / f; };
	var pct = function (w, n) { return n ? round((100 * w) / n, 1) : 0; };
	var sum = function (a) { return a.reduce(function (s, v) { return s + v; }, 0); };
	var clamp01 = function (n) { return n < 0 ? 0 : n > 1 ? 1 : (isNaN(n) ? 0 : n); };
	function parseTs(s) {
		if (typeof s !== 'string') return NaN;
		return new Date(s.replace(' ', 'T').replace(/\.\d+$/, '')).getTime();
	}
	/** energy gauge is packed as `"x":[..]` — wrap and parse. */
	function parseGauge(raw) {
		var s = raw && raw.energyGauge;
		if (typeof s !== 'string' || !s) return null;
		try {
			var o = JSON.parse('{' + s + '}');
			return (o && o.energy_gauge) || null;
		} catch (e) { return null; }
	}
	var RANK_KEYS = ['bronze', 'silver', 'gold', 'master', 'challenger', 'champion', 'warlord', 'emperor', 'legend'];
	function rankKey(t) {
		var s = String(t == null ? '' : t).toLowerCase().replace(/[^a-z]/g, '');
		for (var i = 0; i < RANK_KEYS.length; i++) if (s.indexOf(RANK_KEYS[i]) >= 0) return RANK_KEYS[i];
		return 'unranked';
	}
	function emblemUrl(tier) {
		return 'https://static-pubcomm.onstove.com/live/epic7/gg/images/common/grade/grade_' + rankKey(tier) + '.png';
	}

	function normalize(raw) {
		var win = raw.iswin === 1;
		// The point magnitude arrives signed differently between feeds — the anonymous battle list
		// returns negative values even for wins. Take the magnitude and let the win flag set the
		// sign, so the number can never disagree with the win/loss colour.
		var delta = (win ? 1 : -1) * Math.abs(Number(raw.updownPointWinscore) || 0);
		var played = [], ban = [];
		var deck = (raw.my_deck && raw.my_deck.hero_list) || [];
		deck.forEach(function (h) {
			if (h.ban === 1) ban.push(h.hero_code);
			else played.push({ code: h.hero_code, mvp: h.mvp === 1 });
		});
		var opp = ((raw.enemy_deck && raw.enemy_deck.hero_list) || []).filter(function (h) { return h.ban !== 1; }).map(function (h) { return h.hero_code; });
		var mvp = null;
		for (var i = 0; i < played.length; i++) if (played[i].mvp) { mvp = played[i]; break; }
		var fp = false, fpCode = null;
		deck.forEach(function (h) { if (h.first_pick === 1) { fp = true; fpCode = h.hero_code; } });

		var playedCodes = played.map(function (p) { return p.code; });
		var myCodes = playedCodes.concat(ban);

		// opening turn: my best initial combat readiness vs theirs (energy gauge), plus per-hero CR
		var initiative = null;
		var crAll = {};
		var gauge = parseGauge(raw);
		if (gauge && gauge.length) {
			var mySet = {};
			myCodes.forEach(function (c) { mySet[c] = 1; });
			var myMax = -1, theirMax = -1, mine = 0, theirs = 0;
			gauge.forEach(function (e) {
				var en = Number(e.energy) || 0;
				crAll[e.hero_code] = en;
				if (mySet[e.hero_code]) { mine++; if (en > myMax) myMax = en; }
				else { theirs++; if (en > theirMax) theirMax = en; }
			});
			if (mine && theirs) initiative = myMax >= theirMax;
		}

		// our five draft slots with their per-hero battle line (damage, healing, kills, CR, build)
		var team = (parseInner(raw.teamBettleInfo) || {}).my_team || [];
		var foe = (parseInner(raw.teamBettleInfoenemy) || {}).my_team || [];
		var myRows = team.map(function (h) { return teamRow(h, crAll); });
		// the opponent's payload nests under the same "my_team" key; if it is missing, fall back to the
		// deck codes with no formation position (the card renders those as a flat strip)
		var foeRows = foe.length
			? foe.map(function (h) { return teamRow(h, crAll); })
			: opp.map(function (c) { return { code: c, name: heroOf(c).name, portrait: heroPortrait(c), level: null, position: null, banned: false, mvp: false, slot: 0, damage: 0, taken: 0, recovery: 0, kills: 0, respawn: 0, artifact: null, artifactIco: null, artifactName: null, setIcons: [], sets: [], cr: crAll[c] === undefined ? null : crAll[c], mvpPoint: 0 }; });

		return {
			seq: String(raw.battle_seq),
			t: parseTs(raw.battleCompletedate),
			date: raw.battleCompletedate,
			season: raw.season_name || 'Unknown',
			seasonCode: raw.season_code || null,
			nick: raw.nicknameno,
			world: raw.worldCode,
			win: win,
			delta: delta,
			score: raw.winScore,
			before: Number(raw.winScore) - delta,
			turns: raw.turn == null ? null : raw.turn,
			seconds: raw.battle_time == null ? null : raw.battle_time,
			grade: raw.grade_code || null,
			rank: rankKey(raw.grade_code),
			oppGrade: raw.enemy_grade_code || null,
			fp: fp ? 'me' : 'opp',
			fpCode: fpCode,
			initiative: initiative,
			played: played.map(function (p) { return heroOf(p.code).name; }),
			playedCodes: playedCodes,
			myCodes: myCodes,
			myRows: myRows,
			foeRows: foeRows,
			mvp: mvp ? heroOf(mvp.code).name : null,
			mvpCode: mvp ? mvp.code : null,
			ban: ban.map(function (c) { return heroOf(c).name; }),
			opp: opp.map(function (c) { return heroOf(c).name; }),
			oppCodes: opp,
			prebans: ((raw.my_deck && raw.my_deck.preban_list) || []).map(function (c) { return heroOf(c).name; }),
			foePrebans: ((raw.enemy_deck && raw.enemy_deck.preban_list) || []).map(function (c) { return heroOf(c).name; }),
			// the same bans with portraits, for the match card (prebans above stays names for the aggregation)
			prebanRows: ((raw.my_deck && raw.my_deck.preban_list) || []).map(function (c) { return { code: c, name: heroOf(c).name, portrait: heroPortrait(c) }; }),
			foePrebanRows: ((raw.enemy_deck && raw.enemy_deck.preban_list) || []).map(function (c) { return { code: c, name: heroOf(c).name, portrait: heroPortrait(c) }; }),
			foeNick: raw.enemy_nick_no == null ? null : String(raw.enemy_nick_no),
			foeWorld: raw.enemy_world_code || null,
			openingRule: ruleKey(raw),
			// starting combat readiness, highest first — the turn order the match actually opened with
			// (heroes on 0 never acted, so they are left out)
			readiness: gauge ? gauge.filter(function (e) { return (Number(e.energy) || 0) > 0; }).map(function (e) {
				return { code: e.hero_code, name: heroOf(e.hero_code).name, portrait: heroPortrait(e.hero_code), energy: Number(e.energy) || 0, mine: Number(e.team) === 1 };
			}).sort(function (a, b) { return b.energy - a.energy; }) : []
		};
	}

	var BUCKETS = [
		{ label: 'Game 1', test: function (p) { return p === 1; } },
		{ label: 'Games 2–4', test: function (p) { return p >= 2 && p <= 4; } },
		{ label: 'Games 5–9', test: function (p) { return p >= 5 && p <= 9; } },
		{ label: 'Games 10–19', test: function (p) { return p >= 10 && p <= 19; } },
		{ label: 'Games 20+', test: function (p) { return p >= 20; } }
	];

	function blankHero(code) {
		var m = heroOf(code);
		return {
			code: code, name: m.name, element: m.element, role: m.role, portrait: heroPortrait(code),
			games: 0, wins: 0, winRate: 0,
			firstPickGames: 0, firstPickWins: 0, firstPickWinRate: 0,
			secondPickGames: 0, secondPickWins: 0, secondPickWinRate: 0,
			mvp: 0, mvpRate: 0, bannedOut: 0, netDelta: 0, avgDelta: 0,
			dmgSum: 0, takenSum: 0, recSum: 0, killSum: 0, respSum: 0, mvpPtSum: 0, crSum: 0, crN: 0,
			avgDamage: 0, avgDamageTaken: 0, avgRecovery: 0, avgKills: 0, avgMvpPoint: 0, avgRespawn: 0, avgCR: null,
			posCounts: { 1: 0, 2: 0, 3: 0, 4: 0 },
			sets: {}, artifacts: {}, setsList: [], artifactsList: [], comp: {}, companions: [],
			slots: [1, 2, 3, 4, 5].map(function (s) { return { slot: s, games: 0, wins: 0, losses: 0, winRate: 0 }; }),
			pickRate: 0, banRate: 0
		};
	}
	function finishHeroes(map, totalBattles) {
		var out = [];
		map.forEach(function (a) {
			if (a.games + a.bannedOut <= 0) return;
			a.winRate = pct(a.wins, a.games);
			a.mvpRate = pct(a.mvp, a.games);
			a.firstPickWinRate = pct(a.firstPickWins, a.firstPickGames);
			a.secondPickWinRate = pct(a.secondPickWins, a.secondPickGames);
			a.avgDelta = a.games ? round(a.netDelta / a.games, 2) : 0;
			if (a.games) {
				a.avgDamage = Math.round(a.dmgSum / a.games);
				a.avgDamageTaken = Math.round(a.takenSum / a.games);
				a.avgRecovery = Math.round(a.recSum / a.games);
				a.avgKills = round(a.killSum / a.games, 2);
				a.avgMvpPoint = Math.round(a.mvpPtSum / a.games);
				a.avgRespawn = round(a.respSum / a.games, 2);
			}
			a.avgCR = a.crN ? round(a.crSum / a.crN, 1) : null;
			a.setsList = Object.keys(a.sets).map(function (k) {
				return { code: k, name: setName(k), icon: setIcon(k), games: a.sets[k], pct: pct(a.sets[k], a.games) };
			}).sort(function (x, y) { return y.games - x.games; });
			a.artifactsList = Object.keys(a.artifacts).map(function (k) {
				var m = artifactOf(k);
				return { code: k, name: m.name, role: m.role, rarity: m.rarity, icon: artifactIcon(k), games: a.artifacts[k], pct: pct(a.artifacts[k], a.games) };
			}).sort(function (x, y) { return y.games - x.games; });
			a.companions = Object.keys(a.comp).map(function (k) {
				var cp = a.comp[k];
				return { code: k, name: heroOf(k).name, portrait: heroPortrait(k), games: cp.games, wins: cp.wins, winRate: pct(cp.wins, cp.games) };
			}).filter(function (c) { return c.games >= 3; })
				.sort(function (x, y) { return y.games - x.games || y.winRate - x.winRate; })
				.slice(0, 6);
			a.pickRate = totalBattles ? pct(a.games, totalBattles) : 0;
			a.banRate = totalBattles ? pct(a.bannedOut, totalBattles) : 0;
			a.slots.forEach(function (s) { s.winRate = pct(s.wins, s.games); });
			delete a.sets; delete a.artifacts; delete a.comp;
			delete a.dmgSum; delete a.takenSum; delete a.recSum; delete a.killSum; delete a.respSum; delete a.mvpPtSum; delete a.crSum; delete a.crN;
			out.push(a);
		});
		return out;
	}
	function codeByName(name) {
		for (var k in HEROES) if (HEROES[k][0] === name) return k;
		return name;
	}
	function toMap(obj) { var m = new Map(); for (var k in obj) m.set(k, obj[k]); return m; }

	function summarize(records) {
		var w = records.filter(function (b) { return b.win; }).length;
		var scores = records.map(function (b) { return b.score; });
		var wd = records.map(function (b) { return b.delta; }).filter(function (d) { return d > 0; });
		var ld = records.map(function (b) { return b.delta; }).filter(function (d) { return d < 0; });
		return {
			season: records.length ? records[0].season : null,
			battles: records.length,
			wins: w,
			losses: records.length - w,
			winRate: pct(w, records.length),
			netDelta: sum(records.map(function (b) { return b.delta; })),
			peak: scores.length ? Math.max.apply(null, scores) : null,
			trough: scores.length ? Math.min.apply(null, scores) : null,
			firstScore: records.length ? records[0].before : null,
			lastScore: records.length ? records[records.length - 1].score : null,
			avgWin: wd.length ? round(sum(wd) / wd.length, 1) : 0,
			avgLoss: ld.length ? round(sum(ld) / ld.length, 1) : 0,
			firstDate: records.length ? records[0].date : null,
			lastDate: records.length ? records[records.length - 1].date : null,
			sessions: 0,
			avgSessionGames: 0
		};
	}

	function groupBy(records, keyFn) {
		var m = {};
		records.forEach(function (b) {
			var k = keyFn(b);
			var g = m[k] || (m[k] = { key: k, battles: 0, wins: 0, netDelta: 0 });
			g.battles++;
			if (b.win) g.wins++;
			g.netDelta += b.delta;
		});
		return Object.keys(m).map(function (k) { var g = m[k]; g.winRate = pct(g.wins, g.battles); return g; });
	}

	function computePlaystyle(records) {
		// lineup churn: a repeat is a lineup sharing >=3 heroes with ANY of the 3 matches before it
		var LOOKBACK = 3, SHARED = 3;
		var evaluated = 0, fresh = 0;
		for (var i = 1; i < records.length; i++) {
			var cur = records[i].playedCodes;
			var repeat = false;
			for (var k = Math.max(0, i - LOOKBACK); k < i && !repeat; k++) {
				var prev = {};
				records[k].playedCodes.forEach(function (c) { prev[c] = 1; });
				var overlap = 0;
				cur.forEach(function (c) { if (prev[c]) overlap++; });
				if (overlap >= SHARED) repeat = true;
			}
			evaluated++;
			if (!repeat) fresh++;
		}
		// match length: 15 turns is the midpoint, and the curve flattens at the tails so a 60-turn
		// slog is not scored proportionally worse than a 30-turn one.
		var TURN_MID = 15, TURN_K = 8;
		var withTurns = records.filter(function (r) { return r.turns != null; });
		var tempoScore = withTurns.length
			? sum(withTurns.map(function (r) { return 100 / (1 + Math.exp((r.turns - TURN_MID) / TURN_K)); })) / withTurns.length
			: 0;
		var withInit = records.filter(function (r) { return r.initiative !== null; });
		var held = withInit.filter(function (r) { return r.initiative; }).length;
		return {
			flex: { value: pct(fresh, evaluated), n: evaluated, fresh: fresh },
			tempo: {
				value: round(tempoScore, 1), n: withTurns.length, midpoint: TURN_MID,
				avgTurns: withTurns.length ? round(sum(withTurns.map(function (r) { return r.turns; })) / withTurns.length, 1) : null
			},
			initiative: { value: pct(held, withInit.length), n: withInit.length, held: held }
		};
	}

	function computeRecent(records, n) {
		var slice = records.slice(-n);
		var w = slice.filter(function (r) { return r.win; }).length;
		return {
			n: slice.length,
			wins: w,
			losses: slice.length - w,
			winRate: pct(w, slice.length),
			net: sum(slice.map(function (r) { return r.delta; })),
			avgDelta: slice.length ? round(sum(slice.map(function (r) { return r.delta; })) / slice.length, 1) : 0,
			form: slice.map(function (r) { return r.win ? 1 : 0; }),
			seqs: slice.map(function (r) { return r.seq; })
		};
	}

	/* ---------- tags: real trends with real markers ----------
	   A win-rate tag compares a slice of games against the REST of the games (never against an average
	   that already contains the slice) with a two-proportion z-test. It only fires when the gap is at
	   least 5 points AND z >= 1.64 (~90% one-sided); the confidence word follows z (likely / clear /
	   strong). Style tags (lineup churn, match length, opening turn...) describe a measured habit, so
	   they carry the measured value and sample size instead. Every tag carries a `marker` — the numbers
	   it stands on — so the UI shows the evidence rather than asserting it. Keys and params are
	   unchanged, so the existing label/detail strings still resolve. */
	function zTest(w1, n1, w2, n2) {
		if (!n1 || !n2) return 0;
		var p = (w1 + w2) / (n1 + n2), se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
		return se ? (w1 / n1 - w2 / n2) / se : 0;
	}
	function confOf(z) { z = Math.abs(z); return z >= 2.58 ? 'strong' : z >= 1.96 ? 'clear' : z >= 1.64 ? 'likely' : null; }
	function buildTags(ctx) {
		var records = ctx.records, summary = ctx.summary, heroes = ctx.heroes, byBucket = ctx.byBucket,
			play = ctx.playstyle, sessions = ctx.sessions || [];
		var W = summary.winRate, N = records.length, totalW = summary.wins;
		var tags = [];
		var add = function (id, category, tone, impact, params, marker) {
			tags.push({ key: id, category: category, tone: tone, impact: clamp01(impact), params: params || {}, marker: marker || null });
		};
		/* slice-vs-rest; null unless it is a real, meaningful gap */
		var cmp = function (w1, n1, w2, n2, minN, ka, kb) {
			if (n1 < minN || n2 < minN) return null;
			var a = pct(w1, n1), b = pct(w2, n2), z = zTest(w1, n1, w2, n2), c = confOf(z);
			if (!c || Math.abs(a - b) < 5) return null;
			return { kind: 'versus', unit: '%', a: { k: ka, v: a, n: n1 }, b: { k: kb, v: b, n: n2 }, conf: c, z: round(z, 2), up: a > b, gap: round(a - b, 1) };
		};
		var vsRest = function (w1, n1, minN, ka, kb) { return cmp(w1, n1, totalW - w1, N - n1, minN, ka, kb); };
		var trait = function (v, n, unit, k) { return { kind: 'value', a: { k: k || 'tagm.you', v: v, n: n }, unit: unit || '%', conf: n >= 40 ? 'clear' : 'likely' }; };
		var strength = function (m) { return clamp01((Math.abs(m.z) - 1.64) / 2); };

		/* ---------- precomputes ---------- */
		var pairs = {}, elemGames = {};
		records.forEach(function (b) {
			var codes = b.playedCodes || [], seen = {};
			for (var i = 0; i < codes.length; i++) {
				var el = heroOf(codes[i]).element;
				if (el && !seen[el]) { seen[el] = 1; var e = elemGames[el] || (elemGames[el] = { games: 0, wins: 0 }); e.games++; if (b.win) e.wins++; }
				for (var j = i + 1; j < codes.length; j++) {
					var k = codes[i] < codes[j] ? codes[i] + '|' + codes[j] : codes[j] + '|' + codes[i];
					var p = pairs[k] || (pairs[k] = { a: codes[i], b: codes[j], games: 0, wins: 0 });
					p.games++; if (b.win) p.wins++;
				}
			}
		});
		var chances = 0, grudges = 0;
		for (var i = 1; i < records.length; i++) {
			if (records[i - 1].win) continue;
			var mvp = null;
			(records[i - 1].foeRows || []).forEach(function (r) { if (r.mvp && !mvp) mvp = r.code; });
			if (!mvp) continue;
			chances++;
			var pre = records[i].prebanRows || [];
			for (var j = 0; j < pre.length; j++) if (pre[j].code === mvp) { grudges++; break; }
		}
		var lengths = [], firstG = 0, firstW = 0, lastG = 0, lastW = 0, runs = 0, wentOn = 0, bailed = 0;
		sessions.forEach(function (s) {
			var g = s.games, n = g.length, i;
			lengths.push(n);
			if (n >= 12) {
				var half = Math.floor(n / 2);
				for (i = 0; i < n; i++) { if (i < half) { firstG++; if (g[i].win) firstW++; } else { lastG++; if (g[i].win) lastW++; } }
			}
			var run = 0;
			for (i = 0; i < n; i++) {
				if (!g[i].win) { run++; if (run === 3) { runs++; if (n - 1 - i >= 3) wentOn++; else bailed++; } } else run = 0;
			}
		});
		lengths.sort(function (a, b) { return a - b; });
		var median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0;

		/* ---------- trend: recent form vs everything before ---------- */
		if (N >= 40) {
			var recent = records.slice(-20), rw = recent.filter(function (b) { return b.win; }).length;
			var mm = vsRest(rw, 20, 20, 'tagm.recent', 'tagm.before');
			if (mm) add(mm.up ? 'HEATING UP' : 'COOLING OFF', 'trend', mm.up ? 'good' : 'bad', strength(mm), { pct: mm.a.v, before: mm.b.v, n: 20 }, mm);
		}

		/* ---------- playstyle ---------- */
		if (play.flex.n >= 12) {
			if (play.flex.value >= 60) add('FLEX', 'playstyle', 'good', (play.flex.value - 60) / 40, { pct: play.flex.value, n: play.flex.n }, trait(play.flex.value, play.flex.n, '%', 'tagm.fresh'));
			else if (play.flex.value <= 25) add('SPAMMER', 'playstyle', W <= 50 ? 'bad' : 'neutral', (25 - play.flex.value) / 25, { pct: play.flex.value, n: play.flex.n }, trait(play.flex.value, play.flex.n, '%', 'tagm.fresh'));
		}
		if (play.tempo.n >= 15) {
			if (play.tempo.value >= 62) add('CLEAVE', 'playstyle', 'good', (play.tempo.value - 62) / 38, { turns: play.tempo.avgTurns, n: play.tempo.n }, trait(play.tempo.avgTurns, play.tempo.n, 'turns', 'tagm.avgTurns'));
			else if (play.tempo.value <= 40) add('CONTROL', 'playstyle', 'neutral', (40 - play.tempo.value) / 40, { turns: play.tempo.avgTurns, n: play.tempo.n }, trait(play.tempo.avgTurns, play.tempo.n, 'turns', 'tagm.avgTurns'));
		}
		if (play.initiative.n >= 12) {
			if (play.initiative.value >= 60) add('RACIST', 'playstyle', 'good', (play.initiative.value - 60) / 40, { pct: play.initiative.value, n: play.initiative.n }, trait(play.initiative.value, play.initiative.n, '%', 'tagm.firstTurn'));
			else if (play.initiative.value <= 40) add('OUTSPED', 'playstyle', 'neutral', (40 - play.initiative.value) / 40, { pct: play.initiative.value, n: play.initiative.n }, trait(play.initiative.value, play.initiative.n, '%', 'tagm.firstTurn'));
		}
		var fpMe = records.filter(function (b) { return b.fp === 'me'; });
		var fpW = fpMe.filter(function (b) { return b.win; }).length;
		var fm = vsRest(fpW, fpMe.length, 8, 'tagm.fp', 'tagm.sp');
		if (fm) add(fm.up ? 'DRAFT KING' : 'COUNTER PICK', 'playstyle', 'good', strength(fm), { me: fm.a.v, op: fm.b.v }, fm);
		if (chances >= 8) {
			var grudge = pct(grudges, chances);
			if (grudge >= 25) add('VETO', 'playstyle', 'neutral', (grudge - 25) / 50, { pct: grudge, n: chances }, trait(grudge, chances, '%', 'tagm.grudge'));
		}

		/* ---------- session ---------- */
		var openN = byBucket[0].battles + byBucket[1].battles, openW = byBucket[0].wins + byBucket[1].wins;
		var om = vsRest(openW, openN, 12, 'tagm.opening', 'tagm.later');
		if (om) add(om.up ? 'HOT START' : 'COLD START', 'session', om.up ? 'good' : 'bad', strength(om), { open: om.a.v, overall: W, diff: Math.abs(om.gap) }, om);
		var hm = cmp(lastW, lastG, firstW, firstG, 20, 'tagm.late', 'tagm.early');
		if (hm) add(hm.up ? 'LATE GAME' : 'BURNOUT', 'session', hm.up ? 'good' : 'bad', strength(hm), { diff: Math.abs(hm.gap), n: firstG + lastG }, hm);
		var deep = byBucket[byBucket.length - 1];
		var dm = vsRest(deep.wins, deep.battles, 8, 'tagm.deep', 'tagm.earlier');
		if (dm && dm.up) add('STAMINA', 'session', 'good', strength(dm), { pct: dm.a.v, n: deep.battles }, dm);
		if (sessions.length >= 4) {
			if (median <= 8) add('QUICK SET', 'session', 'neutral', (8 - median) / 8, { n: median }, trait(median, sessions.length, 'games', 'tagm.median'));
			else if (median >= 20) add('ALL NIGHTER', 'session', 'neutral', (median - 20) / 20, { n: median }, trait(median, sessions.length, 'games', 'tagm.median'));
		}
		if (runs >= 4) {
			var on = pct(wentOn, runs), off = pct(bailed, runs);
			if (on >= 60) add('RAGEBAITED', 'session', 'bad', (on - 60) / 40, { pct: on, n: runs }, trait(on, runs, '%', 'tagm.played'));
			else if (off >= 60) add('STOP LOSS', 'session', 'good', (off - 60) / 40, { pct: off, n: runs }, trait(off, runs, '%', 'tagm.stopped'));
		}

		/* ---------- heroes: with the hero vs without it ---------- */
		var tested = heroes.filter(function (h) { return h.games >= 8 && N - h.games >= 8; }).map(function (h) {
			return { h: h, m: vsRest(h.wins, h.games, 8, 'tagm.with', 'tagm.without') };
		}).filter(function (x) { return x.m; });
		var ups = tested.filter(function (x) { return x.m.up; }).sort(function (a, b) { return b.m.z - a.m.z; });
		var downs = tested.filter(function (x) { return !x.m.up; }).sort(function (a, b) { return a.m.z - b.m.z; });
		if (ups.length) { var bh = ups[0]; add('SIGNATURE', 'heroes', 'good', strength(bh.m), { hero: bh.h.name, pct: bh.m.a.v, games: bh.h.games, diff: bh.m.gap, heroes: [{ code: bh.h.code, name: bh.h.name }] }, bh.m); }
		if (downs.length) { var wh = downs[0]; add('BAIT PICK', 'heroes', 'bad', strength(wh.m), { hero: wh.h.name, pct: wh.m.a.v, games: wh.h.games, diff: Math.abs(wh.m.gap), heroes: [{ code: wh.h.code, name: wh.h.name }] }, wh.m); }
		var mvpQ = heroes.filter(function (h) { return h.games >= 10; }).sort(function (a, b) { return b.mvpRate - a.mvpRate; });
		if (mvpQ.length && mvpQ[0].mvpRate >= 25) add('CARRY', 'heroes', 'good', (mvpQ[0].mvpRate - 25) / 40, { hero: mvpQ[0].name, pct: mvpQ[0].mvpRate, games: mvpQ[0].games, heroes: [{ code: mvpQ[0].code, name: mvpQ[0].name }] }, trait(mvpQ[0].mvpRate, mvpQ[0].games, '%', 'tagm.mvp'));
		var bestPair = null;
		Object.keys(pairs).forEach(function (k) {
			var p = pairs[k], m = vsRest(p.wins, p.games, 6, 'tagm.together', 'tagm.without');
			if (m && m.up && (!bestPair || m.z > bestPair.m.z)) bestPair = { p: p, m: m };
		});
		if (bestPair) {
			var pa = heroOf(bestPair.p.a).name, pb = heroOf(bestPair.p.b).name;
			add('SYNERGY', 'heroes', 'good', strength(bestPair.m), { a: pa, b: pb, pct: bestPair.m.a.v, games: bestPair.p.games, heroes: [{ code: bestPair.p.a, name: pa }, { code: bestPair.p.b, name: pb }] }, bestPair.m);
		}
		var bestEl = null;
		Object.keys(elemGames).forEach(function (k) {
			var e = elemGames[k], m = vsRest(e.wins, e.games, 15, 'tagm.with', 'tagm.without');
			if (m && (!bestEl || Math.abs(m.z) > Math.abs(bestEl.m.z))) bestEl = { k: k, m: m };
		});
		if (bestEl) add('ELEMENT EDGE', 'heroes', bestEl.m.up ? 'good' : 'bad', strength(bestEl.m), { elem: bestEl.k, pct: bestEl.m.a.v, n: bestEl.m.a.n, diff: bestEl.m.gap }, bestEl.m);
		var fpCount = {};
		records.forEach(function (b) { if (b.fpCode) fpCount[b.fpCode] = (fpCount[b.fpCode] || 0) + 1; });
		var topFp = null;
		Object.keys(fpCount).forEach(function (k) { if (!topFp || fpCount[k] > fpCount[topFp]) topFp = k; });
		if (topFp && fpCount[topFp] >= 6) add('OPENING PICK', 'heroes', 'neutral', 0.3, { hero: heroOf(topFp).name, games: fpCount[topFp], heroes: [{ code: topFp, name: heroOf(topFp).name }] }, trait(pct(fpCount[topFp], fpMe.length || 1), fpCount[topFp], '%', 'tagm.firstPicked'));

		var order = { good: 0, neutral: 1, bad: 2 };
		return tags.sort(function (a, b) { return (order[a.tone] - order[b.tone]) || (b.impact - a.impact); });
	}

	function computeView(records, key, label, gapMinutes) {
		var summary = summarize(records);
		var GAP = gapMinutes * 60000;

		// sessions
		var sessions = [], cur = null;
		records.forEach(function (b) {
			if (!cur || b.t - cur.endTs > GAP) { cur = { i: sessions.length + 1, startTs: b.t, endTs: b.t, games: [], heroMap: {} }; sessions.push(cur); }
			cur.endTs = b.t;
			cur.games.push({ seq: b.seq, t: b.t, win: b.win, delta: b.delta, turns: b.turns, mvp: b.mvp, played: b.played, seconds: b.seconds, score: b.score });
			(b.playedCodes || []).forEach(function (code) {
				var e = cur.heroMap[code] || (cur.heroMap[code] = { games: 0, wins: 0 });
				e.games++; if (b.win) e.wins++;
			});
		});
		sessions.forEach(function (s) {
			s.battles = s.games.length;
			s.wins = s.games.filter(function (g) { return g.win; }).length;
			s.losses = s.battles - s.wins;
			s.winRate = pct(s.wins, s.battles);
			s.netDelta = s.games.reduce(function (a, g) { return a + g.delta; }, 0);
			s.start = s.games[0].t;
			s.end = s.games[s.games.length - 1].t;
			s.startScore = s.games[0].score - s.games[0].delta;
			s.endScore = s.games[s.games.length - 1].score;
			s.durationMin = Math.round((s.endTs - s.startTs) / 60000);
			s.heroes = Object.keys(s.heroMap).map(function (k) {
				var e = s.heroMap[k];
				return { code: k, name: heroOf(k).name, portrait: heroPortrait(k), games: e.games, wins: e.wins, losses: e.games - e.wins, winRate: pct(e.wins, e.games) };
			}).sort(function (a, b) { return b.games - a.games || b.winRate - a.winRate; });
			delete s.heroMap;
		});
		summary.sessions = sessions.length;
		summary.avgSessionGames = sessions.length ? round(records.length / sessions.length, 1) : 0;

		var curLen = 0, curWin = null, longestWin = 0, longestLoss = 0;
		records.forEach(function (b) {
			if (curWin === b.win) curLen++; else { curWin = b.win; curLen = 1; }
			if (b.win) longestWin = Math.max(longestWin, curLen); else longestLoss = Math.max(longestLoss, curLen);
		});
		var streaks = { longestWin: longestWin, longestLoss: longestLoss, current: { win: curWin === true, length: curLen } };

		// buckets + positions
		var byBucket = BUCKETS.map(function (bk) {
			var battles = 0, wins = 0, netDelta = 0;
			sessions.forEach(function (s) {
				s.games.forEach(function (g, idx) { if (!bk.test(idx + 1)) return; battles++; if (g.win) wins++; netDelta += g.delta; });
			});
			return { label: bk.label, battles: battles, wins: wins, netDelta: netDelta, winRate: pct(wins, battles) };
		});
		var posMap = {};
		sessions.forEach(function (s) {
			s.games.forEach(function (g, idx) {
				var p = idx + 1;
				var t = posMap[p] || (posMap[p] = { pos: p, battles: 0, wins: 0, netDelta: 0 });
				t.battles++; if (g.win) t.wins++; t.netDelta += g.delta;
			});
		});
		var byPosition = Object.keys(posMap).map(function (k) { var t = posMap[k]; t.winRate = pct(t.wins, t.battles); return t; }).sort(function (a, b) { return a.pos - b.pos; });

		// heroes — enriched from the packed team info (damage, healing, kills, CR, sets, artifacts)
		var heroMap = {}, oppMap = {}, prebanMap = {};
		var slotAgg = [1, 2, 3, 4, 5].map(function (s) { return { slot: s, games: 0, wins: 0, losses: 0, banned: 0, bannedWon: 0, bannedLost: 0, played: 0, dmg: 0, taken: 0, recovery: 0, crSum: 0, crN: 0 }; });
		var fpMe = { games: 0, wins: 0 }, fpOpp = { games: 0, wins: 0 };

		records.forEach(function (b) {
			(b.myRows || []).forEach(function (r) {
				var a = heroMap[r.code] || (heroMap[r.code] = blankHero(r.code));
				var sa = (r.slot >= 1 && r.slot <= 5) ? slotAgg[r.slot - 1] : null;
				if (sa) {
					sa.games++;
					if (b.win) sa.wins++; else sa.losses++;
					if (r.banned) { sa.banned++; if (b.win) sa.bannedWon++; else sa.bannedLost++; }
					else {
						sa.played++;
						sa.dmg += r.damage; sa.taken += r.taken; sa.recovery += r.recovery;
						if (r.cr != null) { sa.crSum += r.cr; sa.crN++; }
					}
				}
				if (r.banned) { a.bannedOut++; return; }   // banned out carries no performance line
				a.games++;
				if (b.win) a.wins++;
				a.netDelta += b.delta;
				if (b.fp === 'me') { a.firstPickGames++; if (b.win) a.firstPickWins++; }
				else { a.secondPickGames++; if (b.win) a.secondPickWins++; }
				if (b.mvpCode === r.code) a.mvp++;
				a.dmgSum += r.damage; a.takenSum += r.taken; a.recSum += r.recovery;
				a.killSum += r.kills; a.respSum += r.respawn; a.mvpPtSum += r.mvpPoint;
				if (r.cr != null) { a.crSum += r.cr; a.crN++; }
				if (r.position >= 1 && r.position <= 4) a.posCounts[r.position]++;
				r.sets.forEach(function (sc) { a.sets[sc] = (a.sets[sc] || 0) + 1; });
				if (r.artifact) a.artifacts[r.artifact] = (a.artifacts[r.artifact] || 0) + 1;
				/* who else was in this lineup — the ban slot is excluded from playedCodes, so a hero
				   banned out never counts as having been picked alongside */
				b.playedCodes.forEach(function (c) {
					if (c === r.code) return;
					var cp = a.comp[c] || (a.comp[c] = { games: 0, wins: 0 });
					cp.games++; if (b.win) cp.wins++;
				});
				if (r.slot >= 1 && r.slot <= 5) {
					var hs = a.slots[r.slot - 1];
					hs.games++; if (b.win) hs.wins++; else hs.losses++;
				}
			});
			b.oppCodes.forEach(function (code) {
				var a = oppMap[code] || (oppMap[code] = blankHero(code));
				a.games++; if (!b.win) a.wins++;
			});
			b.prebans.forEach(function (nm) {
				var key = codeByName(nm);
				var a = prebanMap[key] || (prebanMap[key] = blankHero(key));
				a.games++; if (b.win) a.wins++;
			});
			if (b.fp === 'me') { fpMe.games++; if (b.win) fpMe.wins++; }
			else { fpOpp.games++; if (b.win) fpOpp.wins++; }
		});
		var heroes = finishHeroes(toMap(heroMap), records.length).sort(function (a, b) { return b.games - a.games || b.winRate - a.winRate; });
		var oppHeroes = finishHeroes(toMap(oppMap), records.length).sort(function (a, b) { return b.games - a.games || a.winRate - b.winRate; });
		var prebans = finishHeroes(toMap(prebanMap), records.length).sort(function (a, b) { return b.games - a.games; });

		// our draft slots (1-2-2-2-2-1): every match fills all five; the banned slot keeps its order
		var pickSlots = slotAgg.map(function (s) {
			return {
				slot: s.slot, games: s.games, wins: s.wins, losses: s.losses, played: s.played, banned: s.banned,
				// played-only split, so a stack of [won, lost, banned] sums to games exactly
				playedWins: s.wins - s.bannedWon, playedLosses: s.losses - s.bannedLost,
				winRate: pct(s.wins, s.games),
				avgDamage: s.played ? Math.round(s.dmg / s.played) : 0,
				avgDamageTaken: s.played ? Math.round(s.taken / s.played) : 0,
				avgRecovery: s.played ? Math.round(s.recovery / s.played) : 0,
				avgCR: s.crN ? round(s.crSum / s.crN, 1) : null,
				globalFP: GLOBAL_FP[s.slot], globalSP: GLOBAL_SP[s.slot]
			};
		});
		var firstPickAdvantage = {
			me: { games: fpMe.games, wins: fpMe.wins, winRate: pct(fpMe.wins, fpMe.games) },
			opp: { games: fpOpp.games, wins: fpOpp.wins, winRate: pct(fpOpp.wins, fpOpp.games) }
		};

		var byHour = groupBy(records, function (b) { return ('0' + new Date(b.t).getHours()).slice(-2); }).sort(function (a, b) { return a.key < b.key ? -1 : 1; });
		var byWeekday = groupBy(records, function (b) { return String(new Date(b.t).getDay()); }).sort(function (a, b) { return a.key < b.key ? -1 : 1; });
		var byDay = groupBy(records, function (b) { return String(b.date).slice(0, 10); }).sort(function (a, b) { return a.key < b.key ? -1 : 1; });

		var playstyle = computePlaystyle(records);
		var recent = computeRecent(records, 20);
		var journey = records.map(function (r) { return { t: r.t, score: r.score, rank: r.rank, win: r.win }; });
		var tags = buildTags({ records: records, summary: summary, heroes: heroes, byBucket: byBucket, sessions: sessions, playstyle: playstyle });

		return {
			key: key, label: label, summary: summary, streaks: streaks, series: records, sessions: sessions,
			byBucket: byBucket, byPosition: byPosition, byDay: byDay, byHour: byHour, byWeekday: byWeekday,
			heroes: heroes, oppHeroes: oppHeroes, prebans: prebans,
			pickSlots: pickSlots, firstPickAdvantage: firstPickAdvantage,
			playstyle: playstyle, recent: recent, journey: journey, tags: tags
		};
	}

	function build(rawBattles, opts) {
		opts = opts || {};
		var gapMinutes = opts.gapMinutes || 60;
		var records = (rawBattles || [])
			.filter(function (b) { return b && b.battle_seq != null && b.winScore != null && b.battleCompletedate; })
			.map(normalize)
			.filter(function (b) { return !isNaN(b.t); })
			.sort(function (a, b) { return a.t - b.t; });

		var lastTs = {};
		records.forEach(function (b) { lastTs[b.season] = b.t; });
		var seasons = Object.keys(lastTs).sort(function (a, b) { return lastTs[b] - lastTs[a]; });

		var views = [{ key: 'all', label: 'All seasons', series: records }];
		seasons.forEach(function (s) { views.push({ key: s, label: s, series: records.filter(function (b) { return b.season === s; }) }); });
		views = views.map(function (v) {
			var computed = computeView(v.series, v.key, v.label, gapMinutes);
			computed.series = v.series;
			return computed;
		}).filter(function (v) { return v.summary.battles > 0; });

		var first = records[0] || {};
		var last = records[records.length - 1] || {};
		return {
			meta: {
				nick: first.nick != null ? String(first.nick) : null,
				world: first.world || null,
				seasons: seasons,
				generatedAt: new Date().toISOString(),
				gapMinutes: gapMinutes,
				battleCount: records.length,
				latestGrade: last.grade || null,
				latestRank: last.rank || null
			},
			views: views
		};
	}

	window.E7Aggregate = {
		build: build, rankKey: rankKey, emblemUrl: emblemUrl,
		heroPortrait: heroPortrait, setIcon: setIcon, artifactIcon: artifactIcon,
		setName: setName, artifactOf: artifactOf
	};
})();
