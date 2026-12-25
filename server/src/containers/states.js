// Container states that Docker counts as up: `docker ps` lists them and `docker stop` stops them.
// A container in a crash loop is 'restarting' between attempts, not 'running', and it keeps
// restarting until it is stopped, so Stop has to cover it.
const ACTIVE_STATES = new Set(['running', 'restarting', 'paused']);

export const isActive = (state) => ACTIVE_STATES.has(state);
