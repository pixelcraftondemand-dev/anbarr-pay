/**
 * The business details shown on the Help, Terms and Privacy pages. Fill these in before
 * the pages go live; an empty contact is simply not shown.
 */
export const COMPANY = {
  /** The registered company that runs Anbarr Pay, e.g. "Anbarr Pay (SL) Ltd". */
  legalName: 'Anbarr Pay',
  /** Registered address. */
  address: 'Freetown, Sierra Leone',
  /** Support email, e.g. "support@anbarrpay.com". */
  supportEmail: '',
  /** Support phone in international form, e.g. "+23276000000". */
  supportPhone: '',
  /** WhatsApp number in international form without "+", e.g. "23276000000". */
  whatsapp: '',
  /** When people can reach a person, e.g. "Monday to Saturday, 8am to 8pm". */
  supportHours: '',
  /** The date the Terms and Privacy pages last changed. */
  policiesUpdated: '16 December 2026',
};

/**
 * How long payment records and ID checks are kept after an account is deleted. Chosen by the owner
 * (the usual international minimum); have a lawyer confirm it against Sierra Leone's law.
 */
export const RECORDS_KEPT_YEARS = 5;

export const hasSupportContact = Boolean(COMPANY.supportEmail || COMPANY.supportPhone || COMPANY.whatsapp);
