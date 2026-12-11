import { neon } from '@neondatabase/serverless'

export function getDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const url = env.DATABASE_URL
  if (!url || url.trim() === '') {
    throw new Error(
      'DATABASE_URL is not set. Copy env.example to .env.local and add your Neon connection string.',
    )
  }
  return url
}

export function getDb() {
  return neon(getDatabaseUrl())
}
