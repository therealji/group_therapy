'use strict';

// A stand-in for Live and Max, just big enough to run group_therapy.js in Node.
//
// It models the track list (with Live's automatic "<position>-<kind>" names),
// the clips on each track (Session slots and the Arrangement), the clip shown
// in Clip View, LiveAPI objects and observers, Max's Task timers on a virtual
// clock, and an undo history. It also keeps Live's rules and records every breach in
// `violations`: changing the set from inside a notification, reading an
// object that no longer exists, and sending a raw quote character.
//
// The options switch between behaviours real Live may or may not have, so the
// layer can be tested against each:
//
//   observableMembership   can a track's group_track be observed?
//   tracksFiresOnRegroup   does `tracks` notify when a track changes group
//                          without changing position?
//   answerOnInstall        does a new observer get the current value at once?
//   wrapNamesInQuotes      does `get name` wrap names containing spaces in quotes?
//   undoGroupsByTurn       do changes made in one call undo as one step?
//   snapColor              (color) => the colour Live really keeps when a track
//                          is given that one (Live keeps the nearest colour of
//                          its palette)
//   snapClipColor          the same, for a clip
//   observableArrangement  can a track's arrangement_clips be observed?
//   moveKeepsClipId        does a clip moved to another track keep its id?

const SONG_ID = 1;
const DEVICE_ID = 999999;
const VIEW_ID = 999998;

class FakeLive {
  constructor(options = {}) {
    this.options = {
      observableMembership: true,
      tracksFiresOnRegroup: true,
      answerOnInstall: true,
      wrapNamesInQuotes: false,
      undoGroupsByTurn: true,
      snapColor: null,
      snapClipColor: null,
      observableArrangement: true,
      moveKeepsClipId: false,
      ...options,
    };
    this.song = { type: 'song' };
    this.view = { type: 'view' };
    this.detailClip = null;   // the clip shown in Clip View
    this.scenes = 0;          // grows to hold the lowest clip put in a slot
    this.device = { type: 'device' };
    this.deviceHost = { master: true };
    this.tracks = [];
    this.ids = {};            // outline alias -> numeric id
    this.nextId = 2;
    this.clock = 0;
    this.turn = 0;            // one per user action or timer callback
    this.timers = new Set();
    this.observers = new Set();
    this.inNotification = 0;
    this.undoStack = [];
    this.console = [];
    this.statuses = [];
    this.violations = [];
    this.sets = [];
    this.calls = { created: 0, get: 0, set: 0, observe: 0, goto: 0 };
    this.failNextSet = false;
  }

  // ---- the set ----------------------------------------------------------

  /** Builds the set from the outline helpers in helpers.js (t, auto, g, autoG). */
  load(outline, groupId = null) {
    for (const node of outline) {
      const isGroup = Array.isArray(node.children);
      const id = this.nextId++;
      if (node.id) this.ids[node.id] = id;
      this.tracks.push({
        type: 'track',
        id,
        userName: node.auto ? null : node.name,
        kind: node.auto || (isGroup ? 'Group' : 'Audio'),
        isFoldable: isGroup,
        groupId,
        color: 0,
        slots: [],            // Session clips by scene; a hole is an empty slot
        arrangement: [],      // Arrangement clips
      });
      if (isGroup) this.load(node.children, id);
    }
    return this;
  }

  track(id) {
    return this.tracks.find((track) => track.id === id) || null;
  }

  nameOf(track) {
    return track.userName === null ? `${this.tracks.indexOf(track) + 1}-${track.kind}` : track.userName;
  }

  names() {
    return this.tracks.map((track) => this.nameOf(track));
  }

  colors() {
    return this.tracks.map((track) => track.color);
  }

  // ---- clips ------------------------------------------------------------

  /** Every clip of a track: its Session clips by scene, then its Arrangement clips. */
  clipsOf(track) {
    return [...track.slots.filter(Boolean), ...track.arrangement];
  }

  clip(id) {
    for (const track of this.tracks) {
      const found = this.clipsOf(track).find((clip) => clip.id === id);
      if (found) return found;
    }
    return null;
  }

