// =====================================================================
//  Settings — the only file you need to edit before deploying.
// =====================================================================
export const CONFIG = {
  // Name shown in the header and in link previews
  APP_NAME: 'Digits by Hand',

  // Supabase > Project Settings > API (or "Connect" button):
  //   SUPABASE_URL = Project URL
  //   SUPABASE_KEY = anon public key (eyJ...) OR publishable key (sb_publishable_...)
  // NEVER put the service_role / secret key here: this file is public.
  // While these still contain "YOUR-", the app runs in DEMO mode
  // (drawings are kept in your own browser only, nothing is sent).
  SUPABASE_URL: 'https://kiyusnriajrizmzweqmx.supabase.co',
  SUPABASE_KEY: 'sb_publishable_r0xgEJR9KvYXQ4x52BTLtw_e3UcoIeD',

  // Collection rounds. The first one is used by default.
  // Share  https://your-site/?c=test2  to collect the 2nd independent test set (Step 6).
  CAMPAIGNS: ['round1', 'test2'],

  // Folder name of each round inside the exported ZIP (matches the notebook paths)
  EXPORT_FOLDERS: {
    round1: 'dataset_groupX',
    test2: 'dataset_groupX_test2',
  },

  // Small line in the footer (who you are)
  TEAM_LINE: 'Made by university students for a deep learning class project.',
};

export function isDemo() {
  return !CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_KEY ||
    CONFIG.SUPABASE_URL.includes('YOUR-') || CONFIG.SUPABASE_KEY.includes('YOUR-');
}

export function getCampaign() {
  const c = new URLSearchParams(location.search).get('c');
  return c && CONFIG.CAMPAIGNS.includes(c) ? c : CONFIG.CAMPAIGNS[0];
}

export function folderFor(campaign) {
  return CONFIG.EXPORT_FOLDERS[campaign] || `dataset_${campaign}`;
}
