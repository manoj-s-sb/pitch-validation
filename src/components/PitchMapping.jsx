import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'lucide-react';
import {
  parsePitchBalls,
  parseScoringStats,
  getLineLabel,
  getLengthLabel,
  LENGTH_BANDS,
  PITCH_PARAMS,
} from '../utils/pitch';
import GAME_TARGETS from '../../gamePitchTargets.json';

// ===== Game pitch targets (gamePitchTargets.json) =====
const normKey = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// CSV game name -> top-level key in gamePitchTargets.json (null if this game has no targets).
function resolveGameKey(gameName) {
  if (!gameName) return null;
  const nk = normKey(gameName);
  for (const k of Object.keys(GAME_TARGETS)) {
    if (k === 'config') continue;
    if (normKey(k) === nk) return k;
  }
  return null;
}

// Fuzzy match between two normalized names (exact -> prefix -> contains).
function nameMatch(a, b) {
  return a === b || a.startsWith(b) || b.startsWith(a) || a.includes(b) || b.includes(a);
}

// A game's target map ("gates" for paired games, "targets" otherwise).
function gameMap(game) {
  return game.gates || game.targets || {};
}

// Match a single CSV value ("thirdMan", "deepCover") to a JSON target key.
function lookupGate(map, value) {
  const nv = normKey(value);
  if (!nv) return null;
  const entries = Object.entries(map);
  for (const [k, pt] of entries) if (normKey(k) === nv) return { name: k, ...pt };
  for (const [k, pt] of entries) {
    const nk = normKey(k);
    if (nk.startsWith(nv) || nv.startsWith(nk)) return { name: k, ...pt };
  }
  for (const [k, pt] of entries) {
    const nk = normKey(k);
    if (nk.includes(nv) || nv.includes(nk)) return { name: k, ...pt };
  }
  return null;
}

// Match a "A+B" paired gate key against two CSV values in EITHER order.
function lookupPair(map, a, b) {
  const na = normKey(a);
  const nb = normKey(b);
  if (!na || !nb) return null;
  const entries = Object.entries(map).filter(([k]) => k.includes('+'));
  // exact (either order)
  for (const [k, pt] of entries) {
    const [p0, p1] = k.split('+').map(normKey);
    if ((p0 === na && p1 === nb) || (p0 === nb && p1 === na)) return { name: k, ...pt };
  }
  // fuzzy (either order)
  for (const [k, pt] of entries) {
    const [p0, p1] = k.split('+').map(normKey);
    if ((nameMatch(p0, na) && nameMatch(p1, nb)) || (nameMatch(p0, nb) && nameMatch(p1, na))) {
      return { name: k, ...pt };
    }
  }
  return null;
}

// Columns that name a CALLED target gate/zone, which differ per game:
//   battingGates -> "Gate 1", "Gate 2" (paired)  [older: "Leg Gate"/"Off Gate"]
//   battingAroundTheWorld -> "Called Zone"
//   battingDartboard -> "Called Target"
// "Hit Gate" is the RESULT (which gate was hit), not the called target — excluded.
function getGateColumns(colIdx) {
  return Object.entries(colIdx).filter(([name]) => {
    const n = name.trim().toLowerCase();
    if (n === 'hit gate') return false;
    return (
      /^gate\s*\d+$/.test(n) || // Gate 1, Gate 2
      n === 'leg gate' ||
      n === 'off gate' ||
      n === 'called zone' ||
      n === 'called target'
    );
  });
}

// "point+midOff" -> "Point + Mid Off"
function formatGateName(name) {
  return String(name)
    .split('+')
    .map((p) => titleCaseChallenge(p))
    .join(' + ');
}

// Resolve a ball's target marker(s) from the game JSON (empty if none).
// When the session report supplied the ball's real target, that position wins: it is
// mirrored for left-handers and right for balls bowled before the current JSON.
function ballGateTargets(ball, gameKey, gateCols, ballTargets) {
  const found = findGateTargets(ball, gameKey, gateCols);
  const real = ballTargets?.[ball.index];
  if (!real || real.x === null || real.y === null) return found;
  return found.map((t) => ({ ...t, x: real.x, y: real.y }));
}

function findGateTargets(ball, gameKey, gateCols) {
  if (!gameKey) return [];
  const game = GAME_TARGETS[gameKey];
  const map = gameMap(game);
  const vals = gateCols.map(([name, i]) => ({ name, val: String(ball.row[i] ?? '').trim() })).filter((c) => c.val);
  if (vals.length === 0) return [];

  // Paired games (batting gates): combine the two gate values into one target.
  if (game.paired && vals.length >= 2) {
    const g = lookupPair(map, vals[0].val, vals[1].val);
    if (g) return [{ label: 'Gate', short: 'G', gate: g.name, x: g.x, y: g.y }];
    return [];
  }

  // Single-target games: one marker per gate column value.
  const out = [];
  vals.forEach((c) => {
    const g = lookupGate(map, c.val);
    if (g) out.push({ label: c.name, short: 'T', gate: g.name, x: g.x, y: g.y });
  });
  return out;
}

// Default selectable bounds (per the main app; lane API would override per speed).
const PITCH_BOUNDS = { xStart: 10, xEnd: 290, yStart: 8, yEnd: 80 };

// Clamp a marker's render position so its body stays inside the box (main-app parity).
// Returns { left, top } in percent. Buffers: 9% half-width, 5% half-height.
function constrainMarker(x, y) {
  const left = PITCH_BOUNDS.xStart / 3;
  const width = (PITCH_BOUNDS.xEnd - PITCH_BOUNDS.xStart) / 3;
  const top = PITCH_BOUNDS.yStart;
  const height = PITCH_BOUNDS.yEnd - PITCH_BOUNDS.yStart;
  const cx = Math.min(Math.max(x / 3, left + 9), left + width - 9);
  const cy = Math.min(Math.max(y, top + 5), top + height - 5);
  return { left: cx, top: cy };
}

function showCopyToast(msg) {
  const existing = document.querySelector('.copy-toast-global');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'copy-toast-global';
  toast.textContent = msg;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 1500);
}