  trackOfClip(clip) {
    return this.tracks.find((track) => this.clipsOf(track).includes(clip)) || null;
  }

  /** The colours of a track's clips, Session first; of every track's when no id is given. */
  clipColors(trackId) {
    if (trackId === undefined) return this.tracks.map((track) => this.clipsOf(track).map((clip) => clip.color));
    return this.clipsOf(this.track(trackId)).map((clip) => clip.color);
  }

  /** The names of a track's clips, Session first; of every track's when no id is given. */
  clipNames(trackId) {
    if (trackId === undefined) return this.tracks.map((track) => this.clipsOf(track).map((clip) => clip.name));
    return this.clipsOf(this.track(trackId)).map((clip) => clip.name);
  }

  place(track, clip, where) {
    if (where === 'arrangement') {
      track.arrangement.push(clip);
    } else {
      track.slots[where] = clip;
      this.scenes = Math.max(this.scenes, where + 1);
    }
  }

  /**
   * Puts a clip on a track without anyone being told: for building a set
   * before the device loads. `where` is a scene number or 'arrangement'. A new
   * clip has its track's colour, as in Live, unless `color` says otherwise,
   * and no name (as a new MIDI clip) unless `name` gives one.
   */
  putClip(trackId, where, color, name = '') {
    const track = this.track(trackId);
    const clip = { type: 'clip', id: this.nextId++, color: color === undefined ? track.color : color, name };
    this.place(track, clip, where);
    return clip.id;
  }

  /** Where the device sits: { track: id }, { return: index } or { master: true }. */
  placeDevice(host) {
    this.deviceHost = host;
  }

  // ---- what a user does -------------------------------------------------

  userRename(id, name) {
    const track = this.track(id);
    const before = track.userName;
    this.turn++;
    track.userName = name;
    this.undoStack.push({ turn: this.turn, restore: () => { track.userName = before; }, target: track, property: 'name' });
    this.notify(track, 'name');
  }

  userSetColor(id, color) {
    const track = this.track(id);
    const before = track.color;
    this.turn++;
    track.color = color;
    this.undoStack.push({ turn: this.turn, restore: () => { track.color = before; }, target: track, property: 'color' });
    this.notify(track, 'color');
  }

  /** Makes or records a clip. Live shows the new clip in Clip View. */
  userAddClip(trackId, where, color) {
    this.turn++;
    const id = this.putClip(trackId, where, color);
    if (where === 'arrangement') this.notify(this.track(trackId), 'arrangement_clips');
    this.show(this.clip(id));
    return id;
  }

  /** Drags a clip to another track or slot. It keeps its colour, and Live shows it in Clip View. */
  userMoveClip(clipId, trackId, where) {
    const old = this.clip(clipId);
    const from = this.trackOfClip(old);
    const to = this.track(trackId);
    this.turn++;
    const wasArranged = from.arrangement.includes(old);
    if (wasArranged) from.arrangement.splice(from.arrangement.indexOf(old), 1);
    else delete from.slots[from.slots.indexOf(old)];
    // To Live the clip at the new place is a new object, with a new id.
    const clip = this.options.moveKeepsClipId ? old : { ...old, id: this.nextId++ };
    this.place(to, clip, where);
    if (wasArranged) this.notify(from, 'arrangement_clips');
    if (where === 'arrangement') this.notify(to, 'arrangement_clips');
    this.show(clip);
    return clip.id;
  }

  /** Clicks a clip, which shows it in Clip View. */
  userSelectClip(clipId) {
    this.turn++;
    this.show(this.clip(clipId));
  }

  userSetClipColor(clipId, color) {
    const clip = this.clip(clipId);
    const before = clip.color;
    this.turn++;
    clip.color = color;
    this.undoStack.push({ turn: this.turn, restore: () => { clip.color = before; }, target: clip, property: 'color' });
  }

  userRenameClip(clipId, name) {
    const clip = this.clip(clipId);
    const before = clip.name;
    this.turn++;
    clip.name = name;
    this.undoStack.push({ turn: this.turn, restore: () => { clip.name = before; }, target: clip, property: 'name' });
  }

