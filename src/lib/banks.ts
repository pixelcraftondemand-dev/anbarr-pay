export interface BankPreset {
  code: string;
  name: string;
  shortName: string;
  swift: string;
}

export const BANK_DIRECTORY: readonly BankPreset[] = [
  {
    code: 'RCBL',
    name: 'Rokel Commercial Bank',
    shortName: 'Rokel Bank',
    swift: 'RCBKSLLF',
  },
  {
    code: 'SLCB',
    name: 'Sierra Leone Commercial Bank',
    shortName: 'SLCB',
    swift: 'SLCBSLFR',
  },
  {
    code: 'ECOB',
    name: 'Ecobank Sierra Leone',
    shortName: 'Ecobank SL',
    swift: 'ECOCSLFR',
  },
  {
    code: 'UBAS',
    name: 'UBA Sierra Leone',
    shortName: 'UBA SL',
    swift: 'UNAFSLFR',
  },
  {
    code: 'GTBS',
    name: 'Guaranty Trust Bank (GTBank SL)',
    shortName: 'GTBank SL',
    swift: 'GTBISLFR',
  },
  {
    code: 'ZENB',
    name: 'Zenith Bank Sierra Leone',
    shortName: 'Zenith Bank',
    swift: 'ZEIBSLFR',
  },
  {
    code: 'ACCS',
    name: 'Access Bank Sierra Leone',
    shortName: 'Access Bank',
    swift: 'ABNGSLFR',
  },
  {
    code: 'BLMB',
    name: 'Bloom Bank Africa Sierra Leone',
    shortName: 'Bloom Bank',
    swift: 'BLOMSLFR',
  },
  {
    code: 'VSTB',
    name: 'Vista Bank Sierra Leone',
    shortName: 'Vista Bank',
    swift: 'FMBCSLFR',
  },
  {
    code: 'CUSTOM',
    name: 'Other Commercial Bank',
    shortName: 'Other Bank',
    swift: '',
  },
];

export const KYC_DOCUMENT_LABELS: Record<
  'nin' | 'passport' | 'drivers_license' | 'business_reg',
  string
> = {
  nin: 'National ID (NIN)',
  passport: 'International Passport',
  drivers_license: "Driver's License",
  business_reg: 'OARG Business Registration',
};
