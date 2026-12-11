# Database migrations

Plain Postgres SQL (PG 14+), no ORM.

## Naming

`NNNN_snake_case.sql` (e.g. `0001_initial_schema.sql`). Files are applied in
numeric order, are append-only, and an applied migration must never be edited —
add a new one instead.

## Applying

A human applies a migration manually, against a database they choose (e.g. their
own Neon branch):

```
psql "$DATABASE_URL" -f db/migrations/0001_initial_schema.sql
```

**CI and agents never run migrations.**

## Fixtures

Any future fixtures go under `db/fixtures/` and must be marked
`-- TEST FIXTURE — not real data`.
