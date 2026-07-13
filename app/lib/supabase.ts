import { createClient } from "@supabase/supabase-js";

// The publishable key is intentionally safe to ship in browser/desktop clients.
// Database access is enforced by Supabase Auth plus row-level security policies.
export const BAHAR_WORKSPACE_ID = "b4c0ffee-0000-4000-8000-000000000001";

export const supabase = createClient(
  "https://czvvpavhuuaiadymymnc.supabase.co",
  "sb_publishable_ugh2-nNPbLnfyywSn9kBvQ_iqPnSUP8",
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  },
);
