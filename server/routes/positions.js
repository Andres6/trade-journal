const express = require('express');
const db = require('../db');
const yearArchive = require('../lib/yearArchive');

const router = express.Router();

function extractExpirationDate(structure) {
  // Extract expiration date from structure like "BACKRATIO SPY 100 18 SEP 26 730/700 PUT"
  // Expected format: digit(s) MONTH digit(s) followed by optional space and more content
  // Match patterns like "18 SEP 26", "21 AUG 22", etc.
  const match = structure.match(/\b(\d{1,2})\s+([A-Z]{3})\s+(\d{2})\b/);
  if (match) {
    return `${match[1]} ${match[2]} ${match[3]}`;
  }
  return null;
}

function computePositionTotals(positionId) {
  const trades = db
    .prepare('SELECT * FROM trades WHERE position_id = ? ORDER BY trade_date ASC, id ASC')
    .all(positionId);
  let running = 0;
  const withCostBasis = trades.map((t) => {
    running += t.net;
    return { ...t, cost_basis: running };
  });
  return { trades: withCostBasis, realized_or_running: running };
}

// GET /api/positions?status=open|closed[&year=2025]
// Without `year` this returns the CURRENT period (archived positions are left
// out). With `year` it returns the positions archived into that year.
router.get('/', (req, res) => {
  const { status } = req.query;
  const userId = req.session.userId;
  const year = parseInt(req.query.year, 10);
  const scope = Number.isInteger(year) ? 'archived_year = ?' : 'archived_year IS NULL';
  const params = Number.isInteger(year) ? [userId, year] : [userId];
  let rows;
  if (status === 'open' || status === 'closed') {
    rows = db
      .prepare(`SELECT * FROM positions WHERE user_id = ? AND ${scope} AND status = ? ORDER BY opened_at DESC`)
      .all(...params, status);
  } else {
    rows = db
      .prepare(`SELECT * FROM positions WHERE user_id = ? AND ${scope} ORDER BY opened_at DESC`)
      .all(...params);
  }

  const withTotals = rows.map((p) => {
    const { realized_or_running } = computePositionTotals(p.id);
    const tradeCount = db
      .prepare('SELECT COUNT(*) AS c FROM trades WHERE position_id = ?')
      .get(p.id).c;
    
    // Get the earliest trade date for this position
    const earliestTrade = db
      .prepare('SELECT trade_date, structure FROM trades WHERE position_id = ? ORDER BY trade_date ASC LIMIT 1')
      .get(p.id);
    
    // Get the most recent trade date for this position
    const latestTrade = db
      .prepare('SELECT MAX(trade_date) AS d FROM trades WHERE position_id = ?')
      .get(p.id);

    let actualOpenedAt = p.opened_at;
    let expirationDate = null;
    if (earliestTrade) {
      actualOpenedAt = earliestTrade.trade_date;
      expirationDate = extractExpirationDate(earliestTrade.structure);
    }
    
    return { 
      ...p, 
      net_total: realized_or_running, 
      trade_count: tradeCount,
      opened_at: actualOpenedAt,
      expiration_date: expirationDate,
      last_trade_date: latestTrade ? latestTrade.d : null
    };
  });
  res.json(withTotals);
});

// GET /api/positions/summary  (dashboard KPIs)
router.get('/summary', (req, res) => {
  const userId = req.session.userId;
  
  // Get all open positions
  const openPositions = db
    .prepare("SELECT id FROM positions WHERE user_id = ? AND archived_year IS NULL AND status = 'open'")
    .all(userId);

  const openTradesCount = openPositions.length;

  const totalPositions = db
    .prepare('SELECT COUNT(*) AS c FROM positions WHERE user_id = ? AND archived_year IS NULL')
    .get(userId).c;

  // Trades dated after the last closed-out year (everything, if none yet).
  const totalTrades = yearArchive.currentTradeCount(db, userId);

  // Calculate Unrealized P/L from open positions
  let unrealizedPL = 0;
  for (const p of openPositions) {
    const { realized_or_running } = computePositionTotals(p.id);
    unrealizedPL += realized_or_running;
  }

  // Calculate Realized P/L and Win Rate from closed positions
  const closedIds = db
    .prepare("SELECT id FROM positions WHERE user_id = ? AND archived_year IS NULL AND status = 'closed'")
    .all(userId)
    .map((r) => r.id);
  
  let realizedPL = 0;
  let wins = 0;
  for (const id of closedIds) {
    const { realized_or_running } = computePositionTotals(id);
    realizedPL += realized_or_running;
    if (realized_or_running > 0) wins += 1;
  }
  const winRate = closedIds.length ? Math.round((wins / closedIds.length) * 1000) / 10 : null;

  res.json({
    open_positions: openTradesCount,
    total_positions: totalPositions,
    total_trades: totalTrades,
    realized_pl: Math.round(realizedPL * 100) / 100,
    unrealized_pl: Math.round(unrealizedPL * 100) / 100,
    closed_positions: closedIds.length,
    win_rate: winRate,
  });
});

