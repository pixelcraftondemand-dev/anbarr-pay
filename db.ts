import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

declare global {
  var _postgresPool: Pool | undefined;
}

/**
 * Creates or returns the singleton PostgreSQL connection pool for Cloud SQL
 * using the platform-provided SQL_* environment variables (object method).
 * Connections are established lazily when queries execute (no startup probes).
 */
export function createPool(): Pool {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      allowExitOnIdle: true,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle Cloud SQL pool client:', err);
    });
  }

  return global._postgresPool;
}

export const pool: Pool = createPool();

/**
 * Executes a parameterized SQL query against the shared connection pool
 * and translates low-level driver errors into sanitized application errors.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    console.error('Cloud SQL query failed:', err);
    throw new Error('Database query failed. Please try again later.', { cause: err });
  }
}

/**
 * Runs a unit of work inside a PostgreSQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK`),
 * guaranteeing the pooled client is released cleanly in all outcomes.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('Cloud SQL transaction rollback failed:', rollbackErr);
    }
    if (err instanceof Error && err.message.startsWith('Database ')) {
      throw err;
    }
    console.error('Cloud SQL transaction failed:', err);
    throw new Error('Database transaction failed. Please try again later.', { cause: err });
  } finally {
    client.release();
  }
}

/**
 * Gracefully drains and closes the shared connection pool on server shutdown.
 */
export async function closePool(): Promise<void> {
  if (global._postgresPool) {
    const activePool = global._postgresPool;
    global._postgresPool = undefined;
    await activePool.end();
  }
}

export default pool;
