// A stand-in for the Worker's D1 binding, on Node's built-in SQLite, so that unit tests
// can run the Worker's own SQL and route handlers without a server: prepare, bind,
// first, all, run and batch, with D1's result shapes. Like D1, a batch is one
// transaction. Every statement run is recorded in `statements`, so a test can count
// what a request costs and see which columns it read.

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without the built-in SQLite module: the tests that need it skip themselves.
}

/** For `describe`/`test` options: skips when node:sqlite is missing. */
export const NEEDS_SQLITE = { skip: DatabaseSync ? false : 'node:sqlite is not available in this version of Node' };

// D1 stores a whole JavaScript number as an INTEGER; node:sqlite would make it a REAL.
const toSqlite = (value) => (Number.isInteger(value) ? BigInt(value) : value);

class Statement {
  #database;
  #params;

  constructor(database, sql, params) {
    this.#database = database;
    this.sql = sql;
    this.#params = params;
  }

  bind(...params) {
    return new Statement(this.#database, this.sql, params);
  }

  /** Runs the statement now and returns D1's `{ results, meta: { changes } }`. */
  execute() {
    return this.#database.execute(this.sql, this.#params);
  }

  async first() {
    return this.execute().results[0] ?? null;
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }
}

export class SqliteD1 {
  constructor(connection = new DatabaseSync(':memory:')) {
    this.connection = connection;
    /** The SQL of every statement run, in order. */
    this.statements = [];
  }

  prepare(sql) {
    return new Statement(this, sql, []);
  }

  async batch(statements) {
    this.connection.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.execute());
      this.connection.exec('COMMIT');
      return results;
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }

  execute(sql, params) {
    this.statements.push(sql);
    const changesBefore = this.#totalChanges();
    const rows = this.connection.prepare(sql).all(...params.map(toSqlite));
    return { results: rows.map((row) => ({ ...row })), meta: { changes: this.#totalChanges() - changesBefore } };
  }

  /** Runs SQL directly, outside the record: for setting a test up and looking at the result. */
  exec(sql) {
    this.connection.exec(sql);
  }

  /** Rows of a query run directly, outside the record. */
  rows(sql, ...params) {
    return this.connection.prepare(sql).all(...params.map(toSqlite)).map((row) => ({ ...row }));
  }

  #totalChanges() {
    return this.connection.prepare('SELECT total_changes() AS changes').get().changes;
  }
}
