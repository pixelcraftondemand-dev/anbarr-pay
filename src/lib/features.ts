/**
 * Screens that exist but have no working server side yet. Customers see a calm
 * "Coming soon" instead of a form that fails. Turn one on once its API is live.
 */
export const FEATURES: Record<'airtimeTopUp' | 'fundraisers' | 'linkedBanks' | 'newCards', boolean> = {
  airtimeTopUp: false,
  fundraisers: false,
  linkedBanks: false,
  newCards: false,
};