// Case-insensitive column lookup (CSV header is "inSwing", "deviation", etc.)
function findCol(colIdx, ...names) {
  const lower = {};
  Object.keys(colIdx).forEach((k) => {
    lower[k.toLowerCase()] = colIdx[k];
  });
  for (const n of names) {
    if (lower[n.toLowerCase()] !== undefined) return lower[n.toLowerCase()];
  }
  return undefined;
}

// Column has at least one non-empty value across the balls (0 counts as a value).
function colHasValues(balls, idx) {
  if (idx === undefined) return false;
  return balls.some((b) => b.row[idx] !== undefined && String(b.row[idx]).trim() !== '');
}

// Format a swing/deviation value with its direction. +ve In / Off Spin, -ve Out / Leg Spin.
function swingText(raw, kind) {
  if (raw === undefined || String(raw).trim() === '') return '-';
  const n = parseFloat(raw);
  if (isNaN(n)) return String(raw);
  if (n === 0) return '0';
  const dir = kind === 'inswing' ? (n > 0 ? 'In' : 'Out') : n > 0 ? 'Off' : 'Leg';
  return `${n > 0 ? '+' : ''}${n} ${dir}`;
}

function swingColor(raw) {
  const n = parseFloat(raw);
  if (isNaN(n) || n === 0) return 'var(--text)';
  return n > 0 ? '#2563eb' : '#dc2626';
}

// Colour a run value: boundaries stand out, dot balls muted.
function runColor(runs) {
  if (runs === 6) return '#7c3aed';
  if (runs === 4) return '#2563eb';
  if (runs === 0) return 'var(--text-dim)';
  return '#16a34a';
}

function RunBadge({ runs, out }) {
  if (out) {
    return <span className="run-badge wicket">W</span>;
  }
  if (runs === null || runs === undefined) return null;
  return (
    <span className="run-badge" style={{ color: runColor(runs), borderColor: runColor(runs) }}>
      {runs}
    </span>
  );
}

function Scoreboard({ summary, fallbackBalls }) {
  // No scoring_stats.csv for this session — show balls count only (from stats.csv).
  if (!summary) {
    if (!fallbackBalls) return null;
    const overs = `${Math.floor(fallbackBalls / 6)}.${fallbackBalls % 6}`;
    return (
      <div className="scoreboard scoreboard-fallback">
        <div className="scoreboard-main">
          <div className="scoreboard-score">
            —<span className="scoreboard-slash">/</span>—
          </div>
          <div className="scoreboard-overs">{overs} ov</div>
        </div>
        <div className="scoreboard-chips">
          <div className="score-chip">
            <span className="score-chip-val">{fallbackBalls}</span>
            <span className="score-chip-lbl">Balls</span>
          </div>
          <div className="score-chip" style={{ alignItems: 'center' }}>
            <span className="score-chip-lbl" style={{ textTransform: 'none', fontSize: 11 }}>
              No scoring_stats.csv
            </span>
          </div>
        </div>
      </div>
    );
  }
  const { balls, totalRuns, wickets, fours, sixes, dots, runRate } = summary;
  const overs = `${Math.floor(balls / 6)}.${balls % 6}`;
  return (
    <div className="scoreboard">
      <div className="scoreboard-main">
        <div className="scoreboard-score">
          {totalRuns}
          <span className="scoreboard-slash">/</span>
          {wickets}
        </div>
        <div className="scoreboard-overs">{overs} ov</div>
      </div>
      <div className="scoreboard-chips">
        <div className="score-chip">
          <span className="score-chip-val">{balls}</span>
          <span className="score-chip-lbl">Balls</span>
        </div>
        <div className="score-chip">
          <span className="score-chip-val">{runRate.toFixed(1)}</span>
          <span className="score-chip-lbl">Run Rate</span>
        </div>
        <div className="score-chip">
          <span className="score-chip-val" style={{ color: '#2563eb' }}>
            {fours}
          </span>
          <span className="score-chip-lbl">Fours</span>
        </div>
        <div className="score-chip">
          <span className="score-chip-val" style={{ color: '#7c3aed' }}>
            {sixes}
          </span>
          <span className="score-chip-lbl">Sixes</span>
        </div>
        <div className="score-chip">
          <span className="score-chip-val">{dots}</span>
          <span className="score-chip-lbl">Dots</span>
        </div>
      </div>
    </div>
  );
}