  show(clip) {
    if (this.detailClip === clip) return;
    this.detailClip = clip;
    this.notify(this.view, 'detail_clip');
  }

  userAdd({ kind = 'Audio', name = null, isFoldable = false, groupId = null } = {}, index = this.tracks.length) {
    const id = this.nextId++;
    this.turn++;
    this.tracks.splice(index, 0, { type: 'track', id, userName: name, kind, isFoldable, groupId, color: 0, slots: [], arrangement: [] });
    this.notify(this.song, 'tracks');
    return id;
  }

  /** Deletes a track; deleting a group takes its contents with it, as in Live. */
  userDelete(id) {
    const doomed = new Set([id]);
    for (const track of this.tracks) {
      if (doomed.has(track.groupId)) doomed.add(track.id);
    }
    this.turn++;
    this.tracks = this.tracks.filter((track) => !doomed.has(track.id));
    this.notify(this.song, 'tracks');
  }

  /** Moves a track to `index` (counted after it is taken out) and into `groupId`. */
  userMove(id, index, groupId) {
    const track = this.track(id);
    const from = this.tracks.indexOf(track);
    const regrouped = groupId !== undefined && groupId !== track.groupId;
    this.turn++;
    this.tracks.splice(from, 1);
    this.tracks.splice(index, 0, track);
    if (regrouped) track.groupId = groupId;
    const reordered = this.tracks.indexOf(track) !== from;
    if (reordered || (regrouped && this.options.tracksFiresOnRegroup)) this.notify(this.song, 'tracks');
    if (regrouped) this.notify(track, 'group_track');
  }

  /** Drops a track into (or out of) a group without changing its position. */
  userSetGroup(id, groupId) {
    this.userMove(id, this.tracks.indexOf(this.track(id)), groupId);
  }

  /** Cmd+Z. Returns how many changes it took back. */
  undo() {
    const last = this.undoStack[this.undoStack.length - 1];
    if (!last) return 0;
    const steps = [];
    while (this.undoStack.length) {
      const step = this.undoStack[this.undoStack.length - 1];
      if (steps.length && !(this.options.undoGroupsByTurn && step.turn === last.turn)) break;
      steps.push(this.undoStack.pop());
    }
    this.turn++;
    for (const step of steps) step.restore();
    for (const step of steps) this.notify(step.target, step.property);
    return steps.length;
  }

  // ---- time -------------------------------------------------------------

  /** Lets `ms` of virtual time pass, running the timers that come due. */
  advance(ms) {
    const end = this.clock + ms;
    for (;;) {
      let next = null;
      for (const timer of this.timers) {
        if (timer._due <= end && (!next || timer._due < next._due)) next = timer;
      }
      if (!next) break;
      this.clock = Math.max(this.clock, next._due);
      this.timers.delete(next);
      next.running = false;
      this.turn++;
      next.function.call(next.object);
    }
    this.clock = end;
  }

  // ---- the API as Max sees it ------------------------------------------

  env() {
    return {
      LiveAPI: this.makeLiveAPI(),
      Task: this.makeTask(),
      post: (text) => this.console.push(String(text)),
      status: (text) => this.statuses.push(String(text)),
      now: () => this.clock,
      owner: {},
    };
  }

  get status() {
    return this.statuses[this.statuses.length - 1];
  }

  resolve(path) {
    let match;
    if (path === 'live_set') return this.song;
    if (path === 'live_set view') return this.view;
    if (path === 'this_device') return this.device;
    if ((match = /^id (\d+)$/.exec(path))) return this.byId(Number(match[1]));
    if ((match = /^live_set tracks (\d+)$/.exec(path))) return this.tracks[Number(match[1])] || null;
    if ((match = /^live_set tracks (\d+) clip_slots (\d+) clip$/.exec(path))) {
      const track = this.tracks[Number(match[1])];
      // A slot past the last scene does not exist; Live complains about the path.
      if (track && Number(match[2]) >= this.scenes) this.violations.push(`no such clip slot: "${path}"`);
      return (track && track.slots[Number(match[2])]) || null;
    }
    throw new Error(`fake Live does not know the path "${path}"`);
  }

