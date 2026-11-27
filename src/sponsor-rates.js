// Sponsorship rate card: placements, categories, prices, copy limits and length discounts.
// This is the one file to edit to change what sponsors can buy and what it costs. Money is integer cents.
//
// ponytail: one rate card for every publisher on Orrery (today that is NEXUS). Move it into a column on
// businesses when a second publisher needs different rates.
export const RATES = {
  currency: 'usd',
  leadDays: 3,            // earliest start is this many days out, so there's time to review the copy
  windowDays: 365,        // how far ahead a campaign can be booked
  maxDays: 180,           // longest single campaign, in issues
  invoiceMinCents: 100000, // campaigns at or above this can pay by invoice instead of card
  invoiceDueDays: 14,
  // [at least this many issues, percent off], longest first
  discounts: [[90, 30], [30, 20], [7, 10]],
  types: {
    primary: {
      name: 'Primary',
      where: 'Right after the digest at the top of the brief',
      cents: 2500,
      fields: { title: 40, body: 180, linkText: 40 },
      required: ['title', 'linkText']
    },
    footer: {
      name: 'Footer',
      where: 'A single line above the sign-off at the end of the brief',
      cents: 1000,
      fields: { title: 30, linkText: 40 },
      required: ['title', 'linkText']
    },
    section: {
      name: 'Section sponsor',
      where: 'One line under a section heading: "AI, presented by you"',
      cents: 1500,
      fields: { title: 30, line: 90 },
      required: ['title', 'line'],
      byCategory: true
    }
  },
  // Topic sections a section sponsor can present. cents overrides the type's price for busier sections.
  categories: {
    ai: { name: 'AI', cents: 2000 },
    politics: { name: 'US Politics', cents: 2000 },
    tech: { name: 'Technology', cents: 2000 },
    usnews: { name: 'US National' },
    world: { name: 'World News' },
    business: { name: 'Business & Markets' },
    science: { name: 'Science' },
    health: { name: 'Health & Medicine' },
    climate: { name: 'Climate & Environment' },
    space: { name: 'Space' },
    cyber: { name: 'Cybersecurity' },
    crypto: { name: 'Crypto & Web3' },
    gaming: { name: 'Gaming' },
    culture: { name: 'Culture & Entertainment' },
    sports: { name: 'Sports' },
    weather: { name: 'Weather' }
  },
  // What each field is called in the editor.
  labels: { title: 'Sponsor name', body: 'Message', linkText: 'Link text', line: 'Your line' }
};
