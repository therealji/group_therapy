'use strict';

// Helpers for describing a Live set as a nested outline and running the
// planner over it. Tests can use modern JavaScript; only planner.js is ES5.

const assert = require('node:assert/strict');
const { plan } = require('../planner.js');

// ---- describing a set -----------------------------------------------------

/** A track with a name the user typed. */
const t = (name, id) => ({ name, id });

/** A track still carrying Live's automatic name: "<position>-<kind>". */
const auto = (kind = 'Audio', id) => ({ auto: kind, id });

/** A group track with a name the user typed. */
const g = (name, children = [], id) => ({ name, children, id });

/** A group track still carrying Live's automatic name: "<position>-Group". */
const autoG = (children = [], id) => ({ auto: 'Group', children, id });

/**
 * Flattens an outline into the list the planner takes, in Live's order:
 * { id, name, isFoldable, groupId }. Ids default to "#<position>".
 */
function build(nodes) {
  const out = [];
  (function walk(list, groupId) {
    for (const node of list) {
      const position = out.length + 1;
      const id = node.id ?? `#${position}`;
      out.push({
        id,
        name: node.auto ? `${position}-${node.auto}` : node.name,
        isFoldable: Array.isArray(node.children),
        groupId,
      });
      if (node.children) walk(node.children, id);
    }
  })(nodes, null);
  return out;
}

// ---- changing a set, the way a user would ---------------------------------

/** The same tracks in a new order, optionally moved to other groups. */
function rearrange(tracks, order, regroup = {}) {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return order.map((id) => {
    const track = byId.get(id);
    assert.ok(track, `rearrange: no track with id ${id}`);
    return id in regroup ? { ...track, groupId: regroup[id] } : { ...track };
  });
}

/** The same tracks with one of them renamed by hand. */
function rename(tracks, id, name) {
  assert.ok(tracks.some((track) => track.id === id), `rename: no track with id ${id}`);
  return tracks.map((track) => (track.id === id ? { ...track, name } : { ...track }));
}

// ---- running the planner --------------------------------------------------

/** The set after the planner's renames; checks that every rename is a real change. */
function apply(tracks, renames) {
  const next = tracks.map((track) => ({ ...track }));
  const seen = new Set();
  for (const { trackId, newName } of renames) {
    const track = next.find((candidate) => candidate.id === trackId);
    assert.ok(track, `rename targets unknown track ${trackId}`);
    assert.ok(!seen.has(trackId), `track ${trackId} renamed twice in one pass`);
    assert.notEqual(newName, track.name, `rename of ${trackId} changes nothing`);
    assert.equal(typeof newName, 'string');
    seen.add(trackId);
    track.name = newName;
  }
  return next;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

const names = (tracks) => tracks.map((track) => track.name);

/**
 * One full pass: plan, apply, then plan again to prove the result is stable
 * (no further renames, same state). Inputs are frozen, so a planner that
 * mutated them would throw. Group tracks must come through untouched.
 */
function settle(tracks, settings, previousState) {
  deepFreeze(tracks);
  deepFreeze(settings);
  deepFreeze(previousState);

  const first = plan(tracks, settings, previousState);
  const after = apply(tracks, first.renames);

  for (const { trackId } of first.renames) {
    const track = tracks.find((candidate) => candidate.id === trackId);
    assert.equal(track.isFoldable, false, `group track ${trackId} was renamed`);
  }

  const second = plan(after, settings, first.nextState);
  assert.deepEqual(second.renames, [], 'a second pass must change nothing');
  assert.deepEqual(second.nextState, first.nextState, 'a second pass must not change the state');

  return { renames: first.renames, state: first.nextState, tracks: after, names: names(after) };
}

module.exports = { t, auto, g, autoG, build, rearrange, rename, apply, names, settle, deepFreeze };
