// Supabase project of the shop (see README.md).
// If both values are empty the shop runs in DEMO mode: demo goods, and every change
// (orders, products, settings) is kept only in this browser.
export const CONFIG = {
  // https://<project-ref>.supabase.co
  SUPABASE_URL: 'https://rwwbxwaihazlxlktugrc.supabase.co',
  // Project Settings → API Keys → publishable key (it is public, safe to put here)
  SUPABASE_KEY: 'sb_publishable_FCZtU-KEd5T0zSPDBpKNMQ_mzTtvYmm',
  // Name of the Edge Function (supabase/functions/shop)
  FUNCTION: 'shop',
  // Optional logo image for the header (a wide wordmark works best). Empty = shop name from the settings.
  LOGO: 'img/logo.png',
};
