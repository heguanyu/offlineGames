// SINGLE SOURCE OF TRUTH for the online game server (WebSocket) endpoint.
// Every online client — the lobby AND each game page (天津/国标/国标无定番 main.js) — imports
// serverUrl() from here. Do NOT hardcode the backend host anywhere else.
//
// Panoply serves the static site AND the WebSocket backend at /offline-games/.
// Old Azure/Pages clients also connect there, so every player shares the same tables.
// localhost uses the local dev server (which also serves the page). ?server=wss://… overrides
// everything (handy for testing a deployed server from a local page).
//
// Deployment host and mount path live here; no client should duplicate them.
export const ONLINE_SERVER = 'panoply.azurewebsites.net';
export const ONLINE_PATH = '/offline-games/';

export function serverUrl() {
  const override = new URLSearchParams(location.search).get('server');
  if (override) return override;
  const h = location.hostname;
  if (h === 'localhost' || h === '127.0.0.1') {
    // Panoply mounts the games on its own port; standalone game development keeps port 18012.
    if (location.pathname.startsWith(ONLINE_PATH)) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${ONLINE_PATH}`;
    return `ws://${h}:18012`;
  }
  // Includes clients still using the old Azure origin or the former Pages mirror.
  return `wss://${ONLINE_SERVER}${ONLINE_PATH}`;
}
