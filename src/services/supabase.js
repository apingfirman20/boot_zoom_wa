/**
 * Service sinkronisasi cloud opsional ke Supabase (via PostgREST API native fetch, tanpa library tambahan).
 * Menyimpan jadwal meeting, arsip notula B15M, progres action items, dan konfigurasi Google Sheets Master
 * agar data tetap aman 100% walaupun pindah hosting atau redeploy tanpa Persistent Volume.
 *
 * Cara aktifkan:
 * 1. Jalankan SQL di file `supabase-schema.sql` pada Supabase SQL Editor.
 * 2. Isi SUPABASE_URL dan SUPABASE_KEY (service_role atau anon key) di .env / Railway Variables.
 */

const TABLE_NAME = process.env.SUPABASE_KV_TABLE || 'bot_kv_store';

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  return { url, key };
}

export function isSupabaseConfigured() {
  const { url, key } = getSupabaseConfig();
  return Boolean(url && key);
}

/**
 * Mengambil nilai JSON berdasarkan key dari tabel `bot_kv_store` di Supabase.
 * @param {string} key
 * @returns {Promise<any|null>}
 */
export async function supabaseGetKV(key) {
  if (!isSupabaseConfigured() || !key) return null;
  const { url, key: apiKey } = getSupabaseConfig();

  try {
    const res = await fetch(`${url}/rest/v1/${encodeURIComponent(TABLE_NAME)}?key=eq.${encodeURIComponent(key)}&select=value`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json'
      }
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (Array.isArray(rows) && rows.length > 0) {
      return rows[0].value ?? null;
    }
    return null;
  } catch (err) {
    console.warn(`⚠️ Supabase GET (${key}) warning:`, err.message);
    return null;
  }
}

/**
 * Menyimpan / upsert nilai JSON ke tabel `bot_kv_store` di Supabase.
 * @param {string} key
 * @param {any} value
 * @returns {Promise<boolean>}
 */
export async function supabaseSetKV(key, value) {
  if (!isSupabaseConfigured() || !key) return false;
  const { url, key: apiKey } = getSupabaseConfig();

  try {
    const res = await fetch(`${url}/rest/v1/${encodeURIComponent(TABLE_NAME)}?on_conflict=key`, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify({
        key,
        value,
        updated_at: new Date().toISOString()
      })
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      console.warn(`⚠️ Supabase SET (${key}) gagal (${res.status}):`, errTxt.slice(0, 150));
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`⚠️ Supabase SET (${key}) warning:`, err.message);
    return false;
  }
}

