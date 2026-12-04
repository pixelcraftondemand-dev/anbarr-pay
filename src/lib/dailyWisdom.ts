export interface WisdomQuote {
  quote: string;
  author: string;
}

const DAILY_WISDOM_QUOTES: WisdomQuote[] = [
  {
    quote: 'Do not save what is left after spending; instead spend what is left after saving.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Rule No. 1: Never lose money. Rule No. 2: Never forget Rule No. 1.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Risk comes from not knowing what you are doing.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Price is what you pay. Value is what you get.',
    author: 'Warren Buffett',
  },
  {
    quote: 'The big money is not in the buying and the selling, but in the waiting.',
    author: 'Charlie Munger',
  },
  {
    quote: 'Spend each day trying to be a little wiser than you were when you woke up.',
    author: 'Charlie Munger',
  },
  {
    quote: 'It is not how much money you make, but how much money you keep.',
    author: 'Robert Kiyosaki',
  },
  {
    quote: 'Wealth is what you don’t see: the cars not purchased, the clothes forgone, the flexibility saved.',
    author: 'Morgan Housel',
  },
  {
    quote: 'Controlling your time is the highest dividend money pays.',
    author: 'Morgan Housel',
  },
  {
    quote: 'Know what you own, and know why you own it.',
    author: 'Peter Lynch',
  },
  {
    quote: 'Time is your friend; impulse is your enemy.',
    author: 'John C. Bogle',
  },
  {
    quote: 'The intelligent investor is a realist who sells to optimists and buys from pessimists.',
    author: 'Benjamin Graham',
  },
  {
    quote: 'An investment in knowledge pays the best interest.',
    author: 'Benjamin Franklin',
  },
  {
    quote: 'Beware of little expenses; a small leak will sink a great ship.',
    author: 'Benjamin Franklin',
  },
  {
    quote: 'Someone is sitting in the shade today because someone planted a tree a long time ago.',
    author: 'Warren Buffett',
  },
  {
    quote: 'You can’t make a good deal with a bad person.',
    author: 'Warren Buffett',
  },
  {
    quote: 'The most important quality for an investor is temperament, not intellect.',
    author: 'Warren Buffett',
  },
  {
    quote: 'It takes 20 years to build a reputation and five minutes to ruin it.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Cash combined with courage in a time of crisis is priceless.',
    author: 'Warren Buffett',
  },
  {
    quote: 'He who lives without discipline dies without honor; steady habits build lasting capital.',
    author: 'Howard Marks',
  },
  {
    quote: 'You can’t predict. You can prepare.',
    author: 'Howard Marks',
  },
  {
    quote: 'Pain plus reflection equals progress.',
    author: 'Ray Dalio',
  },
  {
    quote: 'Diversifying well is the most important thing you need to do in order to invest well.',
    author: 'Ray Dalio',
  },
  {
    quote: 'Never depend on a single income. Build a second reserve before you need it.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Chains of habit are too light to be felt until they are too heavy to be broken.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Opportunities come infrequently. When it rains gold, put out the bucket, not the thimble.',
    author: 'Warren Buffett',
  },
  {
    quote: 'Every dollar you save today is an employee working for your tomorrow.',
    author: 'Morgan Housel',
  },
  {
    quote: 'The essence of portfolio management is the management of risks, not the management of returns.',
    author: 'Benjamin Graham',
  },
  {
    quote: 'Simplicity is the master key to financial clarity.',
    author: 'John C. Bogle',
  },
  {
    quote: 'Show me the incentive and I will show you the outcome.',
    author: 'Charlie Munger',
  },
];

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDailyWisdom(date: Date = new Date()): WisdomQuote {
  const localMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNumber = Math.floor(localMidnight.getTime() / 86_400_000);
  const index = ((dayNumber % DAILY_WISDOM_QUOTES.length) + DAILY_WISDOM_QUOTES.length) % DAILY_WISDOM_QUOTES.length;
  return DAILY_WISDOM_QUOTES[index];
}
