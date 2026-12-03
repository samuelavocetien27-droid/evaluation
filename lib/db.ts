import postgres from 'postgres';

const g = globalThis as any;
export function db(): any {
  if (!g.__sql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL non configurée');
    const local = /localhost|127\.0\.0\.1/.test(url);
    g.__sql = postgres(url, {
      prepare: false, // requis par le "transaction pooler" de Supabase
      max: Number(process.env.DB_POOL || 3),
      idle_timeout: 20,
      connect_timeout: 15,
      ssl: local ? false : 'require',
      types: { numeric: { to: 1700, from: [1700], serialize: String, parse: Number } },
    });
  }
  return g.__sql;
}

export async function setting(sql: any, key: string): Promise<any> {
  const [r] = await sql`select value from settings where key = ${key}`;
  return r?.value;
}
export async function putSetting(sql: any, key: string, value: any) {
  await sql`insert into settings values (${key}, ${sql.json(value)})
    on conflict (key) do update set value = excluded.value`;
}
export async function log(sql: any, actor: string, action: string, details: any = {}) {
  await sql`insert into audit (actor, action, details) values (${actor}, ${action}, ${sql.json(details)})`;
}
