// Where a booking happens, and what getting there costs: the business's own Google Maps key (Routes API) when it has
// one, otherwise flat fees by ZIP zone. Addresses go to Google only when the business connected its key.
import { zipOf } from './opts.js';

const cache = new Map(); // per isolate: the same pair of addresses isn't routed twice in ten minutes

/** Driving distance and time between two addresses. */
export async function route(env, key, from, to) {
  const k = `${from}\n${to}`, hit = cache.get(k);
  if (hit && hit.exp > Date.now()) return hit.r;
  const res = await fetch(env.ROUTES_API || 'https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key, 'x-goog-fieldmask': 'routes.distanceMeters,routes.duration' },
    body: JSON.stringify({ origin: { address: from }, destination: { address: to }, travelMode: 'DRIVE' })
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Maps: ${d.error?.message || res.status}`);
  const r0 = d.routes?.[0];
  if (!r0) throw new Error('no driving route between those addresses');
  const r = { miles: Math.round(r0.distanceMeters / 160.9344) / 10, minutes: Math.ceil(parseInt(r0.duration, 10) / 60) };
  cache.set(k, { r, exp: Date.now() + 10 * 60 * 1000 });
  return r;
}

const zoneFor = (geo, address) => { const zip = zipOf(address); return zip && (geo.zones || []).find((z) => z.zips.includes(zip)); };

/**
 * The trip for a booking. client: travel from the base (or location) to the client. route: pickup to dropoff,
 * with the drive back counted as return time. Returns { miles, minutes, ret, zoneCents, zoneLabel } or { error, quote }.
 */
export async function trip(env, { geo = {}, key, origin, place, address, pickup, dropoff, driveMinutes }) {
  if (place === 'client') {
    if (!address) return { error: 'Add the address.' };
    if (key && origin) {
      const r = await route(env, key, origin, address);
      if (geo.radius && r.miles > geo.radius) return { error: `That's ${r.miles} miles away; we go up to ${geo.radius}. Ask for a quote.`, quote: true };
      return { miles: r.miles, minutes: r.minutes, ret: 0 };
    }
    if (geo.zones?.length) {
      const z = zoneFor(geo, address);
      if (!z) return { error: 'That address is outside our service area. Ask for a quote.', quote: true };
      return { miles: 0, minutes: 0, ret: 0, zoneCents: z.cents, zoneLabel: z.label || `Travel, ZIP ${zipOf(address)}` };
    }
    return { miles: 0, minutes: 0, ret: 0 };
  }
  if (place === 'route') {
    if (!pickup || !dropoff) return { error: 'Add the pickup and dropoff addresses.' };
    if (key) {
      const r = await route(env, key, pickup, dropoff);
      if (geo.radius && r.miles > geo.radius) return { error: `That's ${r.miles} miles; we go up to ${geo.radius}. Ask for a quote.`, quote: true };
      return { miles: r.miles, minutes: r.minutes, ret: r.minutes };
    }
    if (geo.zones?.length) {
      const a = zoneFor(geo, pickup), b = zoneFor(geo, dropoff);
      if (!a || !b) return { error: 'One of those addresses is outside our service area. Ask for a quote.', quote: true };
      return { miles: 0, minutes: driveMinutes, ret: driveMinutes, zoneCents: a.cents + b.cents, zoneLabel: `Zones, ZIP ${zipOf(pickup)} to ${zipOf(dropoff)}` };
    }
    return { miles: 0, minutes: driveMinutes, ret: driveMinutes };
  }
  return { miles: 0, minutes: 0, ret: 0 };
}