// ---- Year close-out / prior years (these must stay above /:id) ----

// GET /api/positions/years  -> prior-year stats, current-period stats, last close-out
router.get('/years', (req, res) => {
  res.json(yearArchive.overview(db, req.session.userId));
});

function parseYear(v) {
  const y = parseInt(v, 10);
  return Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : null;
}

// GET /api/positions/archive-preview?year=2026  -> what a close-out would do (changes nothing)
router.get('/archive-preview', (req, res) => {
  const year = parseYear(req.query.year);
  if (!year) return res.status(400).json({ error: 'A valid year is required' });
  res.json(yearArchive.preview(db, req.session.userId, year));
});

// POST /api/positions/archive  { year }
router.post('/archive', (req, res) => {
  const year = parseYear(req.body?.year);
  if (!year) return res.status(400).json({ error: 'A valid year is required' });
  const result = yearArchive.closeOut(db, req.session.userId, year);
  res.json({ ok: true, through_year: year, ...result });
});

// POST /api/positions/unarchive  -> undo the most recent close-out
router.post('/unarchive', (req, res) => {
  const result = yearArchive.undoLast(db, req.session.userId);
  if (!result) return res.status(404).json({ error: 'Nothing to undo' });
  res.json({ ok: true, ...result });
});

// GET /api/positions/:id
router.get('/:id', (req, res) => {
  const position = db
    .prepare('SELECT * FROM positions WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.session.userId);
  if (!position) return res.status(404).json({ error: 'Position not found' });
  const { trades, realized_or_running } = computePositionTotals(position.id);
  
  // Get the earliest trade date and extract expiration
  let actualOpenedAt = position.opened_at;
  let expirationDate = null;
  if (trades.length > 0) {
    actualOpenedAt = trades[0].trade_date;
    expirationDate = extractExpirationDate(trades[0].structure);
  }
  
  res.json({ 
    ...position, 
    trades, 
    net_total: realized_or_running,
    opened_at: actualOpenedAt,
    expiration_date: expirationDate
  });
});

// POST /api/positions  { symbol, opened_at, comment }
router.post('/', (req, res) => {
  const { symbol, opened_at, comment } = req.body || {};
  if (!symbol) return res.status(400).json({ error: 'symbol is required' });
  const openedAt = opened_at || new Date().toISOString().slice(0, 10);
  const info = db
    .prepare('INSERT INTO positions (symbol, opened_at, comment, user_id) VALUES (?, ?, ?, ?)')
    .run(symbol.toUpperCase(), openedAt, comment || null, req.session.userId);
  const position = db.prepare('SELECT * FROM positions WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(position);
});

// PATCH /api/positions/:id  { status, comment, closing_remarks, closed_at }
router.patch('/:id', (req, res) => {
  const position = db
    .prepare('SELECT * FROM positions WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.session.userId);
  if (!position) return res.status(404).json({ error: 'Position not found' });

  const { status, comment, closing_remarks, closed_at, symbol } = req.body || {};
  const next = {
    status: status ?? position.status,
    comment: comment ?? position.comment,
    closing_remarks: closing_remarks ?? position.closing_remarks,
    symbol: symbol ? symbol.toUpperCase() : position.symbol,
    closed_at:
      status === 'closed'
        ? closed_at || position.closed_at || new Date().toISOString().slice(0, 10)
        : status === 'open'
        ? null
        : position.closed_at,
  };

  db.prepare(
    `UPDATE positions SET status = ?, comment = ?, closing_remarks = ?, symbol = ?, closed_at = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(next.status, next.comment, next.closing_remarks, next.symbol, next.closed_at, position.id);

  // Re-opening a position that was archived puts it back in the current period.
  if (next.status === 'open' && position.archived_year) {
    db.prepare('UPDATE positions SET archived_year = NULL, archive_id = NULL WHERE id = ?').run(position.id);
  }

  res.json(db.prepare('SELECT * FROM positions WHERE id = ?').get(position.id));
});

// DELETE /api/positions/:id
router.delete('/:id', (req, res) => {
  const position = db
    .prepare('SELECT id FROM positions WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.session.userId);
  if (!position) return res.status(404).json({ error: 'Position not found' });
  db.prepare('DELETE FROM positions WHERE id = ?').run(position.id);
  res.json({ ok: true });
});

module.exports = router;