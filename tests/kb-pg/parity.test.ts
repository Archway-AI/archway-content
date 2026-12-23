import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { KB_TABLES, freshDatabase, psql, sqlFile } from './pg.ts'

const db = 'kb_parity'

// Columns that exist on one side only, by design.
const PG_ONLY = ['kb_law_chunks.tsv'] // FTS5 tables replace the stored tsvector
const SQLITE_ONLY = ['kb_edges.dst_pod', 'kb_edges.src_pod'] // virtual columns feeding the boundary CHECK

describe('PG 18 and SQLite mirror describe the same tables and columns', () => {
  before(() => freshDatabase(db))

  it('matches column names table by table, apart from the listed by-design differences', () => {
    const pg = psql(
      `SELECT table_name || '.' || column_name FROM information_schema.columns
       WHERE table_schema = 'kb' ORDER BY 1`,
      { db, user: 'postgres' }
    ).map((r) => r[0])

    const lite = new DatabaseSync(':memory:')
    lite.exec(sqlFile('sqlite_kb_core.sql'))
    const sqlite = KB_TABLES.flatMap((t) =>
      lite.prepare(`SELECT name FROM pragma_table_xinfo(?)`).all(t).map((r: any) => `${t}.${r.name}`)
    ).sort()

    assert.deepEqual(
      pg.filter((c) => !PG_ONLY.includes(c)),
      sqlite.filter((c) => !SQLITE_ONLY.includes(c)).sort()
    )
    for (const c of PG_ONLY) assert.ok(pg.includes(c), `stale PG_ONLY entry ${c}`)
    for (const c of SQLITE_ONLY) assert.ok(sqlite.includes(c), `stale SQLITE_ONLY entry ${c}`)
  })
})