  byId(id) {
    if (id === SONG_ID) return this.song;
    if (id === DEVICE_ID) return this.device;
    if (id === VIEW_ID) return this.view;
    return this.track(id) || this.clip(id);
  }

  idOf(target) {
    if (!target) return 0;
    if (target === this.song) return SONG_ID;
    if (target === this.device) return DEVICE_ID;
    if (target === this.view) return VIEW_ID;
    return this.exists(target) ? target.id : 0;
  }

  /** Is this track or clip still in the set? */
  exists(target) {
    if (!target) return false;
    if (target.type === 'track') return this.tracks.includes(target);
    if (target.type === 'clip') return this.trackOfClip(target) !== null;
    return true;
  }

  pathOf(target) {
    if (target === this.song) return 'live_set';
    if (target === this.view) return 'live_set view';
    if (target && target.type === 'clip') {
      const track = this.trackOfClip(target);
      if (!track) return '';
      const home = `live_set tracks ${this.tracks.indexOf(track)}`;
      return track.arrangement.includes(target)
        ? `${home} arrangement_clips ${track.arrangement.indexOf(target)}`
        : `${home} clip_slots ${track.slots.indexOf(target)} clip`;
    }
    if (target === this.device) {
      if ('track' in this.deviceHost) return `live_set tracks ${this.tracks.indexOf(this.track(this.deviceHost.track))} devices 0`;
      if ('return' in this.deviceHost) return `live_set return_tracks ${this.deviceHost.return} devices 0`;
      return 'live_set master_track devices 0';
    }
    return target && this.tracks.includes(target) ? `live_set tracks ${this.tracks.indexOf(target)}` : '';
  }

  isObservable(target, property) {
    if (target === this.song) return property === 'tracks';
    if (target === this.view) return property === 'detail_clip';
    if (target && target.type === 'track') {
      if (property === 'name' || property === 'color') return true;
      if (property === 'group_track') return this.options.observableMembership;
      if (property === 'arrangement_clips') return this.options.observableArrangement;
    }
    return false;
  }

  wireName(name) {
    const encoded = name.split('"').join('&quot;');
    return this.options.wrapNamesInQuotes && /\s/.test(encoded) ? `"${encoded}"` : encoded;
  }

  read(target, property) {
    if (!this.exists(target)) {
      this.violations.push(`read "${property}" from an object that is gone`);
      return undefined;
    }
    if (target === this.song && property === 'tracks') return this.tracks.flatMap((track) => ['id', track.id]);
    if (target === this.view && property === 'detail_clip') return ['id', this.idOf(this.detailClip)];
    if (target.type === 'track') {
      if (property === 'name') return [this.wireName(this.nameOf(target))];
      if (property === 'is_foldable') return [target.isFoldable ? 1 : 0];
      if (property === 'group_track') return ['id', target.groupId || 0];
      if (property === 'color') return [target.color];
      if (property === 'arrangement_clips') return target.arrangement.flatMap((clip) => ['id', clip.id]);
    }
    if (target.type === 'clip' && property === 'color') return [target.color];
    if (target.type === 'clip' && property === 'name') return [this.wireName(target.name)];
    throw new Error(`fake Live cannot read "${property}"`);
  }

  count(target, child) {
    if (target === this.song && child === 'scenes') return this.scenes;
    if (target === this.song && child === 'tracks') return this.tracks.length;
    throw new Error(`fake Live cannot count "${child}"`);
  }

