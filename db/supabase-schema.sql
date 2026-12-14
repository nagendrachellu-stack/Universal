-- Optional durable state table for Vercel production deployment via Supabase.
-- Run this SQL once in Supabase SQL Editor and set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + TOKEN_SECRET in Vercel Environment Variables.

CREATE TABLE IF NOT EXISTS public.uef_app_state (
  id TEXT PRIMARY KEY,
  state_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security and block all direct anon/authenticated client access.
-- Only the server backend using SUPABASE_SERVICE_ROLE_KEY accesses this table.
ALTER TABLE public.uef_app_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.uef_app_state FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "deny_client_access" ON public.uef_app_state;
CREATE POLICY "deny_client_access"
  ON public.uef_app_state
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);
