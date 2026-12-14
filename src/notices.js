// Tiny queue of user-facing "something was recovered/failed" messages raised
// from storage code (which has no window). main.js drains it for the renderer.
const queue = [];

function push(level, message) {
  queue.push({ level, message, at: Date.now() });
  if (queue.length > 20) queue.shift();
}

function drain() {
  return queue.splice(0, queue.length);
}

module.exports = { push, drain };
