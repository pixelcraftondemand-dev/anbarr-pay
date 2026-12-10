import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';
import { SUPABASE_ROOT_CA } from './supabaseCa.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export type AppDrizzleDb = NodePgDatabase<typeof schema>;

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      port: Number(process.env.SQL_PORT || 5432),
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      // SQL_SSL=true encrypts the connection and verifies it against the Supabase root certificate.
      ssl: process.env.SQL_SSL === 'true' ? { ca: SUPABASE_ROOT_CA, rejectUnauthorized: true } : undefined,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db: AppDrizzleDb = drizzle(pool, { schema });
export { pool };