  write(target, property, value) {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error('simulated Live API failure');
    }
    if (this.inNotification) {
      this.violations.push('Changes cannot be triggered by notifications');
      return;
    }
    if (target && target.type === 'clip' && this.exists(target) && property === 'color') {
      const before = target.color;
      target.color = this.options.snapClipColor ? this.options.snapClipColor(value) : value;
      this.sets.push({ turn: this.turn, id: target.id, clip: true, property, from: before, to: value });
      this.undoStack.push({ turn: this.turn, restore: () => { target.color = before; }, target, property });
      return;
    }
    if (target && target.type === 'clip' && this.exists(target) && property === 'name') {
      if (typeof value !== 'string' || value.includes('"')) this.violations.push(`bad name sent to Live: ${JSON.stringify(value)}`);
      const before = target.name;
      target.name = String(value).split('&quot;').join('"');
      this.sets.push({ turn: this.turn, id: target.id, clip: true, property, from: before, to: target.name });
      this.undoStack.push({ turn: this.turn, restore: () => { target.name = before; }, target, property });
      return;
    }
    if (!target || target.type !== 'track' || !this.tracks.includes(target)) {
      this.violations.push(`set "${property}" on an object that is gone or is not a track`);
      return;
    }
    if (property === 'name') {
      if (typeof value !== 'string' || value.includes('"')) this.violations.push(`bad name sent to Live: ${JSON.stringify(value)}`);
      const before = target.userName;
      const from = this.nameOf(target);
      target.userName = String(value).split('&quot;').join('"');
      this.sets.push({ turn: this.turn, id: target.id, property, from, to: target.userName });
      this.undoStack.push({ turn: this.turn, restore: () => { target.userName = before; }, target, property });
    } else if (property === 'color') {
      const before = target.color;
      target.color = this.options.snapColor ? this.options.snapColor(value) : value;
      this.sets.push({ turn: this.turn, id: target.id, property, from: before, to: value });
      this.undoStack.push({ turn: this.turn, restore: () => { target.color = before; }, target, property });
    } else {
      throw new Error(`fake Live cannot set "${property}"`);
    }
    this.notify(target, property);
  }

  notify(target, property) {
    for (const api of [...this.observers]) {
      if (api._target !== target || api._property !== property) continue;
      this.inNotification++;
      try {
        api._callback([property, ...this.read(target, property)]);
      } finally {
        this.inNotification--;
      }
    }
  }

  makeLiveAPI() {
    const live = this;
    return class LiveAPI {
      constructor(callback, path) {
        if (typeof callback !== 'function') {
          path = callback;
          callback = () => {};
        }
        live.calls.created++;
        this._callback = callback;
        this._target = null;
        this._property = '';
        if (path) this._land(path);
      }

      goto(path) {
        live.calls.goto++;
        this._land(path);
      }

      _land(path) {
        this._target = live.resolve(String(path));
        this._callback(['id', this.id]);   // Live reports the object it landed on
      }

      get id() {
        return live.idOf(this._target);
      }

      set id(value) {
        this._target = live.byId(Number(value));
      }

      get path() {
        return `"${live.pathOf(this._target)}"`;
      }

      get unquotedpath() {
        return live.pathOf(this._target);
      }

      get property() {
        return this._property;
      }

      set property(name) {
        live.observers.delete(this);
        this._property = '';
        if (!name) return;
        live.calls.observe++;
        if (!live.isObservable(this._target, name)) {
          live.console.push(`error: property cannot be listened to: ${name}`);
          return;
        }
        this._property = name;
        live.observers.add(this);
        if (live.options.answerOnInstall) this._callback([name, ...live.read(this._target, name)]);
      }

      get(property) {
        live.calls.get++;
        return live.read(this._target, property);
      }

      getcount(child) {
        live.calls.get++;
        return live.count(this._target, child);
      }

      set(property, value) {
        live.calls.set++;
        live.write(this._target, property, value);
      }
    };
  }

  makeTask() {
    const live = this;
    return class Task {
      constructor(fn, object) {
        this.function = fn;
        this.object = object;
        this.running = false;
        this._due = null;
      }

      schedule(delay = 0) {
        this.cancel();
        this._due = live.clock + Number(delay);
        this.running = true;
        live.timers.add(this);
      }

      cancel() {
        live.timers.delete(this);
        this.running = false;
        this._due = null;
      }
    };
  }
}

module.exports = { FakeLive };
