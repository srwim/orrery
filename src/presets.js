// Industry presets: the money rules a trade usually runs on, and example services and resources to start from.
// Choosing a trade in Setup applies the money rules; "Add the examples" adds the services and resources, all editable.
// res: names of resources an example books (created with the example); omitted means it books people.
import { parseFields } from './opts.js';

const F = (text) => parseFields(text);
const days = (s) => s; // weekday lists read better inline: [1, 2, 3, 4, 5] is Monday to Friday
const next = (today, month, weekday) => { // the first given weekday on or after the 1st of a month, next year if that's passed
  const y = Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= month ? 1 : 0);
  const d = new Date(Date.UTC(y, month - 1, 1));
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  return d;
};
const iso = (d) => d.toISOString().slice(0, 10);

export const PRESETS = {
  consulting: { label: 'Consulting and coaching', pct: 100, refund_rule: 'refund', cutoff_hours: 24, video: 1,
    services: [{ name: 'Strategy call', minutes: 60, price: 15000, buffer_after: 15 }, { name: 'Intro call', minutes: 20, price: 0 }] },
  hair: { label: 'Hair and beauty', pct: 50, refund_rule: 'credit', cutoff_hours: 24,
    services: [{ name: 'Cut and style', minutes: 60, price: 8500, buffer_after: 15 }, { name: 'Colour', minutes: 120, price: 16000, buffer_after: 15 }] },
  wellness: { label: 'Massage and wellness', pct: 25, refund_rule: 'refund', cutoff_hours: 24,
    services: [{ name: 'Massage, 60 minutes', minutes: 60, price: 11000, buffer_after: 15 }, { name: 'Mobile massage, 90 minutes', minutes: 90, price: 18000, buffer_before: 30, buffer_after: 30, opts: { place: 'client', freeMiles: 10, mileCents: 150 } }] },
  tattoo: { label: 'Tattoo and piercing', pct: 30, refund_rule: 'keep', cutoff_hours: 48,
    services: [{ name: 'Tattoo session, 3 hours', minutes: 180, price: 54000, buffer_after: 30 }, { name: 'Piercing', minutes: 30, price: 6000 }] },
  lessons: { label: 'Tutoring and lessons', pct: 100, refund_rule: 'credit', cutoff_hours: 24,
    services: [{ name: 'Lesson, 45 minutes', minutes: 45, price: 6000, buffer_after: 15, opts: { repeatMax: 12 } }] },
  cleaning: { label: 'Home cleaning and home services', pct: 0, refund_rule: 'keep', cutoff_hours: 24, step: 30,
    services: [{ name: 'Home cleaning', minutes: 180, price: 14000, buffer_after: 30, opts: { place: 'client', window: 120, repeatMax: 12, fields: F('Home size | choice | 1 to 2 bedrooms, 3 bedrooms +$40 +60 min, 4 or more bedrooms +$90 +120 min\nInside the oven | check | +$25 +20 min\nInside the fridge | check | +$25 +20 min\nHow the crew gets in | text | optional') } }],
    geo: { zones: [{ zips: ['84101', '84102', '84103', '84111'], cents: 0, label: 'No travel fee' }, { zips: ['84105', '84106', '84108'], cents: 1500, label: 'Travel, nearby' }] } },
  courts: { label: 'Courts and lanes', pct: 100, refund_rule: 'credit', cutoff_hours: 24, step: 30,
    resources: [{ name: 'Court 1' }, { name: 'Court 2' }, { name: 'Court 3' }],
    services: [{ name: 'Court time', minutes: 60, price: 3000, res: ['Court 1', 'Court 2', 'Court 3'], opts: { label: 'Court', flexMax: 180, flexStep: 30, extraCents: 1500, partyMax: 4, repeatMax: 12, peak: [{ days: days([1, 2, 3, 4, 5]), from: 1020, to: 1320, cents: 4000 }, { days: days([0, 6]), from: 480, to: 1200, cents: 4000 }] } }] },
  fields: { label: 'Fields and pitches', pct: 50, refund_rule: 'credit', cutoff_hours: 48, step: 60,
    resources: [{ name: 'Field A, full size' }, { name: 'Field B, small-sided' }],
    services: [{ name: 'Field rental', minutes: 60, price: 9000, buffer_after: 15, res: ['Field A, full size', 'Field B, small-sided'], opts: { label: 'Field', flexMax: 240, flexStep: 60, extraCents: 9000, repeatMax: 16, peak: [{ days: days([1, 2, 3, 4, 5]), from: 1020, to: 1320, cents: 12000 }], fields: F('Team or group name | text\nLights after dark | check | +$20') } }] },
  studios: { label: 'Studios and rooms', pct: 100, refund_rule: 'credit', cutoff_hours: 24, step: 60,
    resources: [{ name: 'Studio A' }, { name: 'Podcast room' }, { name: 'Meeting room' }],
    services: [{ name: 'Studio time', minutes: 60, price: 4500, buffer_after: 15, res: ['Studio A', 'Podcast room'], opts: { label: 'Room', flexMax: 480, flexStep: 60, extraCents: 4500, repeatMax: 8, fields: F('Engineer for the session | check | +$35') } },
      { name: 'Meeting room', minutes: 60, price: 2500, res: ['Meeting room'], opts: { flexMax: 480, flexStep: 30, extraCents: 1250, partyMax: 10 } }] },
  pets: { label: 'Pet care', pct: 25, refund_rule: 'credit', cutoff_hours: 24, step: 30,
    resources: [{ name: 'Boarding suites', capacity: 10 }, { name: 'Daycare', capacity: 20 }],
    services: [{ name: 'Full groom', minutes: 90, price: 7500, buffer_after: 15, opts: { fields: F("Dog's name | text\nSize | choice | Small, Medium +$10, Large +$20 +30 min") } },
      { name: 'Dog walk, 30 minutes', minutes: 30, price: 2500, buffer_before: 15, buffer_after: 15, opts: { place: 'client', partyMax: 3, repeatMax: 12, fields: F("Dogs' names | text\nHow the walker gets in | text | optional") } },
      { name: 'Boarding', minutes: 60, price: 5500, res: ['Boarding suites'], opts: { unit: 'night', partyMax: 3, perPerson: true, checkin: 900, checkout: 660, fields: F("Dogs' names | text\nVaccinations up to date | check") } },
      { name: 'Daycare day', minutes: 600, price: 3800, res: ['Daycare'], opts: { starts: { 1: [450], 2: [450], 3: [450], 4: [450], 5: [450] }, partyMax: 3, perPerson: true, repeatMax: 8, fields: F("Dogs' names | text") } }] },
  photo: { label: 'Photography', pct: 50, refund_rule: 'credit', cutoff_hours: 72,
    services: [{ name: 'Portrait session', minutes: 60, price: 25000, buffer_before: 30, buffer_after: 30, opts: { fields: F('How many people | number | max 12\nLocation idea | text | optional') } },
      { name: 'Mini-session', minutes: 20, price: 9500, buffer_after: 10, opts: { starts: { 6: [540, 570, 600, 630, 660] } } }] },
  stays: { label: 'Cabins and vacation rentals', pct: 50, refund_rule: 'credit', cutoff_hours: 336,
    resources: [{ name: 'Lakeside cabin' }, { name: 'Pine cabin' }],
    services: [{ name: 'Cabin stay', minutes: 60, price: 18000, buffer_after: 180, res: ['Lakeside cabin', 'Pine cabin'], opts: { unit: 'night', label: 'Cabin', nightsMin: 2, nightsMax: 21, checkin: 960, checkout: 660, holdCents: 30000, fields: F('Guests | number | max 6\nBringing a dog | check | +$50\nCleaning fee | check | +$85'), waiver: 'Quiet hours are 10 pm to 7 am. No smoking indoors. Guests are responsible for damage beyond normal wear; repair costs can be taken from the damage hold.' } }] },
  party: { label: 'Party and equipment rental', pct: 50, refund_rule: 'credit', cutoff_hours: 72, step: 60,
    resources: [{ name: 'Bounce house', capacity: 2 }, { name: 'Tables and chairs, sets of 10', capacity: 8 }],
    services: [{ name: 'Bounce house, delivered', minutes: 240, price: 22500, buffer_before: 60, buffer_after: 60, res: ['Bounce house'], opts: { place: 'client', flexMax: 480, flexStep: 60, extraCents: 3000, freeMiles: 15, mileCents: 200, holdCents: 20000, fields: F('Surface | choice | Grass, Concrete +$25, Indoors, Sand (no)\nPower outlet within 50 feet | check'), waiver: 'An adult must supervise at all times. No shoes, sharp objects or food inside. Take it down in winds over 15 mph. The renter is responsible for damage beyond normal wear.' } },
      { name: 'Tables and chairs, delivered', minutes: 1440, price: 9000, buffer_before: 60, buffer_after: 60, res: ['Tables and chairs, sets of 10'], opts: { place: 'client', partyMax: 8, perPerson: true, freeMiles: 15, mileCents: 200 } }] },
  tours: { label: 'Tours and experiences', pct: 100, refund_rule: 'refund', cutoff_hours: 48,
    resources: [{ name: 'Walking tour group', capacity: 14 }],
    services: [{ name: 'Old town walking tour', minutes: 120, price: 3500, res: ['Walking tour group'], opts: { starts: { 0: [600, 840], 1: [600], 3: [600], 5: [600, 840], 6: [600, 840] }, partyMax: 8, perPerson: true } }] },
  detailing: { label: 'Mobile detailing and repair', pct: 25, refund_rule: 'refund', cutoff_hours: 24, step: 30,
    services: [{ name: 'Full detail', minutes: 180, price: 22000, buffer_before: 30, buffer_after: 30, opts: { place: 'client', window: 120, freeMiles: 10, mileCents: 150, fields: F('Vehicle | choice | Car, SUV +$40 +30 min, Truck +$60 +30 min, Van +$80 +45 min\nPet hair removal | check | +$45 +30 min') } }] },
  courier: { label: 'Courier and local delivery', pct: 100, refund_rule: 'refund', cutoff_hours: 2, step: 30,
    resources: [{ name: 'Cargo van 1' }, { name: 'Cargo van 2' }],
    services: [{ name: 'Local delivery', minutes: 30, price: 3500, buffer_after: 10, res: ['Cargo van 1', 'Cargo van 2'], opts: { place: 'route', window: 120, mileCents: 175, driveMinutes: 30,
      fields: F('Weight | number | lb | max 300 | quote over 150 | $0.25 per lb over 50\nWhat it is | choice | Documents, Parcels, Furniture +$60 +30 min, Appliance +$80 +30 min, Piano (quote), Hazardous materials (no), Live animals (no)\nDelivery | choice | Scheduled window, Rush within 2 hours +$40, White glove with two people +$90 +45 min\nLongest side | number | in | max 96\nNotes for the driver | text | optional') } }] },
  moving: { label: 'Moving and junk removal', pct: 25, refund_rule: 'keep', cutoff_hours: 48, step: 60,
    resources: [{ name: 'Box truck and two movers' }],
    services: [{ name: 'Local move', minutes: 180, price: 38000, buffer_after: 30, res: ['Box truck and two movers'], opts: { place: 'route', flexMax: 600, flexStep: 60, extraCents: 12000, mileCents: 200, driveMinutes: 30,
      fields: F('Home size | choice | Studio or 1 bedroom, 2 bedrooms +$120 +60 min, 3 bedrooms +$240 +120 min, 4 or more (quote)\nStairs or no elevator | check | +$75 +30 min\nPiano or safe | check | +$150 +30 min') } },
      { name: 'Junk removal, half truck', minutes: 90, price: 24000, res: ['Box truck and two movers'], opts: { place: 'client', fields: F('What we are taking | text\nMattresses | number | max 6 | $25 per mattress') } }] },
  boats: { label: 'Boat, kayak and paddleboard rental', pct: 100, refund_rule: 'credit', cutoff_hours: 24, step: 60,
    resources: [{ name: 'Kayaks', capacity: 6 }, { name: 'Paddleboards', capacity: 4 }, { name: 'Pontoon boat' }],
    services: [{ name: 'Kayak rental', minutes: 120, price: 4500, res: ['Kayaks'], opts: { flexMax: 480, flexStep: 60, extraCents: 1500, partyMax: 6, perPerson: true, waiver: 'I can swim and will wear the life jacket provided at all times. I accept the risks of paddling, including cold water and changing weather, and will return the equipment in the condition I received it.' } },
      { name: 'Paddleboard rental', minutes: 120, price: 4000, res: ['Paddleboards'], opts: { flexMax: 480, flexStep: 60, extraCents: 1500, partyMax: 4, perPerson: true, waiver: 'I can swim and will wear the leash and life jacket provided. I accept the risks of paddling and will return the equipment in the condition I received it.' } },
      { name: 'Pontoon boat, half day', minutes: 240, price: 35000, buffer_after: 60, res: ['Pontoon boat'], opts: { starts: { 0: [480, 780], 1: [480, 780], 2: [480, 780], 3: [480, 780], 4: [480, 780], 5: [480, 780], 6: [480, 780] }, holdCents: 50000, fields: F('Guests | number | max 10'), waiver: 'The renter operates the boat and is responsible for passengers, fuel beyond a quarter tank, and damage. Alcohol is not allowed for the operator. Repair costs can be taken from the damage hold.' } }] },
  venues: { label: 'Event venues', pct: 50, refund_rule: 'keep', cutoff_hours: 720, step: 60,
    resources: [{ name: 'Main hall' }, { name: 'Garden terrace' }],
    services: [{ name: 'Event booking', minutes: 240, price: 80000, buffer_before: 60, buffer_after: 60, res: ['Main hall', 'Garden terrace'], opts: { label: 'Space', flexMax: 720, flexStep: 60, extraCents: 15000, holdCents: 50000,
      fields: F('Guests | number | max 200 | quote over 150\nEvent | choice | Private party, Corporate event, Wedding (quote)\nCatering on site | check | +$150'), waiver: 'Events end on time; setup and cleanup are within the booked hours. The renter is responsible for guests and for damage beyond normal wear, which can be taken from the damage hold.' } }] },
  camps: { label: 'Camps and kids programs', pct: 50, refund_rule: 'credit', cutoff_hours: 168,
    resources: [{ name: 'Camp group', capacity: 20 }],
    services: [{ name: 'Summer camp week', minutes: 360, price: 28500, res: ['Camp group'], opts: { unit: 'session', partyMax: 4, perPerson: true, guardian: true,
      fields: F("Children's first names and ages | text\nAnything the counselors should know | text | optional\nEmergency contact name and phone | text"),
      waiver: 'I give permission for my children to take part in camp activities, including outdoor play and supervised swimming, and I accept the risks that come with them. I will tell staff about anything they need to know to keep my children safe.' } }],
    sessions: (today) => { const a = next(today, 6, 1); return [0, 1, 2, 3].map((w) => { const d = new Date(a); d.setUTCDate(d.getUTCDate() + 7 * w); return { id: `s${w + 1}`, label: `Week ${w + 1}`, start: iso(d), days: 5, from: 540, to: 900 }; }); } },
  labs: { label: 'Testing labs', pct: 100, refund_rule: 'refund', cutoff_hours: 24,
    services: [{ name: 'Sample testing', minutes: 60, price: 25000, opts: { unit: 'order', invoice: true, orderNote: 'Label each sample with your order number and ship it to the lab.',
      fields: F('Samples | long | note One per line: your sample ID and what it is\nTurnaround | choice | Standard, Rush +50%') } }] },
  publishing: { label: 'Newsletters and publishing', pct: 100, refund_rule: 'refund', cutoff_hours: 24, services: [] },
  custom: { label: 'Something else', pct: 50, refund_rule: 'keep', cutoff_hours: 24, services: [] }
};
/** The money switches every trade sets, for the existing Trade field. */
export const TRADES = Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { label: p.label, pct: p.pct, refund_rule: p.refund_rule, cutoff_hours: p.cutoff_hours, video: p.video || 0 }]));
