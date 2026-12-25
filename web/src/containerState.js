// Container states that Docker counts as up, as on the server (server/src/containers/states.js):
// `docker ps` lists them and `docker stop` stops them. A container in a crash loop is
// 'restarting' between attempts, not 'running', and it keeps restarting until it is stopped.
const ACTIVE = new Set(['running', 'restarting', 'paused']);

/** Whether a container is up for Stop and the Running filter: running, restarting or paused. */
export const isActive = (c) => ACTIVE.has(c?.state);
