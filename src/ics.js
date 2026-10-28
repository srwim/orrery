// Calendar invites (RFC 5545). One UID per booking; a higher SEQUENCE updates or cancels the client's copy.
const stamp = (ts) => new Date(ts * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const textv = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
// Lines over 75 octets fold onto continuation lines that start with a space.
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = []; let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  return [...out, cur].join('\r\n ');
}

/** method: REQUEST (new or moved) or CANCEL. */
export function invite({ uid, seq, method, start, end, summary, location, description, organizer, attendee }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AROK.AI//Orrery//EN', `METHOD:${method}`, 'BEGIN:VEVENT',
    `UID:${uid}`, `SEQUENCE:${seq}`, `DTSTAMP:${stamp(Math.floor(Date.now() / 1000))}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
    `SUMMARY:${textv(summary)}`, location ? `LOCATION:${textv(location)}` : null, `DESCRIPTION:${textv(description)}`,
    `ORGANIZER;CN=${textv(organizer.name)}:mailto:${organizer.email}`,
    `ATTENDEE;CN=${textv(attendee.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${attendee.email}`,
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, 'END:VEVENT', 'END:VCALENDAR'
  ].filter(Boolean);
  return lines.map(fold).join('\r\n') + '\r\n';
}
