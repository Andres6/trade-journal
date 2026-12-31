import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtMoney } from '../lib/api.js';
import { fmtDate } from '../lib/dates.js';
import KpiStrip from './KpiStrip.jsx';
import StatusStamp from './StatusStamp.jsx';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const plClass = (n) => (n >= 0 ? 'pl-gain' : 'pl-loss');
const pct = (n) => (n === null || n === undefined ? '—' : `${n}%`);
const money = (n) => (n === null || n === undefined ? '—' : fmtMoney(n));

// Panel for closing out a year: shows exactly what will happen before doing it.
function CloseOutPanel({ onDone, onCancel }) {
  const thisYear = new Date().getFullYear();
  // In January the year you most likely want to close is the one that just ended.
  const [year, setYear] = useState(new Date().getMonth() === 0 ? thisYear - 1 : thisYear);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setPreview(null);
    api.archivePreview(year).then(setPreview).catch((e) => setError(e.message));
  }, [year]);

  async function confirmClose() {
    setBusy(true);
    setError('');
    try {
      await api.archiveYear(year);
      onDone();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const years = [thisYear, thisYear - 1, thisYear - 2, thisYear - 3];

  return (
    <div className="card closeout-panel">
      <h3>Close out a year</h3>
      <p className="muted">
        Closed positions that ended on or before Dec 31 of the year you pick move to <strong>Prior years</strong>, and
        the KPI strip starts again from zero. Nothing is deleted. Open positions carry over untouched.
      </p>
      <label className="closeout-year">
        Close out through
        <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </label>
      {preview && (
        <ul className="closeout-summary">
          <li>
            <strong>{preview.positions_to_archive}</strong> closed position{preview.positions_to_archive === 1 ? '' : 's'} will
            be archived
            {preview.by_year.length > 0 && <> ({preview.by_year.map((b) => `${b.positions} in ${b.year}`).join(', ')})</>},
            realized <span className={`mono ${plClass(preview.realized_pl)}`}>{fmtMoney(preview.realized_pl)}</span>
          </li>
          <li>
            <strong>{preview.open_carried_over}</strong> open position{preview.open_carried_over === 1 ? '' : 's'} carry over
          </li>
          {preview.closed_after_year_end > 0 && (
            <li>
              <strong>{preview.closed_after_year_end}</strong> position{preview.closed_after_year_end === 1 ? '' : 's'} closed
              after Dec 31, {year} stay in the current period
            </li>
          )}
        </ul>
      )}
      {error && <div className="form-error">{error}</div>}
      <div className="button-row">
        <button
          className="btn btn-primary"
          onClick={confirmClose}
          disabled={busy || !preview || preview.positions_to_archive === 0}
        >
          {busy ? 'Closing out…' : `Close out ${year}`}
        </button>
        <button className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {preview && preview.positions_to_archive === 0 && (
        <p className="muted">There are no closed positions to archive through {year}.</p>
      )}
    </div>
  );
}

// Month-by-month realized P/L, one column per year (current period included).
function MonthMatrix({ years, current }) {
  const cols = [...years.map((y) => ({ key: y.year, label: String(y.year), s: y })), { key: 'cur', label: 'Current', s: current }];
  const max = Math.max(1, ...cols.flatMap((c) => c.s.months.map((m) => Math.abs(m.realized))));
  return (
    <div className="table-scroll" style={{ '--table-min-width': `${140 + cols.length * 120}px` }}>
      <table className="ledger-table matrix-table">
        <thead>
          <tr>
            <th>Month</th>
            {cols.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {MONTHS.map((m, i) => (
            <tr key={m} className={i % 2 === 1 ? 'stripe' : ''}>
              <td>{m}</td>
              {cols.map((c) => {
                const cell = c.s.months[i];
                return (
                  <td key={c.key} className="mono">
                    {cell.closed === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <>
                        <span className={plClass(cell.realized)}>{fmtMoney(cell.realized)}</span>
                        <span
                          className={`month-bar ${cell.realized >= 0 ? 'month-bar-gain' : 'month-bar-loss'}`}
                          style={{ width: `${Math.max(4, (Math.abs(cell.realized) / max) * 100)}%` }}
                        />
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr className="matrix-total">
            <td>Total</td>
            {cols.map((c) => (
              <td key={c.key} className={`mono ${plClass(c.s.realized_pl)}`}>
                {fmtMoney(c.s.realized_pl)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default function PriorYears() {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(null);
  const [positions, setPositions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showClose, setShowClose] = useState(false);
  const [error, setError] = useState('');

  function load() {
    setLoading(true);
    api
      .priorYears()
      .then((d) => {
        setData(d);
        setSelected((s) => (d.years.some((y) => y.year === s) ? s : d.years[0]?.year ?? null));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);

  useEffect(() => {
    if (selected === null) return setPositions([]);
    api.listPositions(undefined, selected).then(setPositions).catch((e) => setError(e.message));
  }, [selected]);

  async function undo() {
    const through = data.last_closeout.through_year;
    if (!confirm(`Undo the ${through} close-out? Those positions return to the current period.`)) return;
    try {
      await api.undoArchive();
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  if (loading) return <p className="muted">Loading…</p>;
  if (!data) return error ? <div className="form-error">{error}</div> : null;

  const year = data.years.find((y) => y.year === selected);
  const rows = [
    ...data.years.map((y) => ({ ...y, label: String(y.year), key: y.year })),
    { ...data.current, label: 'Current', key: 'cur', current: true },
  ];

  return (
    <div className="prior-years">
      <div className="prior-actions">
        <button className="btn btn-primary" onClick={() => setShowClose((s) => !s)}>
          {showClose ? 'Hide' : 'Close out a year…'}
        </button>
        {data.last_closeout && (
          <button className="link-btn link-btn-neutral" onClick={undo}>
            undo {data.last_closeout.through_year} close-out
          </button>
        )}
      </div>

      {showClose && (
        <CloseOutPanel
          onCancel={() => setShowClose(false)}
          onDone={() => {
            setShowClose(false);
            load();
          }}
        />
      )}
      {error && <div className="form-error">{error}</div>}

      {data.years.length === 0 ? (
        <div className="empty-state">
          No prior years yet. When a year ends, use “Close out a year…” to reset the KPI strip and keep that year’s
          trades here for review.
        </div>
      ) : (
        <>
          <section className="section">
            <h2>Year over year</h2>
            <div className="table-scroll" style={{ '--table-min-width': '760px' }}>
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Year</th>
                    <th>Positions</th>
                    <th>Trades</th>
                    <th>Realized P/L</th>
                    <th>Win rate</th>
                    <th>Avg win</th>
                    <th>Avg loss</th>
                    <th>Best</th>
                    <th>Worst</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr
                      key={r.key}
                      className={`${i % 2 === 1 ? 'stripe' : ''} ${r.current ? 'row-current' : 'row-clickable'} ${
                        r.year === selected ? 'row-selected' : ''
                      }`}
                      onClick={() => !r.current && setSelected(r.year)}
                    >
                      <td>
                        <strong>{r.label}</strong>
                      </td>
                      <td className="mono">{r.closed_positions}</td>
                      <td className="mono">{r.total_trades}</td>
                      <td className={`mono ${plClass(r.realized_pl)}`}>{fmtMoney(r.realized_pl)}</td>
                      <td className="mono">{pct(r.win_rate)}</td>
                      <td className="mono pl-gain">{money(r.avg_win)}</td>
                      <td className="mono pl-loss">{money(r.avg_loss)}</td>
                      <td className="mono">{r.best ? `${r.best.symbol} ${fmtMoney(r.best.net)}` : '—'}</td>
                      <td className="mono">{r.worst ? `${r.worst.symbol} ${fmtMoney(r.worst.net)}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted prior-footnote">
              Positions count in the year they closed. “Current” is closed positions since the last close-out.
            </p>
          </section>

          <section className="section">
            <h2>Month by month</h2>
            <MonthMatrix years={data.years} current={data.current} />
          </section>

          <section className="section">
            <div className="year-picker">
              <h2>{selected} positions</h2>
              <div className="tabs tabs-compact year-tabs">
                {data.years.map((y) => (
                  <button key={y.year} className={`tab ${y.year === selected ? 'active' : ''}`} onClick={() => setSelected(y.year)}>
                    {y.year}
                  </button>
                ))}
              </div>
            </div>
            {year && (
              <KpiStrip
                summary={{ ...year, total_trades: year.total_trades }}
                metrics={['closed_positions', 'total_trades', 'realized_pl', 'win_rate']}
              />
            )}
            {positions.length > 0 && (
              <div className="table-scroll" style={{ '--table-min-width': '640px' }}>
                <table className="ledger-table">
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th>Open</th>
                      <th>Closed</th>
                      <th>Trades</th>
                      <th>Total</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...positions]
                      .sort((a, b) => String(b.closed_at || '').localeCompare(String(a.closed_at || '')))
                      .map((p, i) => (
                        <tr key={p.id} className={i % 2 === 1 ? 'stripe' : ''}>
                          <td>
                            <Link to={`/positions/${p.id}`} className="symbol-link">
                              {p.symbol}
                            </Link>
                          </td>
                          <td className="mono">{fmtDate(p.opened_at)}</td>
                          <td className="mono">{fmtDate(p.closed_at)}</td>
                          <td className="mono">{p.trade_count}</td>
                          <td className={`mono ${plClass(p.net_total)}`}>{fmtMoney(p.net_total)}</td>
                          <td>
                            <StatusStamp status={p.status} netTotal={p.net_total} />
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
