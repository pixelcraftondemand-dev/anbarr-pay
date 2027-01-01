/**
 * Screens that exist but have no working server side yet. Customers see a calm
 * "Coming soon" instead of a form that fails. Turn one on once its API is live.
 */
export const FEATURES: Record<'airtimeTopUp' | 'billPayments' | 'fundraisers' | 'insurance' | 'linkedBanks' | 'microfinance' | 'newCards' | 'osusu', boolean> = {
  airtimeTopUp: false,
  // No EDSA, NRA or GUMA company is connected: a payment would leave the wallet and reach nobody.
  billPayments: false,
  fundraisers: true,
  // Needs a licensed insurer behind it.
  insurance: false,
  linkedBanks: false,
  // Needs a licensed lender behind it.
  microfinance: false,
  newCards: false,
  osusu: true,
};
