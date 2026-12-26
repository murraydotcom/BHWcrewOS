// Staff hours: each person enters their own, the practice owner approves. See lib/crew-hours.js for the rules.
import shared from './_lib.js';
import operational from './lib/operational-store.js';
import access from './lib/staff-access.js';
import rules from './lib/crew-hours.js';
import storage from './lib/crew-hours-store.js';

const staff = async () => (await operational.queryOperational('staff', shared.DB.staff)).map(page => ({
  id: page.id, name: shared.P.title(page.properties['Name']), active: shared.P.check(page.properties['Active']),
}));

export function crewHoursHandler({ getSession = shared.getSession, crewHours } = {}) {
  return async function handler(request) {
    const respond = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store, private' } });
    try {
      const session = getSession({ headers: { authorization: request.headers.get('authorization') || '' } });
      if (!session?.staffId) return respond(401, { error: 'Sign in to CrewHQ again.' });
      if (request.method === 'GET') {
        const query = new URL(request.url).searchParams;
        return respond(200, await crewHours.get(session, { week: query.get('week'), view: query.get('view') }));
      }
      if (request.method !== 'POST') return respond(405, { error: 'GET or POST only.' });
      const raw = await request.text();
      if (raw.length > 40000) return respond(413, { error: 'That request is too large.' });
      let body; try { body = JSON.parse(raw); } catch { return respond(400, { error: 'Invalid request.' }); }
      return respond(200, { ok: true, ...await crewHours.post(session, body) });
    } catch (error) {
      const status = Number(error.status) || 500;
      if (status === 500) console.error('crew-hours', error.message);
      return respond(status, { error: status === 500 ? "Hours can't be reached right now. Try again in a minute." : error.message });
    }
  };
}

export default crewHoursHandler({ crewHours: rules.createCrewHours({
  database: storage.crewHoursDatabase(operational.getOperationalPool), staff, isOwner: access.canManageCrewHours,
}) });
