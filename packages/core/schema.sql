-- Contra (Context Around Transactions) — Canonical Relational Schema
-- Compatible with SQLite (sql.js / Capacitor) and MySQL 8+

CREATE TABLE IF NOT EXISTS accounts (
    id            TEXT PRIMARY KEY,
    owner         TEXT NOT NULL CHECK (owner IN ('Mudit', 'Aditi', 'Arth')),
    category      TEXT NOT NULL CHECK (category IN ('Retirement', 'Non-Retirement', 'Education')),
    tax_treatment TEXT NOT NULL DEFAULT 'TAXABLE' CHECK (tax_treatment IN ('PRE_TAX', 'TAX_FREE', 'TAXABLE')),
    name          TEXT NOT NULL,
    notes         TEXT,
    created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    tx_date         TEXT NOT NULL, -- YYYY-MM-DD
    tx_type         TEXT NOT NULL CHECK (tx_type IN (
                        'OPENING_LOT', 'BUY', 'SELL',
                        'DIVIDEND', 'DRIP',
                        'TRANSFER_IN', 'TRANSFER_OUT',
                        'MARGIN_DRAW', 'MARGIN_INTEREST',
                        'FEE', 'SPLIT'
                    )),
    ticker          TEXT,          -- NULL for pure cash/margin events
    shares          DECIMAL(16, 6) NOT NULL DEFAULT 0,
    price_per_share DECIMAL(16, 4) NOT NULL DEFAULT 0,
    fees            DECIMAL(12, 2) NOT NULL DEFAULT 0,
    cash_impact     DECIMAL(16, 2) NOT NULL, -- Signed: +cash in, -cash out
    lot_method      TEXT NOT NULL DEFAULT 'FIFO' CHECK (lot_method IN ('FIFO', 'LIFO', 'SPEC_ID')),
    tx_fingerprint  TEXT NOT NULL UNIQUE,
    notes           TEXT
);

CREATE TABLE IF NOT EXISTS tax_lots (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id           TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    open_tx_id           INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    ticker               TEXT NOT NULL,
    open_date            TEXT NOT NULL,
    original_shares      DECIMAL(16, 6) NOT NULL,
    remaining_shares     DECIMAL(16, 6) NOT NULL,
    cost_basis_per_share DECIMAL(16, 4) NOT NULL
);

CREATE TABLE IF NOT EXISTS lot_disposals (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    sell_tx_id       INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tax_lot_id       INTEGER NOT NULL REFERENCES tax_lots(id) ON DELETE CASCADE,
    shares_sold      DECIMAL(16, 6) NOT NULL,
    cost_basis_total DECIMAL(16, 2) NOT NULL,
    proceeds_total   DECIMAL(16, 2) NOT NULL,
    realized_gl      DECIMAL(16, 2) NOT NULL,
    holding_term     TEXT NOT NULL CHECK (holding_term IN ('SHORT', 'LONG')),
    is_wash_sale     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS security_prices (
    ticker       TEXT NOT NULL,
    price_date   TEXT NOT NULL, -- YYYY-MM-DD
    price        DECIMAL(16, 4) NOT NULL,
    PRIMARY KEY (ticker, price_date)
);

CREATE TABLE IF NOT EXISTS valuation_snapshots (
    snap_date  TEXT NOT NULL, -- YYYY-MM-DD
    owner      TEXT NOT NULL,
    category   TEXT NOT NULL,
    cash       DECIMAL(16, 2) NOT NULL,
    equities   DECIMAL(16, 2) NOT NULL,
    PRIMARY KEY (snap_date, owner, category)
);

CREATE TABLE IF NOT EXISTS holdings_truth (
    account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ticker        TEXT NOT NULL,
    target_shares DECIMAL(16, 6) NOT NULL,
    as_of_date    TEXT NOT NULL, -- YYYY-MM-DD
    PRIMARY KEY (account_id, ticker)
);

CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tx_account_date ON transactions(account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_tx_ticker_date ON transactions(ticker, tx_date);
CREATE INDEX IF NOT EXISTS idx_lots_account_open ON tax_lots(account_id, remaining_shares);