// Year close-out logic.
//
// "Closing out" a year never moves or deletes anything. It tags every CLOSED
// position whose close date falls on/before Dec 31 of that year with the year
// it closed in (positions.archived_year) and a close-out id (archive_id).
// Current-period screens (Dashboard, Positions, KPI strip) skip tagged
// positions; the "Prior years" tab reads them back by year.
//
// Open positions are never archived — they carry over into the new year, and
// they keep their full running total (that's their real cost basis).
// A position counts in the year it CLOSED, so a trade opened in Dec and
// closed in Jan belongs to the new year.

// The date a closed position "ended": closed_at, else its last trade, else
// the day it was opened (covers older rows that never got a closed_at).
const CLOSE_DATE_SQL = `COALESCE(p.closed_at, (SELECT MAX(t.trade_date) FROM trades t WHERE t.position_id = p.id), p.opened_at)`;

const round2 = (n) => Math.round(n * 100) / 100;

function positionNet(db, positionId) {
  return db.prepare('SELECT COALESCE(SUM(net), 0) AS n FROM trades WHERE position_id = ?').get(positionId).n;
}

// Trades dated after the latest close-out's Dec 31 count toward the current
// period's "Total Trades". With no close-out yet, every trade counts.
function currentCutoff(db, userId) {
  const row = db.prepare('SELECT MAX(through_year) AS y FROM year_closeouts WHERE user_id = ?').get(userId);
  return row && row.y ? `${row.y}-12-31` : null;
}

function currentTradeCount(db, userId) {
  const cutoff = currentCutoff(db, userId);
  const sql = `SELECT COUNT(*) AS c FROM trades t
               JOIN positions p ON p.id = t.position_id
               WHERE p.user_id = ? AND p.archived_year IS NULL`;
  if (!cutoff) return db.prepare(sql).get(userId).c;
  return db.prepare(`${sql} AND t.trade_date > ?`).get(userId, cutoff).c;
}

// Stats for a set of CLOSED positions. `rows` = [{id, symbol, close_date}].
function statsFor(db, rows) {
  const months = Array.from({ length: 12 }, () => ({ realized: 0, closed: 0 }));
  let realized = 0;
  let wins = 0;
  let losses = 0;
  let winSum = 0;
  let lossSum = 0;
  let best = null;
  let worst = null;

  for (const r of rows) {
    const net = positionNet(db, r.id);
    realized += net;
    if (net > 0) {
      wins += 1;
      winSum += net;
    } else if (net < 0) {
      losses += 1;
      lossSum += net;
    }
    if (!best || net > best.net) best = { id: r.id, symbol: r.symbol, net: round2(net) };
    if (!worst || net < worst.net) worst = { id: r.id, symbol: r.symbol, net: round2(net) };
    const m = parseInt(String(r.close_date || '').slice(5, 7), 10);
    if (m >= 1 && m <= 12) {
      months[m - 1].realized += net;
      months[m - 1].closed += 1;
    }
  }

  return {
    closed_positions: rows.length,
    realized_pl: round2(realized),
    wins,
    losses,
    win_rate: rows.length ? Math.round((wins / rows.length) * 1000) / 10 : null,
    avg_win: wins ? round2(winSum / wins) : null,
    avg_loss: losses ? round2(lossSum / losses) : null,
    best,
    worst,
    months: months.map((m) => ({ realized: round2(m.realized), closed: m.closed })),
  };
}

function archivedRows(db, userId, year) {
  return db
    .prepare(
      `SELECT p.id, p.symbol, ${CLOSE_DATE_SQL} AS close_date FROM positions p
       WHERE p.user_id = ? AND p.archived_year = ?`
    )
    .all(userId, year);
}

