import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, ChevronDown, ChevronRight, Copy, FileDown, Play, Printer } from 'lucide-react';
import { REPORT_API } from '../utils/files';
import { getLengthLabel, getLineLabel } from '../utils/pitch';
import { downloadCSV, generatePeriodReportCSV } from '../utils/reports';
import '../session-report.css';

const RANGES = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['week', 'This week'],
  ['lastweek', 'Last week'],
  ['30d', 'Last 30 days'],
];

// In pipeline order, then the machine's accuracy. The service puts one of these kinds on every issue.
const KINDS = [
  ['tracking', 'Tracking'],
  ['smoothing', 'Smoothing'],
  ['simulation', 'Simulation'],
  ['scoring', 'Scoring'],
  ['video', '3D video'],
  ['slow', 'Slow'],
  ['speed', 'Speed'],
  ['area', 'Area'],
];
const KIND_RANK = Object.fromEntries(KINDS.map(([kind], i) => [kind, i]));
const CHECKS_SHOWN = 10;

const IMPACT_TEXT = {
  hit: 'Bat contact',
  hit_no_launch: 'Contact, shot not worked out',
  no_contact: 'No contact',
  untracked: 'Not tracked',
};

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
const clock = (t) => timeFormat.format(new Date(t * 1000));
const day = (t) => dayFormat.format(new Date(t * 1000));

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const percent = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const signed = (v, digits = 0) => (v === null ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(digits)}`);
const round = (v) => (v === null || v === undefined ? '–' : Math.round(v));

function toast(message) {
  document.querySelector('.copy-toast-global')?.remove();
  const el = document.createElement('div');
  el.className = 'copy-toast-global';
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1500);
}

function tilesFor(stats, limits) {
  const { speed, area, impact, scoring, time } = stats;
  const fast = speed.diff > 0 ? 'fast' : 'slow';
  return [
    {
      title: 'Set vs calculated speed',
      value: speed.n ? percent(speed.ok, speed.n) : '–',
      notes: speed.n
        ? [
            `within ${limits.speed} km/h (${speed.ok} of ${speed.n})`,
            `typical ball ${signed(speed.diff, 1)} km/h${Math.abs(speed.diff) >= 0.5 ? `, too ${fast}` : ''}`,
          ]
        : ['No balls to compare'],
    },
    {
      title: 'Landed in the selected area',
      value: area.n ? percent(area.ok, area.n) : '–',
      notes: area.n
        ? [
            `${area.ok} of ${area.n}, within ${limits.line} cm line and ${limits.length} cm length`,
            `line right ${percent(area.line_ok, area.n)}, length right ${percent(area.length_ok, area.n)}`,
          ]
        : ['No balls to compare'],
    },
    {
      title: 'Time to result',
      value: time.n ? `${time.typical.toFixed(1)} s` : '–',
      notes: time.n
        ? [
            `typical, slowest ${round(time.slowest)} s`,
            time.late ? `${plural(time.late, 'ball')} too late to be scored` : null,
          ]
        : [],
    },
    {
      title: 'Score',
      value: scoring.match_balls ? `${scoring.runs}/${scoring.wickets}` : plural(scoring.game_balls, 'ball'),
      notes: [
        scoring.match_balls ? `off ${plural(scoring.match_balls, 'match ball')}` : 'in games and challenges',
        scoring.match_balls && scoring.game_balls ? `${plural(scoring.game_balls, 'game ball')} scored` : null,
        `${impact.hit} hit, ${impact.no_contact} missed`,
      ],
    },
  ];
}

function Pipeline({ stats, onShow }) {
  return (
    <section className="sr-card">
      <div className="sr-card-head">
        <h2>Pipeline</h2>
        <span className="sr-dim">Balls that made it through each step. Click a failure to see which balls</span>
      </div>
      <div className="sr-stages">
        {stats.pipeline.map((stage) => {
          const bad = [
            stage.failed ? `${stage.failed} failed` : null,
            stage.doubtful ? `${stage.doubtful} ${stage.doubtful === 1 ? 'looks' : 'look'} wrong` : null,
          ].filter(Boolean);
          return (
            <div className="sr-stage" key={stage.key}>
              <h3>{stage.name}</h3>
              <div className="sr-value">
                {stage.of ? stage.ok : '–'}
                {stage.of > 0 && <span> of {stage.of}</span>}
              </div>
              {bad.length > 0 && (
                <button className="sr-issue sr-failed" onClick={() => onShow(stage.key)}>
                  {bad.join(', ')}
                </button>
              )}
              {stage.of > 0 && bad.length === 0 && <div className="sr-dim">No failures</div>}
              {stage.not_needed > 0 && <div className="sr-dim">{stage.not_needed} missed, nothing to simulate</div>}
              {stage.off > 0 && <div className="sr-dim">{plural(stage.off, 'ball')} with scoring off</div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Accuracy({ stats, limits }) {
  const { speed, area } = stats;
  if (!speed.n && !area.n) return null;
  return (
    <div className="sr-pair">
      {speed.n > 0 && (
        <section className="sr-card">
          <div className="sr-card-head">
            <h2>Speed at each setting</h2>
          </div>
          <div className="param-table-wrap">
            <table className="param-table">
              <thead>
                <tr>
                  <th>Set km/h</th>
                  <th>Balls</th>
                  <th>Calculated</th>
                  <th>Range</th>
                  <th>Within {limits.speed}</th>
                </tr>
              </thead>
              <tbody>
                {speed.by_set.map(([set, n, typical, low, high], i) => (
                  <tr key={set}>
                    <td>{round(set)}</td>
                    <td>{n}</td>
                    <td className={Math.abs(typical - set) > limits.speed ? 'sr-bad' : ''}>{round(typical)}</td>
                    <td>
                      {round(low)}–{round(high)}
                    </td>
                    <td>{percent(speed.ok_by_set[i], n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {area.n > 0 && (
        <section className="sr-card">
          <div className="sr-card-head">
            <h2>Landing at each length</h2>
          </div>
          <div className="param-table-wrap">
            <table className="param-table">
              <thead>
                <tr>
                  <th>Aimed at</th>
                  <th>Balls</th>
                  <th>In area</th>
                  <th>Typical length</th>
                  <th>Typical line</th>
                </tr>
              </thead>
              <tbody>
                {area.by_length.map(([metres, n, ok, line, length]) => (
                  <tr key={metres}>
                    <td>{metres} m</td>
                    <td>{n}</td>
                    <td>{percent(ok, n)}</td>
                    <td className={Math.abs(length) > limits.length ? 'sr-bad' : ''}>
                      {round(Math.abs(length))} cm {length > 0 ? 'short' : 'full'}
                    </td>
                    <td className={line > limits.line ? 'sr-bad' : ''}>{round(line)} cm off</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function outcome(ball) {
  if (ball.out) return `OUT${ball.dismissal ? `, ${ball.dismissal}` : ''}`;
  if (ball.runs !== null) return plural(ball.runs, 'run');
  const game = ball.game_info;
  if (!game) return '–';
  const points = game.points === null ? null : `${game.points} pts`;
  return [game.called_text && `Called ${game.called_text}`, game.result, points].filter(Boolean).join(' · ') || '–';
}

function Issues({ issues }) {
  return issues.map(([kind, text], i) => (
    <span key={i} className={`sr-issue sr-${kind}`}>
      {text}
    </span>
  ));
}

function BallsToCheck({ sessions, manyDays, onOpenBall, kind, setKind, cardRef }) {
  const [showAll, setShowAll] = useState(false);

  const flagged = useMemo(() => {
    const rank = (ball) => Math.min(...ball.issues.map(([k]) => KIND_RANK[k] ?? KINDS.length));
    return sessions
      .flatMap((session) => session.balls.filter((b) => b.issues.length).map((ball) => ({ session, ball })))
      .sort(
        (a, b) => rank(a.ball) - rank(b.ball) || b.ball.issues.length - a.ball.issues.length || b.ball.t - a.ball.t,
      );
  }, [sessions]);

  const matching = kind === 'all' ? flagged : flagged.filter(({ ball }) => ball.issues.some(([k]) => k === kind));
  const shown = showAll ? matching : matching.slice(0, CHECKS_SHOWN);
  const chips = [
    ['all', 'All', flagged.length],
    ...KINDS.map(([k, label]) => [k, label, flagged.filter(({ ball }) => ball.issues.some(([x]) => x === k)).length]),
  ].filter(([k, , n]) => k === 'all' || n > 0);

  return (
    <section className="sr-card" ref={cardRef}>
      <div className="sr-card-head">
        <h2>Balls to check</h2>
        <span className="sr-dim">Click a ball to open its pitch map and video</span>
      </div>
      {flagged.length === 0 ? (
        <p className="sr-dim">Nothing unusual in this period.</p>
      ) : (
        <>
          <div className="sr-chips">
            {chips.map(([k, label, n]) => (
              <button
                key={k}
                className={`bulk-tab ${kind === k ? 'active' : ''}`}
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k);
                  setShowAll(false);
                }}
              >
                {label} {n}
              </button>
            ))}
          </div>
          <div className="sr-checks">
            {shown.map(({ session, ball }) => (
              <button
                key={`${session.path}-${session.id}-${ball.row}`}
                className="sr-check"
                onClick={() => onOpenBall(session, ball)}
              >
                <span className="sr-check-time">{manyDays ? `${day(ball.t)} ${clock(ball.t)}` : clock(ball.t)}</span>
                <span className="sr-check-name">
                  {session.label} <strong>ball {ball.ball}</strong>
                </span>
                <span className="sr-check-issues">
                  <Issues issues={ball.issues} />
                </span>
                <Play size={14} className="sr-check-open" />
              </button>
            ))}
          </div>
          {matching.length > CHECKS_SHOWN && (
            <button className="sr-more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Show fewer' : `Show all ${matching.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Games({ games }) {
  if (games.length === 0) return null;
  return (
    <section className="sr-card">
      <div className="sr-card-head">
        <h2>Games and challenges</h2>
      </div>
      <div className="sr-games">
        {games.map((g) => {
          const extras = [
            g.near ? `${g.near} near` : null,
            g.no_contact ? `${g.no_contact} no contact` : null,
            g.points === null ? null : `${g.points} pts`,
            g.best_streak ? `best streak ${g.best_streak}` : null,
            g.carry === null ? null : `typical carry ${round(g.carry)} m`,
            g.best_total_m === null ? null : `best total ${round(g.best_total_m)} m`,
          ].filter(Boolean);
          return (
            <div className="sr-game" key={g.id}>
              <div className="sr-game-name">{g.name}</div>
              <div className="sr-dim">
                {plural(g.sessions, 'session')}, {plural(g.balls, 'ball')}
              </div>
              <div className="sr-game-main">
                {g.judged > 0 && (
                  <>
                    <strong>{percent(g.success, g.judged)}</strong> {g.success_text} ({g.success} of {g.judged})
                  </>
                )}
                {g.reached !== null && (
                  <>
                    <strong>
                      {g.reached} of {g.with_goal}
                    </strong>{' '}
                    reached the distance goal
                  </>
                )}
              </div>
              <div className="sr-dim">{extras.join(' · ')}</div>
              {g.by_difficulty.length > 1 && (
                <div className="sr-dim">{g.by_difficulty.map(([name, n, ok]) => `${name} ${ok}/${n}`).join(' · ')}</div>
              )}
              {g.by_target.length > 1 && (
                <details>
                  <summary>By target</summary>
                  <table className="sr-mini">
                    <tbody>
                      {g.by_target.map(([name, n, ok]) => (
                        <tr key={name}>
                          <td>{name}</td>
                          <td>
                            {ok} of {n}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SessionBalls({ session, onOpenBall }) {
  return (
    <div className="param-table-wrap">
      <table className="param-table sr-balls">
        <thead>
          <tr>
            <th>Ball</th>
            <th>Set → actual km/h</th>
            <th>Line off</th>
            <th>Length off</th>
            <th>Impact</th>
            <th>Result</th>
            <th>To check</th>
          </tr>
        </thead>
        <tbody>
          {session.balls.map((ball) => (
            <tr key={ball.row} onClick={() => onOpenBall(session, ball)}>
              <td>
                <button className="sr-link">{ball.ball}</button>
              </td>
              <td>
                {round(ball.set_speed)} → {round(ball.speed)}
              </td>
              <td>{ball.line_diff === null ? '–' : `${Math.abs(ball.line_diff).toFixed(0)} cm`}</td>
              <td>
                {ball.length_diff === null
                  ? '–'
                  : `${Math.abs(ball.length_diff).toFixed(0)} cm ${ball.length_diff > 0 ? 'short' : 'full'}`}
              </td>
              <td>{IMPACT_TEXT[ball.impact]}</td>
              <td className="sr-wrap">{outcome(ball)}</td>
              <td className="sr-wrap">
                <Issues issues={ball.issues} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The line or length the session was set to: its name, or "Mixed" with every name on hover.
function Selected({ values, label }) {
  const names = [...new Set(values.filter((v) => v !== null).map(label))];
  if (names.length === 0) return '–';
  return names.length === 1 ? names[0] : <span title={names.join(', ')}>Mixed</span>;
}

function Sessions({ sessions, manyDays, onOpenBall }) {
  const [open, setOpen] = useState(null);
  return (
    <section className="sr-card">
      <div className="sr-card-head">
        <h2>Sessions</h2>
        <span className="sr-dim">Click a session for every ball</span>
      </div>
      <div className="param-table-wrap">
        <table className="param-table sr-sessions">
          <thead>
            <tr>
              <th>Time</th>
              <th>Session</th>
              <th>Line</th>
              <th>Length</th>
              <th>Balls</th>
              <th>Score</th>
              <th>Speed diff</th>
              <th>In area</th>
              <th>To check</th>
            </tr>
          </thead>
          <tbody>
            {[...sessions].reverse().map((s) => {
              const key = `${s.path}-${s.id}-${s.start}`;
              const isOpen = open === key;
              const { speed, area } = s.stats;
              const toCheck = s.balls.filter((b) => b.issues.length).length;
              const Chevron = isOpen ? ChevronDown : ChevronRight;
              return (
                <Fragment key={key}>
                  <tr onClick={() => setOpen(isOpen ? null : key)}>
                    <td>{manyDays ? `${day(s.start)} ${clock(s.start)}` : clock(s.start)}</td>
                    <td className="sr-wrap">
                      <button className="sr-link" aria-expanded={isOpen}>
                        <Chevron size={14} /> {s.label}
                      </button>
                    </td>
                    <td>
                      <Selected values={s.balls.map((b) => b.target_x)} label={getLineLabel} />
                    </td>
                    <td>
                      <Selected values={s.balls.map((b) => b.target_y)} label={getLengthLabel} />
                    </td>
                    <td>{s.balls.length}</td>
                    <td>{s.score}</td>
                    <td className={speed.n && Math.abs(speed.diff) > 10 ? 'sr-bad' : ''}>{signed(speed.diff)}</td>
                    <td>{percent(area.ok, area.n)}</td>
                    <td>{toCheck || '–'}</td>
                  </tr>
                  {isOpen && (
                    <tr className="sr-open-row">
                      <td colSpan={9}>
                        <SessionBalls session={s} onOpenBall={onOpenBall} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function SessionReport({ onOpenBall }) {
  const [range, setRange] = useState('today');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [kind, setKind] = useState('all');
  const latest = useRef(0);
  const checks = useRef(null);

  const load = useCallback(async (params) => {
    const request = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await axios.get(REPORT_API, { params, timeout: 60000 });
      if (request !== latest.current) return;
      setData(resp.data);
      setKind('all');
    } catch (err) {
      if (request !== latest.current) return;
      setData(null);
      setError(
        err.response
          ? String(err.response.data)
          : 'Cannot reach the lane PC. Check that you are on the same network as the lane, and that the browser is allowed to access devices on it.',
      );
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load({ range: 'today' });
  }, [load]);

  const pick = (name) => {
    setRange(name);
    load({ range: name });
  };

  const applyCustom = (e) => {
    e.preventDefault();
    setRange('custom');
    load({ ...(custom.from && { from: custom.from }), ...(custom.to && { to: custom.to }) });
  };

  const showBalls = (stage) => {
    setKind(stage);
    checks.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(data.message);
      toast('Summary copied');
    } catch {
      toast('Could not copy');
    }
  };

  const hasBalls = !loading && data?.stats;
  const manyDays = hasBalls && day(data.sessions[0].start) !== day(data.sessions[data.sessions.length - 1].start);

  return (
    <div className="session-report">
      <div className="sr-bar">
        <div className="sr-chips">
          {RANGES.map(([name, label]) => (
            <button
              key={name}
              className={`bulk-tab ${range === name ? 'active' : ''}`}
              aria-pressed={range === name}
              onClick={() => pick(name)}
            >
              {label}
            </button>
          ))}
        </div>
        <form className="sr-custom" onSubmit={applyCustom}>
          <label>
            From{' '}
            <input
              type="datetime-local"
              required
              value={custom.from}
              onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
            />
          </label>
          <label>
            To{' '}
            <input
              type="datetime-local"
              required
              value={custom.to}
              onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
            />
          </label>
          <button className={`bulk-tab ${range === 'custom' ? 'active' : ''}`} type="submit">
            Show
          </button>
        </form>
      </div>

      {loading && (
        <div className="status">
          <div className="spinner" />
          <div>Loading sessions...</div>
        </div>
      )}

      {!loading && error && (
        <div className="status">
          <AlertTriangle size={48} style={{ marginBottom: 16, color: 'var(--video)' }} />
          <div className="error">{error}</div>
        </div>
      )}

      {!loading && data && !data.stats && <div className="status">No balls were bowled: {data.period}</div>}

      {hasBalls && (
        <>
          <div className="sr-title">
            <div>
              <h1>{data.period}</h1>
              <span className="sr-dim">
                {plural(data.sessions.length, 'session')}, {plural(data.stats.balls, 'ball')}
              </span>
            </div>
            <div className="sr-actions">
              <button className="upload-csv-btn" onClick={copyMessage}>
                <Copy size={16} /> Copy summary
              </button>
              <button className="upload-csv-btn" onClick={() => window.print()}>
                <Printer size={16} /> Print / PDF
              </button>
              <button
                className="upload-csv-btn"
                onClick={() =>
                  downloadCSV(
                    '\ufeff' + generatePeriodReportCSV(data.sessions),
                    `session_report_${data.period.replace(/[^A-Za-z0-9]+/g, '_')}.csv`,
                  )
                }
              >
                <FileDown size={16} /> Download report
              </button>
            </div>
          </div>

          <Pipeline stats={data.stats} onShow={showBalls} />
          <div className="sr-tiles">
            {tilesFor(data.stats, data.limits).map((t) => (
              <div className="sr-tile" key={t.title}>
                <h2>{t.title}</h2>
                <div className="sr-value">{t.value}</div>
                {t.notes.filter(Boolean).map((note) => (
                  <div className="sr-dim" key={note}>
                    {note}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {data.stats.no_target > 0 && (
            <p className="sr-dim sr-note">
              {plural(data.stats.no_target, 'ball')} left out of the area figures: where the machine was aiming was not
              saved.
            </p>
          )}

          <Accuracy stats={data.stats} limits={data.limits} />
          <BallsToCheck
            key={data.generated}
            sessions={data.sessions}
            manyDays={manyDays}
            onOpenBall={onOpenBall}
            kind={kind}
            setKind={setKind}
            cardRef={checks}
          />
          <Games games={data.games} />
          <Sessions sessions={data.sessions} manyDays={manyDays} onOpenBall={onOpenBall} />
        </>
      )}
    </div>
  );
}
