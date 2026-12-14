-- Jalankan query ini di Supabase Dashboard -> SQL Editor
-- untuk mengaktifkan penyimpanan cloud otomatis bagi Bot AI Zoom (Jadwal, Arsip Notula B15M, & Config)

CREATE TABLE IF NOT EXISTS public.bot_kv_store (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Jika menggunakan SUPABASE_SERVICE_ROLE_KEY, RLS otomatis di-bypass.
-- Jika menggunakan SUPABASE_ANON_KEY, pastikan policy berikut diaktifkan atau RLS dinonaktifkan:
ALTER TABLE public.bot_kv_store DISABLE ROW LEVEL SECURITY;