function tradeCountForYear(db, userId, year) {
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM trades t JOIN positions p ON p.id = t.position_id
       WHERE p.user_id = ? AND p.archived_year = ?`
    )
    .get(userId, year).c;
}

// Everything the "Prior years" tab needs in one call.
function overview(db, userId) {
  const years = db
    .prepare('SELECT DISTINCT archived_year AS y FROM positions WHERE user_id = ? AND archived_year IS NOT NULL ORDER BY y DESC')
    .all(userId)
    .map((r) => r.y);

  const yearStats = years.map((y) => ({
    year: y,
    total_trades: tradeCountForYear(db, userId, y),
    ...statsFor(db, archivedRows(db, userId, y)),
  }));

  const currentRows = db
    .prepare(
      `SELECT p.id, p.symbol, ${CLOSE_DATE_SQL} AS close_date FROM positions p
       WHERE p.user_id = ? AND p.archived_year IS NULL AND p.status = 'closed'`
    )
    .all(userId);
  const current = { total_trades: currentTradeCount(db, userId), ...statsFor(db, currentRows) };

  const last = db
    .prepare('SELECT id, through_year FROM year_closeouts WHERE user_id = ? ORDER BY id DESC LIMIT 1')
    .get(userId);

  return { years: yearStats, current, last_closeout: last || null };
}

// What a close-out through `year` WOULD do. Nothing is changed.
function preview(db, userId, year) {
  const end = `${year}-12-31`;
  const rows = db
    .prepare(
      `SELECT p.id, p.symbol, ${CLOSE_DATE_SQL} AS close_date FROM positions p
       WHERE p.user_id = ? AND p.archived_year IS NULL AND p.status = 'closed'
         AND ${CLOSE_DATE_SQL} <= ?`
    )
    .all(userId, end);

  const byYear = {};
  for (const r of rows) {
    const y = parseInt(String(r.close_date).slice(0, 4), 10) || year;
    (byYear[y] = byYear[y] || []).push(r);
  }

  const openCount = db
    .prepare("SELECT COUNT(*) AS c FROM positions WHERE user_id = ? AND archived_year IS NULL AND status = 'open'")
    .get(userId).c;
  const laterClosed = db
    .prepare(
      `SELECT COUNT(*) AS c FROM positions p
       WHERE p.user_id = ? AND p.archived_year IS NULL AND p.status = 'closed' AND ${CLOSE_DATE_SQL} > ?`
    )
    .get(userId, end).c;

  return {
    through_year: year,
    positions_to_archive: rows.length,
    realized_pl: round2(rows.reduce((s, r) => s + positionNet(db, r.id), 0)),
    by_year: Object.keys(byYear)
      .sort()
      .map((y) => ({ year: Number(y), positions: byYear[y].length })),
    open_carried_over: openCount,
    closed_after_year_end: laterClosed,
  };
}

function closeOut(db, userId, year) {
  const end = `${year}-12-31`;
  const run = db.transaction(() => {
    const info = db.prepare('INSERT INTO year_closeouts (user_id, through_year) VALUES (?, ?)').run(userId, year);
    const id = info.lastInsertRowid;
    const res = db
      .prepare(
        `UPDATE positions SET
           archived_year = CAST(substr(COALESCE(closed_at, (SELECT MAX(t.trade_date) FROM trades t WHERE t.position_id = positions.id), opened_at), 1, 4) AS INTEGER),
           archive_id = ?
         WHERE user_id = ? AND archived_year IS NULL AND status = 'closed'
           AND COALESCE(closed_at, (SELECT MAX(t.trade_date) FROM trades t WHERE t.position_id = positions.id), opened_at) <= ?`
      )
      .run(id, userId, end);
    return { closeout_id: Number(id), archived: res.changes };
  });
  return run();
}

// Undo only the most recent close-out.
function undoLast(db, userId) {
  const run = db.transaction(() => {
    const last = db
      .prepare('SELECT id, through_year FROM year_closeouts WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(userId);
    if (!last) return null;
    const res = db
      .prepare('UPDATE positions SET archived_year = NULL, archive_id = NULL WHERE user_id = ? AND archive_id = ?')
      .run(userId, last.id);
    db.prepare('DELETE FROM year_closeouts WHERE id = ?').run(last.id);
    return { through_year: last.through_year, restored: res.changes };
  });
  return run();
}

module.exports = { overview, preview, closeOut, undoLast, currentTradeCount, statsFor };