function BallOutcome({ entry }) {
  if (!entry) return null;
  const outLabel = entry.out ? entry.dismissal || 'Wicket' : 'Not Out';
  return (
    <div className="pitch-detail-section">
      <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#16a34a', display: 'inline-block' }} />{' '}
        Ball Outcome
      </h4>
      <div className="pitch-info-grid">
        <div className="pitch-info-card">
          <div className="label">Runs</div>
          <div className="value" style={{ color: entry.out ? '#dc2626' : runColor(entry.runs ?? 0), fontSize: 20 }}>
            {entry.out ? 'OUT' : (entry.runs ?? '-')}
          </div>
        </div>
        <div className="pitch-info-card">
          <div className="label">Result</div>
          <div className="value" style={{ fontSize: 14, color: entry.out ? '#dc2626' : 'var(--text)' }}>
            {outLabel}
          </div>
        </div>
        {entry.direction && (
          <div className="pitch-info-card">
            <div className="label">Direction</div>
            <div className="value" style={{ fontSize: 13 }}>
              {entry.direction}
            </div>
          </div>
        )}
        {entry.fielder && (
          <div className="pitch-info-card">
            <div className="label">Fielder</div>
            <div className="value" style={{ fontSize: 13 }}>
              {entry.fielder}
            </div>
          </div>
        )}
        {entry.travel && (
          <div className="pitch-info-card">
            <div className="label">Travel</div>
            <div className="value" style={{ fontSize: 14 }}>
              {entry.travel} <span style={{ fontSize: 11, fontWeight: 400 }}>m</span>
            </div>
          </div>
        )}
        {entry.maxHeight && (
          <div className="pitch-info-card">
            <div className="label">Max Height</div>
            <div className="value" style={{ fontSize: 14 }}>
              {entry.maxHeight} <span style={{ fontSize: 11, fontWeight: 400 }}>m</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// "softHandsSemicircle" -> "Soft Hands Semicircle"
function titleCaseChallenge(name) {
  if (!name) return '';
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function diffColor(d) {
  switch ((d || '').toLowerCase()) {
    case 'easy':
      return '#16a34a';
    case 'medium':
      return '#d97706';
    case 'hard':
      return '#dc2626';
    default:
      return 'var(--text-dim)';
  }
}

// The game block is anchored by either a "Challenge" or a "Game" column.
function findGameAnchor(colIdx) {
  const c = findCol(colIdx, 'Challenge');
  if (c !== undefined) return c;
  return findCol(colIdx, 'Game');
}

// Session-level game summary. Metrics differ per game, so chips are built only
// from whichever known summary columns this CSV actually has.
function getChallengeInfo(balls, colIdx) {
  const anchor = findGameAnchor(colIdx);
  if (anchor === undefined) return null;

  const firstVal = (col) => {
    if (col === undefined) return '';
    for (const b of balls) {
      const v = String(b.row[col] ?? '').trim();
      if (v) return v;
    }
    return '';
  };
  const lastVal = (col) => {
    if (col === undefined) return null;
    let r = null;
    balls.forEach((b) => {
      const v = String(b.row[col] ?? '').trim();
      if (v !== '') r = v;
    });
    return r;
  };
  const maxVal = (col) => {
    if (col === undefined) return null;
    let r = null;
    balls.forEach((b) => {
      const v = parseFloat(b.row[col]);
      if (!isNaN(v)) r = r == null ? v : Math.max(r, v);
    });
    return r;
  };
  const sumVal = (col) => {
    if (col === undefined) return null;
    let r = 0;
    let any = false;
    balls.forEach((b) => {
      const v = parseFloat(b.row[col]);
      if (!isNaN(v)) {
        r += v;
        any = true;
      }
    });
    return any ? r : null;
  };

  const name = firstVal(anchor);
  if (!name) return null;
  const difficulty = firstVal(findCol(colIdx, 'Difficulty'));
  const over = firstVal(findCol(colIdx, 'Over'));

  // Build summary chips from whatever metric columns exist for this game.
  const chips = [];
  const runPts = findCol(colIdx, 'Running Points');
  const pts = findCol(colIdx, 'Points');
  if (runPts !== undefined) chips.push({ val: maxVal(runPts), label: 'Points' });
  else if (pts !== undefined) chips.push({ val: sumVal(pts), label: 'Points' });

  const streak = findCol(colIdx, 'Streak');
  if (streak !== undefined) chips.push({ val: maxVal(streak), label: 'Best Streak' });

  const acc = findCol(colIdx, 'Accuracy %');
  if (acc !== undefined) {
    const a = lastVal(acc);
    if (a != null) chips.push({ val: `${a}%`, label: 'Accuracy' });
  }
  const runTotal = findCol(colIdx, 'Running Total (m)');
  if (runTotal !== undefined) {
    const v = lastVal(runTotal);
    if (v != null) chips.push({ val: `${v} m`, label: 'Total' });
  }
  const distRem = findCol(colIdx, 'Distance Remaining (m)');
  if (distRem !== undefined) {
    const v = lastVal(distRem);
    if (v != null) chips.push({ val: `${v} m`, label: 'Remaining' });
  }
  const target = findCol(colIdx, 'Target Reached');
  if (target !== undefined) {
    const v = lastVal(target);
    if (v != null) chips.push({ val: v, label: 'Target' });
  }

  return { name, difficulty, over, chips: chips.filter((c) => c.val != null && c.val !== '') };
}

function ChallengeBanner({ info }) {
  if (!info) return null;
  return (
    <div className="challenge-banner">
      <div className="challenge-banner-head">
        <div className="challenge-name">{titleCaseChallenge(info.name)}</div>
        {info.difficulty && (
          <span className="challenge-diff" style={{ background: diffColor(info.difficulty) }}>
            {info.difficulty}
          </span>
        )}
        {info.over && <span className="challenge-over">Over {info.over}</span>}
      </div>
      {info.chips.length > 0 && (
        <div className="challenge-stats">
          {info.chips.map((c, i) => (
            <div className="cstat" key={i}>
              <span className="cstat-val">{c.val}</span>
              <span className="cstat-lbl">{c.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Columns shown in the banner / handled specially — not repeated as plain cards.
const CHALLENGE_SKIP = new Set(['challenge', 'game', 'difficulty', 'hype message', 'target reached']);

// Format a game cell value: Yes/No colored, camelCase zones title-cased, numbers trimmed.
function formatGameValue(name, raw) {
  const v = raw.trim();
  if (v === '') return { text: '', color: 'var(--text)' };
  const low = v.toLowerCase();
  if (low === 'yes') return { text: 'Yes', color: '#16a34a' };
  if (low === 'no') return { text: 'No', color: '#dc2626' };
  // Points: highlight a positive score
  if (/^points$/i.test(name) && !isNaN(parseFloat(v))) {
    return { text: v, color: parseFloat(v) > 0 ? '#16a34a' : 'var(--text-dim)' };
  }
  // camelCase identifiers like "midWicket", "thirdMan" -> "Mid Wicket"
  if (/^[a-z]+[A-Z]/.test(v)) return { text: titleCaseChallenge(v), color: 'var(--text)' };
  return { text: v, color: 'var(--text)' };
}

// Per-ball challenge outcome — renders whatever game-block columns this CSV has.
// The game block is every column from "Challenge" to the end of the row, which
// differs per game (zones, arc flags, bearings, etc.), so we render it generically.
function ChallengeBallDetail({ ball, colIdx }) {
  const anchor = findGameAnchor(colIdx);
  if (anchor === undefined || !String(ball.row[anchor] ?? '').trim()) return null;

  // All columns at or after the anchor (Challenge/Game), in CSV order.
  const gameCols = Object.entries(colIdx)
    .filter(([, i]) => i >= anchor)
    .sort((a, b) => a[1] - b[1]);

  const hypeIdx = findCol(colIdx, 'Hype Message');
  const hype = hypeIdx !== undefined ? String(ball.row[hypeIdx] ?? '').trim() : '';

  const targetIdx = findCol(colIdx, 'Target Reached');
  const target = targetIdx !== undefined ? String(ball.row[targetIdx] ?? '').trim() : '';
  const targetHit = target.toLowerCase() === 'yes';

  const cards = gameCols
    .filter(([name]) => !CHALLENGE_SKIP.has(name.toLowerCase()))
    .map(([name, i]) => ({ name, val: formatGameValue(name, String(ball.row[i] ?? '')) }))
    .filter((c) => c.val.text !== '');

  if (cards.length === 0 && !hype && target === '') return null;

  return (
    <div className="pitch-detail-section">
      <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: '#d97706', display: 'inline-block' }} />{' '}
        Challenge
      </h4>
      {target !== '' && (
        <div className={`target-badge ${targetHit ? 'reached' : 'missed'}`}>
          {targetHit ? '✓ Target Reached' : '✗ Target Not Reached'}
        </div>
      )}
      <div className="pitch-info-grid">
        {cards.map((c) => (
          <div className="pitch-info-card" key={c.name}>
            <div className="label">{c.name}</div>
            <div
              className="value"
              style={{ fontSize: /^points$/i.test(c.name) ? 18 : 14, color: c.val.color }}
            >
              {c.val.text}
            </div>
          </div>
        ))}
      </div>
      {hype !== '' && <div className="challenge-hype">{hype}</div>}
    </div>
  );
}

// initialIndex: open on this row of stats.csv instead of on "All".
// ballTargets: { [row]: { speed, x, y } } — what the machine was really told for each ball.
// stats.csv only holds the session-wide setting, so the session report passes these in.
export default function PitchMapping({ csvText, scoringCsvText, initialIndex = null, ballTargets = null }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showAll, setShowAll] = useState(true);
  const [pitchData, setPitchData] = useState({ balls: [], colIdx: {} });
  const [scoring, setScoring] = useState({ byBall: {}, summary: null });
  const [pitchingMode, setPitchingMode] = useState(false);

  useEffect(() => {
    const data = parsePitchBalls(csvText);
    if (ballTargets) {
      data.balls = data.balls.map((ball) => {
        const target = ballTargets[ball.index];
        if (!target) return ball;
        return { ...ball, x: target.x ?? NaN, y: target.y ?? NaN, speed: target.speed ?? '-' };
      });
    }
    setPitchData(data);
    const opensOnBall = initialIndex !== null && initialIndex < data.balls.length;
    setSelectedIndex(opensOnBall ? initialIndex : 0);
    setShowAll(!opensOnBall);
  }, [csvText, initialIndex, ballTargets]);

  useEffect(() => {
    // Prefer a dedicated scoring_stats.csv; otherwise read scoring embedded in stats.csv.
    let s = parseScoringStats(scoringCsvText);
    if (!s.summary) {
      const fromStats = parseScoringStats(csvText);
      if (fromStats.summary) s = fromStats;
    }
    setScoring(s);
  }, [scoringCsvText, csvText]);

  const { balls, colIdx } = pitchData;

  // Does this game have pitch targets in gamePitchTargets.json?
  const anchorCol = findGameAnchor(colIdx);
  let gameName = '';
  if (anchorCol !== undefined) {
    for (const b of balls) {
      const v = String(b.row[anchorCol] ?? '').trim();
      if (v) {
        gameName = v;
        break;
      }
    }
  }
  const gameKey = resolveGameKey(gameName);
  const hasPitchTargets = !!gameKey;
  const gateCols = hasPitchTargets ? getGateColumns(colIdx) : [];

  // When a game with targets loads, turn pitching mode on automatically.
  useEffect(() => {
    setPitchingMode(hasPitchTargets);
  }, [hasPitchTargets, csvText]);

  // --- DEBUG: pitch-target resolution (remove once working) ---
  useEffect(() => {
    if (!balls.length) return;
    console.log('%c[PitchTargets] ===== debug =====', 'color:#d97706;font-weight:bold');
    console.log('[PitchTargets] game name from CSV:', JSON.stringify(gameName), '→ resolved key:', gameKey);
    console.log('[PitchTargets] hasPitchTargets:', hasPitchTargets, '| JSON games:', Object.keys(GAME_TARGETS));
    console.log('[PitchTargets] ALL CSV headers:', Object.keys(colIdx));
    console.log(
      '[PitchTargets] gate columns matched by getGateColumns():',
      gateCols.map(([n]) => n),
    );
    if (gameKey) {
      const game = GAME_TARGETS[gameKey];
      console.log('[PitchTargets] paired?', !!game.paired, '| JSON target keys:', Object.keys(gameMap(game)));
    }
    balls.forEach((b) => {
      const vals = gateCols.map(([n, i]) => `${n}=${JSON.stringify(String(b.row[i] ?? '').trim())}`);
      const targets = ballGateTargets(b, gameKey, gateCols, ballTargets);
      console.log(`[PitchTargets] ball ${b.ballId}: [${vals.join(', ')}] → targets:`, targets);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [csvText, gameKey, hasPitchTargets]);

  const handleSelectBall = useCallback((index) => {
    setSelectedIndex(index);
    setShowAll(false);
  }, []);

  const handleSelectAll = useCallback(() => {
    setShowAll(true);
  }, []);

  if (balls.length === 0) {
    return <div className="no-preview">No data rows in CSV</div>;
  }

  const selectedBall = balls[selectedIndex];
  const showPitchTargets = pitchingMode && hasPitchTargets;

  // Gate targets to draw: selected ball's when a ball is chosen, else all distinct.
  const selectedGateTargets = ballGateTargets(selectedBall, gameKey, gateCols, ballTargets);
  const allGateTargets = [];
  if (showPitchTargets) {
    const seen = new Set();
    balls.forEach((b) => {
      ballGateTargets(b, gameKey, gateCols, ballTargets).forEach((t) => {
        const k = `${t.gate}|${t.x}|${t.y}`;
        if (!seen.has(k)) {
          seen.add(k);
          allGateTargets.push(t);
        }
      });
    });
  }
  const drawnTargets = showPitchTargets ? (showAll ? allGateTargets : selectedGateTargets) : [];

  return (
    <div className="pitch-mapping">
      {/* LEFT: Visual Pitch */}
      <div className="pitch-visual-wrap">
        <div className="pitch-line-labels">
          <span>Outside Off</span>
          <span>Inline</span>
          <span>Outside Leg</span>
        </div>
        <div className="pitch-canvas">
          <div className="pitch-lane-divider" style={{ left: '33.33%' }} />
          <div className="pitch-lane-divider" style={{ left: '66.66%' }} />

          {/* Length bands */}
          {
            LENGTH_BANDS.reduce(
              (acc, band) => {
                const top = acc.offset;
                acc.offset += band.height;
                acc.elements.push(
                  <div
                    key={band.id}
                    className="pitch-length-band"
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      top: `${top}%`,
                      height: `${band.height}%`,
                      background: band.color,
                      opacity: 0.7,
                    }}
                  >
                    <span>{band.label}</span>
                  </div>,
                );
                return acc;
              },
              { offset: 0, elements: [] },
            ).elements
          }

          {/* Stumps */}
          <div
            className="pitch-stumps"
            style={{ position: 'absolute', top: '2%', left: '50%', transform: 'translateX(-50%)', zIndex: 3 }}
          >
            <div className="stump" />
            <div className="stump" />
            <div className="stump" />
          </div>

          {/* Ball dots */}
          {balls.map((ball) => {
            const isSelected = !showAll && selectedIndex === ball.index;
            const showConfig = isSelected || false;
            const showActual = isSelected || showAll;

            return (
              <span key={ball.index}>
                {/* Config dot (red) — hidden when showing game pitch targets */}
                {!showPitchTargets && !isNaN(ball.x) && !isNaN(ball.y) && (
                  <div
                    className={`pitch-ball-dot config-ball ${isSelected ? 'selected' : ''}`}
                    style={{
                      left: `${constrainMarker(ball.x, ball.y).left}%`,
                      top: `${constrainMarker(ball.x, ball.y).top}%`,
                      display: showConfig ? '' : 'none',
                    }}
                    onClick={() => handleSelectBall(ball.index)}
                  >
                    <span className="cfg-corner tl" />
                    <span className="cfg-corner tr" />
                    <span className="cfg-corner bl" />
                    <span className="cfg-corner br" />
                    <span className="ball-num">{String(ball.ballId)}</span>
                    <div className="ball-tooltip">Ball #{String(ball.ballId)} (Config)</div>
                  </div>
                )}
                {/* Actual dot (blue) */}
                {!isNaN(ball.actualX) && !isNaN(ball.actualY) && (
                  <div
                    className={`pitch-ball-dot actual-ball ${isSelected ? 'selected' : ''}`}
                    style={{
                      left: `${ball.actualX / 3}%`,
                      top: `${ball.actualY}%`,
                      display: showActual ? '' : 'none',
                    }}
                    onClick={() => handleSelectBall(ball.index)}
                  >
                    <span className="ball-num">{String(ball.ballId)}</span>
                    <div className="ball-tooltip">Ball #{String(ball.ballId)} (Actual)</div>
                  </div>
                )}
              </span>
            );
          })}

          {/* Config "C" dot for All mode — hidden when showing game pitch targets */}
          {!showPitchTargets && showAll && balls.length > 0 && !isNaN(balls[0].x) && !isNaN(balls[0].y) && (
            <div
              className="pitch-ball-dot config-ball selected"
              style={{
                left: `${constrainMarker(balls[0].x, balls[0].y).left}%`,
                top: `${constrainMarker(balls[0].x, balls[0].y).top}%`,
              }}
            >
              <span className="cfg-corner tl" />
              <span className="cfg-corner tr" />
              <span className="cfg-corner bl" />
              <span className="cfg-corner br" />
              <span className="ball-num">C</span>
              <div className="ball-tooltip">Config (Set)</div>
            </div>
          )}

          {/* Game pitch target gates (from gamePitchTargets.json) */}
          {drawnTargets.map((t, i) => (
            <div
              key={`${t.gate}-${i}`}
              className="pitch-ball-dot config-ball selected pitch-target"
              style={{ left: `${constrainMarker(t.x, t.y).left}%`, top: `${constrainMarker(t.x, t.y).top}%` }}
            >
              <span className="cfg-corner tl" />
              <span className="cfg-corner tr" />
              <span className="cfg-corner bl" />
              <span className="cfg-corner br" />
              <span className="ball-num">{t.short}</span>
              <div className="ball-tooltip">
                {t.label}: {formatGateName(t.gate)}
              </div>
            </div>
          ))}

          {/* Legend */}
          <div
            style={{
              position: 'absolute',
              bottom: 8,
              left: 8,
              zIndex: 6,
              display: 'flex',
              gap: 12,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              padding: '8px 12px',
              borderRadius: 10,
              fontSize: 11,
              fontWeight: 600,
              boxShadow: 'var(--shadow-sm)',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text)' }}>
              <span
                style={{ width: 10, height: 10, borderRadius: '50%', background: '#ef4444', display: 'inline-block' }}
              />{' '}
              Config
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text)' }}>
              <span
                style={{ width: 10, height: 10, borderRadius: '50%', background: '#3b82f6', display: 'inline-block' }}
              />{' '}
              Actual
            </span>
          </div>
        </div>
      </div>

      {/* RIGHT: Ball selector + detail */}
      <div className="pitch-detail-panel">
        <Scoreboard summary={scoring.summary} fallbackBalls={balls.length} />
        <ChallengeBanner info={getChallengeInfo(balls, colIdx)} />
        {hasPitchTargets && (
          <label className="pitch-toggle-row">
            <span className="pitch-toggle-label">Pitching (game targets)</span>
            <span className="switch">
              <input
                type="checkbox"
                checked={pitchingMode}
                onChange={(e) => setPitchingMode(e.target.checked)}
              />
              <span className="slider" />
            </span>
          </label>
        )}
        <div className="ball-selector">
          <button className={`ball-selector-btn ${showAll ? 'active' : ''}`} onClick={handleSelectAll}>
            <span
              className="dot"
              style={{ background: '#3b82f6', border: 'none', boxShadow: '0 1px 2px rgba(0,0,0,0.1)' }}
            />
            All
          </button>
          {balls.map((ball, i) => {
            const releaseSpd = parseFloat(ball.releaseSpeed);
            const spdText = !isNaN(releaseSpd) ? ` (${Math.round(releaseSpd)} km/h)` : '';
            const score = scoring.byBall[String(ball.ballId)];
            return (
              <button
                key={i}
                className={`ball-selector-btn ${!showAll && selectedIndex === i ? 'active' : ''}`}
                onClick={() => handleSelectBall(i)}
              >
                <span
                  className="dot"
                  style={{ background: '#ef4444', border: 'none', boxShadow: '0 1px 2px rgba(0,0,0,0.1)' }}
                />
                Ball {String(ball.ballId)}
                {spdText}
                {score && <RunBadge runs={score.runs} out={score.out} />}
              </button>
            );
          })}
        </div>

        <div id="ball-detail">
          {showAll ? (
            <AllBallsDetail balls={balls} colIdx={colIdx} />
          ) : selectedBall ? (
            <BallDetail
              ball={selectedBall}
              colIdx={colIdx}
              scoringEntry={scoring.byBall[String(selectedBall.ballId)]}
              pitchTargets={showPitchTargets ? selectedGateTargets : null}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BallDetail({ ball, colIdx, scoringEntry, pitchTargets }) {
  const [videoMode, setVideoMode] = useState('video'); // 'video' | '3d'
  const usePitchTargets = Array.isArray(pitchTargets) && pitchTargets.length > 0;

  const releaseSpd = parseFloat(ball.releaseSpeed);
  const spdVal = !isNaN(releaseSpd) ? Math.round(releaseSpd) : '-';
  const pitchSpd = parseFloat(ball.speed);
  const pitchSpdVal = !isNaN(pitchSpd) ? Math.round(pitchSpd) : '-';

  const isRPM = (label) => label === 'L-RPM' || label === 'R-RPM';

  // The ball video lives in the ball's folder (…/<ball>/orig_right.mp4); the 3D
  // trajectory render is trajectory.mp4 in that same folder.
  const baseVideo = ball.videoUrl ? ball.videoUrl.trim() : '';
  const trajUrl = baseVideo ? baseVideo.replace(/[^/]+$/, 'trajectory.mp4') : '';
  const activeUrl = videoMode === '3d' ? trajUrl : baseVideo;

  const handleCopyUrl = (url) => {
    navigator.clipboard.writeText(url).then(() => {
      showCopyToast('Video URL copied successfully!');
    });
  };

  return (
    <>
      {/* Ball Outcome (from scoring_stats.csv) */}
      <BallOutcome entry={scoringEntry} />

      {/* Challenge / game outcome (from new stats.csv columns) */}
      <ChallengeBallDetail ball={ball} colIdx={colIdx} />

      {/* Config (Set) — or game Pitch Target when pitching mode is on */}
      {usePitchTargets ? (
        <div className="pitch-detail-section">
          <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{ width: 10, height: 10, borderRadius: '50%', background: '#ef4444', display: 'inline-block' }}
            />{' '}
            Pitch Target (Game)
          </h4>
          {pitchTargets.map((t, ti) => (
            <div key={ti} style={{ marginBottom: ti < pitchTargets.length - 1 ? 12 : 0 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-dim)', marginBottom: 6 }}>
                {t.label}: {formatGateName(t.gate)}
              </div>
              <div className="pitch-info-grid">
                {ti === 0 && (
                  <div className="pitch-info-card">
                    <div className="label">Speed</div>
                    <div className="value speed-val">
                      {pitchSpdVal}
                      <span style={{ fontSize: 11, fontWeight: 400 }}> km/h</span>
                    </div>
                  </div>
                )}
                <div className="pitch-info-card">
                  <div className="label">Line</div>
                  <div className="value line-val" style={{ fontSize: 14 }}>
                    {getLineLabel(t.x)}
                  </div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">Length</div>
                  <div className="value length-val" style={{ fontSize: 14 }}>
                    {getLengthLabel(t.y)}
                  </div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">X</div>
                  <div className="value">{t.x}</div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">Y</div>
                  <div className="value">{t.y}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="pitch-detail-section">
          <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{ width: 10, height: 10, borderRadius: '50%', background: '#ef4444', display: 'inline-block' }}
            />{' '}
            Config (Set)
          </h4>
          <div className="pitch-info-grid">
            <div className="pitch-info-card">
              <div className="label">Speed</div>
              <div className="value speed-val">
                {pitchSpdVal}
                <span style={{ fontSize: 11, fontWeight: 400 }}> km/h</span>
              </div>
            </div>
            {!isNaN(ball.x) && (
              <>
                <div className="pitch-info-card">
                  <div className="label">Line</div>
                  <div className="value line-val" style={{ fontSize: 14 }}>
                    {getLineLabel(ball.x)}
                  </div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">Length</div>
                  <div className="value length-val" style={{ fontSize: 14 }}>
                    {getLengthLabel(ball.y)}
                  </div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">X</div>
                  <div className="value">{ball.x.toFixed(1)}</div>
                </div>
                <div className="pitch-info-card">
                  <div className="label">Y</div>
                  <div className="value">{ball.y.toFixed(1)}</div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Actual Pitching Point */}
      <div className="pitch-detail-section">
        <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{ width: 10, height: 10, borderRadius: '50%', background: '#3b82f6', display: 'inline-block' }}
          />{' '}
          Actual Pitching Point
        </h4>
        <div className="pitch-info-grid">
          <div className="pitch-info-card">
            <div className="label">Release Speed</div>
            <div className="value">
              {spdVal}
              <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-dim)' }}> km/h</span>
            </div>
          </div>
          {!isNaN(ball.actualX) ? (
            <>
              <div className="pitch-info-card">
                <div className="label">Line</div>
                <div className="value" style={{ fontSize: 15 }}>
                  {getLineLabel(ball.actualX)}
                </div>
              </div>
              <div className="pitch-info-card">
                <div className="label">Length</div>
                <div className="value" style={{ fontSize: 15 }}>
                  {getLengthLabel(ball.actualY)}
                </div>
              </div>
              <div className="pitch-info-card">
                <div className="label">X</div>
                <div className="value">
                  {ball.actualX.toFixed(1)}{' '}
                  <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--text-dim)' }}>
                    ({ball.pitchXcm.toFixed(1)} cm)
                  </span>
                </div>
              </div>
              <div className="pitch-info-card">
                <div className="label">Y</div>
                <div className="value">
                  {ball.actualY.toFixed(1)}{' '}
                  <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--text-dim)' }}>
                    ({ball.pitchZcm.toFixed(1)} cm)
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="pitch-info-card">
              <div className="label">Data</div>
              <div className="value" style={{ fontSize: 14, color: 'var(--text-dim)' }}>
                -
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Pan / Tilt / RPM */}
      <div className="pitch-detail-section" style={{ marginTop: 24 }}>
        <div className="param-table-wrap">
          <table className="param-table">
            <thead>
              <tr>
                <th>Pan / Tilt / RPM</th>
                <th>Set</th>
                <th>Read</th>
                <th>Difference</th>
              </tr>
            </thead>
            <tbody>
              {PITCH_PARAMS.map((param) => {
                const setIdx = colIdx[param.setCol];
                const readIdx = colIdx[param.readCol];
                if (setIdx === undefined && readIdx === undefined) return null;
                const setVal = setIdx !== undefined ? ball.row[setIdx] || '-' : '-';
                const readVal = readIdx !== undefined ? ball.row[readIdx] || '-' : '-';
                const rpm = isRPM(param.label);
                const setNum = parseFloat(setVal);
                const readNum = parseFloat(readVal);
                const hasDiff = !rpm && !isNaN(setNum) && !isNaN(readNum);
                const diff = hasDiff ? Math.abs(setNum - readNum) : 0;
                const diffClass = hasDiff ? (diff === 0 ? 'match' : diff <= 50 ? 'off' : 'bad') : '';
                const diffLabel = hasDiff
                  ? diff === 0
                    ? 'Match'
                    : (setNum > readNum ? '-' : '+') + diff.toFixed(0)
                  : '-';

                return (
                  <tr key={param.label}>
                    <td className="param-name">{param.label}</td>
                    <td>{setVal}</td>
                    <td>
                      {rpm ? (
                        <span
                          style={{ color: 'var(--text-dim)', fontStyle: 'italic' }}
                          title="RPM read values are not accurate"
                        >
                          {readVal} <span style={{ fontSize: 10, color: '#ef4444' }}>*</span>
                        </span>
                      ) : (
                        readVal
                      )}
                    </td>
                    <td>{hasDiff ? <span className={`pitch-diff badge ${diffClass}`}>{diffLabel}</span> : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inswing & Deviation */}
      {(() => {
        const inswingCol = findCol(colIdx, 'inSwing', 'Inswing', 'INSWING', 'inswing');
        const deviationCol = findCol(colIdx, 'deviation', 'Deviation', 'DEVIATION');
        const swingTurnCol = findCol(colIdx, 'Swing/Turn', 'SwingTurn', 'Swing Turn');
        const inswingVal = inswingCol !== undefined ? ball.row[inswingCol] : undefined;
        const deviationVal = deviationCol !== undefined ? ball.row[deviationCol] : undefined;
        const swingTurnVal = swingTurnCol !== undefined ? String(ball.row[swingTurnCol] ?? '').trim() : '';
        const swingTurnNum = parseFloat(swingTurnVal);
        const showInswing = inswingVal !== undefined && String(inswingVal).trim() !== '';
        const showDeviation = deviationVal !== undefined && String(deviationVal).trim() !== '';
        if (!showInswing && !showDeviation) return null;
        return (
          <div className="pitch-detail-section">
            <div className="pitch-info-grid">
              {showInswing && (
                <div className="pitch-info-card" title="In = positive, Out = negative">
                  <div className="label">Swing</div>
                  <div className="value" style={{ fontSize: 15, color: swingColor(inswingVal) }}>
                    {swingText(inswingVal, 'inswing')}
                  </div>
                </div>
              )}
              {showDeviation && (
                <div className="pitch-info-card" title="Off Spin = positive, Leg Spin = negative">
                  <div className="label">Deviation</div>
                  <div className="value" style={{ fontSize: 15, color: swingColor(deviationVal) }}>
                    {swingText(deviationVal, 'deviation')}
                    {!isNaN(swingTurnNum) && (
                      <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-dim)' }}>
                        {' '}
                        (Swing/Turn {swingTurnNum} deg)
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Video / 3D trajectory */}
      <div className="pitch-detail-section">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h4 style={{ margin: 0 }}>{videoMode === '3d' ? '3D Trajectory' : 'Video'}</h4>
          {baseVideo && (
            <div className="video-toggle">
              <button
                className={`video-toggle-btn ${videoMode === 'video' ? 'active' : ''}`}
                onClick={() => setVideoMode('video')}
              >
                Video
              </button>
              <button
                className={`video-toggle-btn ${videoMode === '3d' ? 'active' : ''}`}
                onClick={() => setVideoMode('3d')}
              >
                3D
              </button>
            </div>
          )}
        </div>
        {baseVideo ? (
          <>
            <div className="pitch-video-wrap" style={{ marginTop: 10 }}>
              <video key={activeUrl} controls src={activeUrl} style={{ width: '100%', maxHeight: 280 }} />
            </div>
            <div
              style={{
                marginTop: 8,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '8px 12px',
                cursor: 'pointer',
              }}
              onClick={() => handleCopyUrl(activeUrl)}
              title="Click to copy URL"
            >
              <Link size={14} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />
              <span
                style={{
                  flex: 1,
                  fontSize: 12,
                  color: 'var(--text-dim)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeUrl}
              </span>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent)', flexShrink: 0 }}>
                Click to copy
              </span>
            </div>
          </>
        ) : (
          <div className="pitch-no-video">No video available for this ball</div>
        )}
      </div>
    </>
  );
}

function AllBallsDetail({ balls, colIdx }) {
  const isRPM = (label) => label === 'L-RPM' || label === 'R-RPM';

  const availableParams = PITCH_PARAMS.filter((p) => {
    return colIdx[p.setCol] !== undefined || colIdx[p.readCol] !== undefined;
  });

  const inswingCol = findCol(colIdx, 'inSwing', 'Inswing', 'INSWING', 'inswing');
  const deviationCol = findCol(colIdx, 'deviation', 'Deviation', 'DEVIATION');
  const hasInswing = colHasValues(balls, inswingCol);
  const hasDeviation = colHasValues(balls, deviationCol);

  return (
    <>
      <div className="pitch-detail-section">
        <h4>All Balls Overview</h4>
        <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 12 }}>
          Showing all {balls.length} balls — config (red) vs actual (blue)
        </div>
        <div className="param-table-wrap">
          <table className="param-table">
            <thead>
              {/* Top header row with grouped columns */}
              <tr>
                <th rowSpan={2} style={{ verticalAlign: 'bottom' }}>
                  Ball
                </th>
                <th colSpan={3} style={{ textAlign: 'center', borderBottom: '1px solid var(--border-solid)' }}>
                  Speed (km/h)
                </th>
                {availableParams.map((p) => (
                  <th
                    key={p.label}
                    colSpan={isRPM(p.label) ? 2 : 3}
                    style={{ textAlign: 'center', borderBottom: '1px solid var(--border-solid)' }}
                  >
                    {p.label}
                    {isRPM(p.label) && <span style={{ fontSize: 9, color: '#ef4444', marginLeft: 2 }}>*</span>}
                  </th>
                ))}
                {hasInswing && (
                  <th rowSpan={2} style={{ textAlign: 'center', verticalAlign: 'bottom' }}>
                    Swing
                  </th>
                )}
                {hasDeviation && (
                  <th rowSpan={2} style={{ textAlign: 'center', verticalAlign: 'bottom' }}>
                    Deviation
                  </th>
                )}
              </tr>
              {/* Sub header row */}
              <tr>
                <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Set</th>
                <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Actual</th>
                <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Diff</th>
                {availableParams.map((p) =>
                  isRPM(p.label) ? (
                    <React.Fragment key={p.label + '-sub'}>
                      <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Set</th>
                      <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Read</th>
                    </React.Fragment>
                  ) : (
                    <React.Fragment key={p.label + '-sub'}>
                      <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Set</th>
                      <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Read</th>
                      <th style={{ textAlign: 'center', fontSize: 10, fontWeight: 500, padding: '6px 8px' }}>Diff</th>
                    </React.Fragment>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {balls.map((ball) => {
                // Speed
                const releaseSpd = parseFloat(ball.releaseSpeed);
                const relVal = !isNaN(releaseSpd) ? Math.round(releaseSpd) : NaN;
                const cfgSpd = parseFloat(ball.speed);
                const cfgVal = !isNaN(cfgSpd) ? Math.round(cfgSpd) : NaN;
                const hasSpdDiff = !isNaN(relVal) && !isNaN(cfgVal);
                const spdDiff = hasSpdDiff ? relVal - cfgVal : 0;
                const absSpdDiff = Math.abs(spdDiff);
                const spdClass = hasSpdDiff ? (absSpdDiff === 0 ? 'match' : absSpdDiff <= 5 ? 'off' : 'bad') : '';
                const spdLabel = hasSpdDiff ? (absSpdDiff === 0 ? '0' : (spdDiff > 0 ? '+' : '') + spdDiff) : '-';

                return (
                  <tr key={ball.index}>
                    <td className="param-name">{String(ball.ballId)}</td>
                    {/* Speed cells */}
                    <td style={{ textAlign: 'center' }}>{!isNaN(cfgVal) ? cfgVal : '-'}</td>
                    <td style={{ textAlign: 'center' }}>{!isNaN(relVal) ? relVal : '-'}</td>
                    <td style={{ textAlign: 'center' }}>
                      {hasSpdDiff ? <span className={`pitch-diff badge ${spdClass}`}>{spdLabel}</span> : '-'}
                    </td>
                    {/* Param cells */}
                    {availableParams.map((param) => {
                      const setIdx = colIdx[param.setCol];
                      const readIdx = colIdx[param.readCol];
                      const setVal = setIdx !== undefined ? ball.row[setIdx] || '-' : '-';
                      const readVal = readIdx !== undefined ? ball.row[readIdx] || '-' : '-';
                      const rpm = isRPM(param.label);
                      const setNum = parseFloat(setVal);
                      const readNum = parseFloat(readVal);
                      const hasDiff = !rpm && !isNaN(setNum) && !isNaN(readNum);
                      const diff = hasDiff ? Math.abs(setNum - readNum) : 0;
                      const diffClass = hasDiff ? (diff === 0 ? 'match' : diff <= 50 ? 'off' : 'bad') : '';
                      const diffLabel = hasDiff
                        ? diff === 0
                          ? '0'
                          : (setNum > readNum ? '-' : '+') + diff.toFixed(0)
                        : '-';

                      return rpm ? (
                        <React.Fragment key={param.label}>
                          <td style={{ textAlign: 'center' }}>{setVal}</td>
                          <td style={{ textAlign: 'center', color: 'var(--text-dim)', fontStyle: 'italic' }}>
                            {readVal}
                          </td>
                        </React.Fragment>
                      ) : (
                        <React.Fragment key={param.label}>
                          <td style={{ textAlign: 'center' }}>{setVal}</td>
                          <td style={{ textAlign: 'center' }}>{readVal}</td>
                          <td style={{ textAlign: 'center' }}>
                            {hasDiff ? <span className={`pitch-diff badge ${diffClass}`}>{diffLabel}</span> : '-'}
                          </td>
                        </React.Fragment>
                      );
                    })}
                    {/* Inswing & Deviation */}
                    {hasInswing && (
                      <td style={{ textAlign: 'center', fontWeight: 600, color: swingColor(ball.row[inswingCol]) }}>
                        {swingText(ball.row[inswingCol], 'inswing')}
                      </td>
                    )}
                    {hasDeviation && (
                      <td style={{ textAlign: 'center', fontWeight: 600, color: swingColor(ball.row[deviationCol]) }}>
                        {swingText(ball.row[deviationCol], 'deviation')}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 8, fontStyle: 'italic' }}>
          * RPM read values may not be accurate — diff not computed
        </div>
        {(hasInswing || hasDeviation) && (
          <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 4 }}>
            {hasInswing && (
              <>
                <strong>Swing:</strong> In = +, Out = −
              </>
            )}
            {hasInswing && hasDeviation && <span style={{ margin: '0 6px' }}>·</span>}
            {hasDeviation && (
              <>
                <strong>Deviation:</strong> Off Spin = +, Leg Spin = −
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
