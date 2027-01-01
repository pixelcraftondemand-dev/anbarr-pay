import { RECORDS_KEPT_YEARS } from '../config/company';

/** What deleting an account removes and keeps, said the same way in the app and on /delete-account. */
export const DELETION_REMOVES = [
  'Your email, password, PIN and fingerprint sign-in, on every phone',
  'Saved people, meters, cards and payment links',
  'Your shop listings and shop connections',
  'Your fundraiser pages, with their stories and photos',
  'Your messages to us and the answers',
];

export const DELETION_KEEPS = [
  'Your payments: amounts, dates, who paid whom and the phone numbers used',
  'Your name, @name and phone number, so each payment can be matched to a person',
  'Your ID details and photos, if you sent them',
];

export const KEPT_FOR = `${RECORDS_KEPT_YEARS} years`;
