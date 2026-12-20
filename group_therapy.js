/*
 * Group Therapy: the Live API layer.
 *
 * Reads the set, asks planner.js what to rename, applies it, and watches Live
 * so that this happens by itself. All naming decisions live in planner.js;
 * this file only talks to Live.
 *
 * Everything from Max (LiveAPI, Task, post, the outlet) is handed in through
 * `env`, so the same code runs inside the device and, against a fake Live, in
 * the Node tests. The bottom of the file is the part Max sees: the message
 * handlers of the [v8] object.
 *
 * What it watches in Live, and why:
 *
 *   live_set  tracks        A track was added, deleted or moved, or a group
 *                           was made or dissolved. The observer set is rebuilt
 *                           from this.
 *   group     name          A group was renamed, so its tracks must follow.
 *   track     group_track   A track moved into, out of or between groups
 *                           without the track list changing. Live 12.4 does
 *                           not let this property be observed; the code
 *                           notices and checks group membership on a slow
 *                           timer instead.
 *   group     color         Only while the Colours menu is not Off.
 *
 * It never watches the names of ordinary tracks. Those are the only names it
 * writes, so its own renames cannot set off another pass, and a pass you undo
 * stays undone until something else in the set changes.
 *
 * Live refuses changes made from inside a notification, so the callbacks only
 * take notes and start a timer. The timer restarts on every notification,
 * which also turns a burst of changes into one pass. Max's timers stand still
 * while Live's audio engine is off, so nothing happens by itself then; the
 * "Rename now" button does not use a timer.
 *
 * Written in ES5, like planner.js, so it loads in [v8] and in the older [js].
 */
var GT_PLANNER = (typeof GroupTherapyPlanner !== 'undefined')
    ? GroupTherapyPlanner
    : require('./planner.js');
var GT_COLORS = (typeof GroupTherapyColors !== 'undefined')
    ? GroupTherapyColors
    : require('./colors.js');

function createGroupTherapy(env) {
    'use strict';

    var LiveAPI = env.LiveAPI;
    var Task = env.Task;
    var planner = env.planner || GT_PLANNER;
    var colors = env.colors || GT_COLORS;
    var owner = env.owner || {};
    var log = env.post || function () {};
    var showStatus = env.status || function () {};
    var now = env.now || function () { return new Date().getTime(); };
    var trace = (typeof env.trace === 'function') ? env.trace : null;   // see "diagnostics"

    var DEBOUNCE_MS = 200;  // quiet time after the last change before a pass
    var POLL_MS = 250;      // membership check interval, when Live will not notify
    var POLL_BATCH = 24;    // tracks checked per interval (200 tracks: about 2 s a round)
    var TRACE_MS = 500;     // how often the trace build looks at every track name

    // The device's controls send numbers; these are what the numbers mean.
    var MODES = ['smart', 'all'];
    var NESTED_STYLES = ['inner', 'path'];
    var SEPARATORS = [' ', '/', '-'];
    var PADDINGS = ['none', 'auto', 'always'];
    var SINGLE_STYLES = ['numbered', 'plain'];
    var SCOPES = ['all', 'group'];
    var LOCK_MARKERS = ['*', '!', '~', '+', ''];   // the Lock menu; '' is "no lock"
    var COLOR_STYLES = ['off', 'group', 'shades'];  // the Colours menu

    var settings = {
        mode: 'smart',
        lockMarker: '*',
        nestedStyle: 'inner',
        pathSeparator: ' ',
        padding: 'none',
        singleStyle: 'numbered',
        startAt: 1,
        scope: 'all'
    };
    var autoUpdate = true;
    var colorStyle = 'shades';   // or 'off', or 'group': as the group. See colors.js

    var ready = false;
    var song = null;        // observes live_set tracks
    var reader = null;      // one reusable object for every read and write
    var locator = null;     // finds the track this device sits on
    var debounce = null;
    var poller = null;
    var tracer = null;
    var traceSeen = '';
    var pollWaiting = false;
    var pollCursor = 0;

    var trackIds = [];      // ids in Live's order, as strings
    var known = {};         // id -> { id, foldable, groupId, name, color, observers, ... }
    var structureDirty = true;
    var membership = 'unknown';   // 'unknown' | 'observed' | 'polled'
    var membershipAnswered = false;
    var memory = null;      // the planner's nextState from the last pass
    var observerCount = 0;
    var stats = { passes: 0, lastMs: 0, lastRenamed: 0, lastColored: 0, totalRenamed: 0 };

    // -------------------------------------------------------- small helpers

    function noop() {}

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    // Lists arrive from Max as arrays, but not necessarily as instances of
    // this script's own Array, so go by shape.
    function isList(value) {
        return value !== null && typeof value === 'object' && typeof value.length === 'number';
    }

    function first(value) {
        return isList(value) ? value[0] : value;
    }

    function toInt(value) {
        var n = parseInt(first(value), 10);
        return isNaN(n) ? 0 : n;
    }

    function pick(list, value, fallback) {
        var n;
        if (typeof value === 'string' && list.indexOf(value) !== -1) { return value; }
        n = parseInt(value, 10);
        return (n >= 0 && n < list.length) ? list[n] : fallback;
    }

    // ["id", 4, "id", 9] or ["tracks", "id", 4, "id", 9] -> ["4", "9"]
    function parseIds(list) {
        var ids = [];
        var i;
        if (!isList(list)) { return ids; }
        for (i = 0; i < list.length - 1; i++) {
            if (list[i] === 'id') { ids.push(String(list[i + 1])); }
        }
        return ids;
    }

    // ["id", 12] -> "12"; ["id", 0] (no group) -> null
    function parseGroupId(value) {
        var n = isList(value) ? value[value.length - 1] : value;
        n = parseInt(n, 10);
        return (isNaN(n) || n === 0) ? null : String(n);
    }

    function joinFrom(list, start) {
        var parts = [];
        var i;
        for (i = start; i < list.length; i++) { parts.push(String(list[i])); }
        return parts.join(' ');
    }

    // Live's bridge writes a quote inside a name as &quot;, and some routes
    // hand a name back wrapped in quotes. Undo both; a wrapping pair is only
    // removed when the quotes cannot be part of the name itself.
    function decodeName(raw) {
        var s = String(raw);
        var inner;
        if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
            inner = s.substring(1, s.length - 1);
            if (inner.indexOf('"') === -1) { s = inner; }
        }
        return s.split('&quot;').join('"');
    }

    function encodeName(name) {
        return String(name).split('"').join('&quot;');
    }

    function point(api, id) {
        api.id = parseInt(id, 10);
        return api;
    }

    function readName(id) {
        var value = point(reader, id).get('name');
        return decodeName(isList(value) ? joinFrom(value, 0) : value);
    }

    // ---------------------------------------------------------- diagnostics

    // Only the trace build of the device passes a `trace` function (see
    // build.js); the normal one does not, and none of this runs. It notes
    // what Live tells the device and what each pass did. Twice a second it
    // also reads every track name, so that changes the device does not watch
    // for, such as what an undo took back, show up as well.
    function note(event, detail) {
        if (!trace) { return; }
        detail = detail || {};
        detail.event = event;
        try { trace(detail); } catch (e) { /* tracing must never break a pass */ }
    }

    function selectedTrackId() {
        try {
            locator.goto('live_set view selected_track');
            return String(toInt(locator.id));
        } catch (e) {
            return null;
        }
    }

    function traceNames() {
        var list = [];
        var ids, i, id, key, selected;
        if (!trace || !ready) { return; }
        try {
            ids = parseIds(song.get('tracks'));
            for (i = 0; i < ids.length; i++) {
                id = ids[i];
                list.push({
                    id: id,
                    name: readName(id),
                    group: parseGroupId(point(reader, id).get('group_track')),
                    foldable: toInt(point(reader, id).get('is_foldable')) === 1
                });
            }
            selected = selectedTrackId();
            key = JSON.stringify([list, selected]);
            if (key !== traceSeen) {
                traceSeen = key;
                note('names', { tracks: list, selected: selected });
            }
        } catch (e) {
            note('trace-error', { message: String(e) });
        }
        tracer.schedule(TRACE_MS);
    }

    // ------------------------------------------------------------ observers

    function observe(id, property, handler) {
        var api = new LiveAPI(function (args) { handler(id, args); }, 'id ' + id);
        api.property = property;
        observerCount++;
        return api;
    }

    function release(api) {
        if (!api) { return; }
        observerCount--;
        try {
            api.property = '';
            if (typeof api.freepeer === 'function') { api.freepeer(); }
        } catch (e) {
            // already gone with its track
        }
    }

    function requestPass() {
        if (!ready) { return; }
        debounce.cancel();
        debounce.schedule(DEBOUNCE_MS);
    }

    // The callbacks below run inside a Live notification: they may read and
    // remember, but must not change the set. For names, colours and group
    // membership, a value that only confirms what is already known (Live
    // sends one when an observer starts) is ignored.

    // Any word from Live about the track list means "look again", even when
    // the order is the same as before: a track dropped into the group right
    // above it changes group without changing position.
    function onTracks(args) {
        if (!isList(args) || args[0] !== 'tracks') { return; }
        note('notify', { what: 'tracks' });
        structureDirty = true;
        if (autoUpdate) { requestPass(); }
    }

    function onGroupName(id, args) {
        var entry = known[id];
        var before, name;
        if (!entry || !isList(args) || args[0] !== 'name') { return; }
        name = decodeName(joinFrom(args, 1));
        note('notify', { what: 'name', id: id, name: name });
        before = entry.name;
        entry.name = name;
        if (before !== undefined && before !== name && autoUpdate) { requestPass(); }
    }

    function onMembership(id, args) {
        var entry = known[id];
        var before, groupId;
        if (!isList(args) || args[0] !== 'group_track') { return; }
        membershipAnswered = true;
        if (!entry) { return; }
        groupId = parseGroupId(args);
        note('notify', { what: 'group_track', id: id, group: groupId });
        before = entry.groupId;
        entry.groupId = groupId;
        if (before !== undefined && before !== groupId && autoUpdate) { requestPass(); }
    }

    function onGroupColor(id, args) {
        var entry = known[id];
        var before, color;
        if (!entry || !isList(args) || args[0] !== 'color') { return; }
        color = toInt(args[1]);
        before = entry.color;
        entry.color = color;
        if (before !== undefined && before !== color && autoUpdate && colorStyle !== 'off') { requestPass(); }
    }

    // Live answers a new observer at once with the current value. The first
    // time a group_track observer is installed, no answer means Live does not
    // let this property be observed, and membership is polled from then on.
    function watchMembership(entry) {
        if (membership === 'polled') { return; }
        membershipAnswered = false;
        try {
            entry.observers.membership = observe(entry.id, 'group_track', onMembership);
        } catch (e) {
            entry.observers.membership = null;
        }
        if (membership === 'unknown') {
            if (membershipAnswered) {
                membership = 'observed';
            } else {
                membership = 'polled';
                release(entry.observers.membership);
                entry.observers.membership = null;
            }
        }
    }

    function watchColor(entry) {
        if (entry.foldable && colorStyle !== 'off' && !entry.observers.color) {
            entry.observers.color = observe(entry.id, 'color', onGroupColor);
        } else if (colorStyle === 'off' && entry.observers.color) {
            release(entry.observers.color);
            entry.observers.color = null;
            entry.color = undefined;
        }
    }

    function createEntry(id) {
        var entry = {
            id: id,
            foldable: toInt(point(reader, id).get('is_foldable')) === 1,
            groupId: undefined,
            name: undefined,
            color: undefined,
            observers: { name: null, membership: null, color: null }
        };
        known[id] = entry;
        if (entry.foldable) {
            entry.observers.name = observe(id, 'name', onGroupName);
            watchColor(entry);
        }
        watchMembership(entry);
        return entry;
    }

    function releaseEntry(entry) {
        release(entry.observers.name);
        release(entry.observers.membership);
        release(entry.observers.color);
        entry.observers = { name: null, membership: null, color: null };
    }

    // Brings `known` in line with the set: new tracks get observers, deleted
    // ones give theirs back, and group membership and group names are read
    // afresh. Runs after the track list changed, and before every manual pass.
    function syncStructure() {
        var ids = parseIds(song.get('tracks'));
        var present = {};
        var i, id, entry;

        for (i = 0; i < ids.length; i++) {
            id = ids[i];
            present[id] = true;
            entry = hasOwn(known, id) ? known[id] : createEntry(id);
            entry.groupId = parseGroupId(point(reader, id).get('group_track'));
            if (entry.foldable) { entry.name = readName(id); }
        }
        for (id in known) {
            if (hasOwn(known, id) && !hasOwn(present, id)) {
                releaseEntry(known[id]);
                delete known[id];
            }
        }

        trackIds = ids;
        structureDirty = false;
    }

    // -------------------------------------------------- membership polling

    function ensurePoll() {
        if (ready && autoUpdate && membership === 'polled' && !pollWaiting) {
            pollWaiting = true;
            poller.schedule(POLL_MS);
        }
    }

    function pollMembership() {
        var changed = false;
        var count, i, entry, groupId;
        pollWaiting = false;
        if (!ready || !autoUpdate || membership !== 'polled') { return; }

        // While the track list is out of date, some ids may be gone; the
        // pending pass re-reads everything anyway.
        if (!structureDirty && trackIds.length) {
            count = Math.min(POLL_BATCH, trackIds.length);
            for (i = 0; i < count; i++) {
                pollCursor = (pollCursor + 1) % trackIds.length;
                entry = known[trackIds[pollCursor]];
                if (!entry) { continue; }
                groupId = parseGroupId(point(reader, entry.id).get('group_track'));
                if (groupId !== entry.groupId) {
                    entry.groupId = groupId;
                    changed = true;
                }
            }
            if (changed) { requestPass(); }
        }
        ensurePoll();
    }

    // ------------------------------------------------------------- the pass

    // The id of the track this device sits on, or null when it is on a
    // return track or the master (neither can be in a group).
    function deviceTrackId() {
        var path, match;
        locator.goto('this_device');
        path = String(locator.unquotedpath || locator.path || '').replace(/"/g, '');
        match = /^live_set tracks (\d+)/.exec(path);
        if (!match) { return null; }
        locator.goto('live_set tracks ' + match[1]);
        return String(toInt(locator.id));
    }

    function currentSettings() {
        var out = {};
        var key;
        for (key in settings) {
            if (hasOwn(settings, key)) { out[key] = settings[key]; }
        }
        out.scopeTrackId = (settings.scope === 'group') ? deviceTrackId() : null;
        return out;
    }

    // The set in the planner's shape. Only tracks inside a group can be
    // renamed, so only their names are read.
    function snapshot() {
        var tracks = [];
        var i, entry, name;
        for (i = 0; i < trackIds.length; i++) {
            entry = known[trackIds[i]];
            name = '';
            if (entry.foldable) {
                if (entry.name === undefined) { entry.name = readName(entry.id); }
                name = entry.name;
            } else if (entry.groupId !== null) {
                name = readName(entry.id);
            }
            tracks.push({ id: entry.id, name: name, isFoldable: entry.foldable, groupId: entry.groupId });
        }
        return tracks;
    }

    // All renames of a pass are made here, back to back in one call. Max for
    // Live offers no way to open an undo step (begin_undo_step is not exposed
    // to it), but Live 12.4 folds the changes one call makes into a single
    // step anyway: one undo takes back the whole pass.
    function applyRenames(renames) {
        var i;
        for (i = 0; i < renames.length; i++) {
            point(reader, renames[i].trackId).set('name', encodeName(renames[i].newName));
        }
        return renames.length;
    }

    function groupIsInScope(groupId, scopeRoot, usingScope) {
        var guard = 0;
        var entry;
        if (!usingScope) { return true; }
        while (groupId !== null && groupId !== undefined && guard <= trackIds.length) {
            if (groupId === scopeRoot) { return true; }
            entry = known[groupId];
            groupId = entry ? entry.groupId : null;
            guard++;
        }
        return false;
    }

    // Colours the tracks inside groups. "group" gives each track its group's
    // colour. "shades" gives the tracks of a group different colours by their
    // place in it: shades of the group's colour first, then the next colours
    // round the wheel (colors.js). Group tracks keep their own colour, and
    // anything carrying the lock marker is left alone, as with names.
    function applyColors(tracks, used) {
        var usingScope = used.scope === 'group';
        var scopeRoot = null;
        var changed = 0;
        var places = {};      // group id -> how many of its tracks have gone by
        var rotations = {};   // group id -> the colours for its tracks, in order
        var i, track, entry, group, deviceTrack, color, place, wanted, list;

        if (usingScope && used.scopeTrackId !== null && hasOwn(known, used.scopeTrackId)) {
            deviceTrack = known[used.scopeTrackId];
            scopeRoot = deviceTrack.foldable ? deviceTrack.id : deviceTrack.groupId;
        }

        for (i = 0; i < tracks.length; i++) {
            track = tracks[i];
            if (track.isFoldable || track.groupId === null) { continue; }
            group = known[track.groupId];
            if (!group) { continue; }

            // A locked track keeps its place, so locking or unlocking one
            // does not recolour its neighbours.
            place = hasOwn(places, group.id) ? places[group.id] : 0;
            places[group.id] = place + 1;

            if (!groupIsInScope(group.id, scopeRoot, usingScope)) { continue; }
            if (planner.isLocked(track.name, used.lockMarker) ||
                    planner.isLocked(group.name || '', used.lockMarker)) { continue; }
            if (group.color === undefined) { group.color = toInt(point(reader, group.id).get('color')); }

            wanted = group.color;
            if (colorStyle === 'shades') {
                if (!hasOwn(rotations, group.id)) { rotations[group.id] = colors.rotation(group.color); }
                list = rotations[group.id];
                if (list.length) { wanted = list[place % list.length]; }
            }

            color = toInt(point(reader, track.id).get('color'));
            if (color === wanted) { continue; }

            // Live keeps the nearest colour of its own palette. Should that
            // ever differ from the colour asked for, asking again would
            // change nothing and only pile up undo steps.
            entry = known[track.id];
            if (entry && entry.colorAsked === wanted && entry.colorGot === color) { continue; }

            point(reader, track.id).set('color', wanted);
            changed++;
            if (entry) {
                entry.colorAsked = wanted;
                entry.colorGot = toInt(point(reader, track.id).get('color'));
            }
        }
        return changed;
    }

    function describe(renamed, colored, dry) {
        var parts = [];
        if (dry) { return 'Auto off'; }
        if (renamed) { parts.push('Renamed ' + renamed); }
        if (colored) { parts.push('Coloured ' + colored); }
        return parts.length ? parts.join(', ') : 'Up to date';
    }

    // One pass. `manual` is the "Rename now" button: it re-reads the whole
    // structure first and always applies. A timed pass that finds auto-update
    // switched off changes nothing, but still lets the planner take stock of
    // the names in the set, so a later manual pass recognises them.
    function pass(manual) {
        var started = now();
        var dry = !manual && !autoUpdate;
        var renamed = 0;
        var colored = 0;
        var used, tracks, result;
        if (!ready) { return; }
        try {
            if (structureDirty || manual) { syncStructure(); }
            used = currentSettings();
            tracks = snapshot();
            result = planner.plan(tracks, used, memory);
            if (!dry) {
                renamed = applyRenames(result.renames);
                if (colorStyle !== 'off') { colored = applyColors(tracks, used); }
            }
            memory = result.nextState;
            stats.passes++;
            stats.lastRenamed = renamed;
            stats.lastColored = colored;
            stats.totalRenamed += renamed;
            stats.lastMs = now() - started;
            showStatus(describe(renamed, colored, dry));
            note('pass', {
                manual: !!manual,
                dry: dry,
                ms: stats.lastMs,
                tracks: trackIds.length,
                membership: membership,
                observers: observerCount,
                renames: dry ? [] : result.renames
            });
        } catch (e) {
            note('error', { message: String(e) });
            structureDirty = true;
            log('Group Therapy: pass failed: ' + e + '\n');
            showStatus('Error: see Max Console');
        }
        ensurePoll();
    }

    // ----------------------------------------------------------- public API

    // Call once Live says the device is loaded (live.thisdevice): the Live
    // API cannot be used before that.
    function init() {
        if (ready) { dispose(); }
        debounce = new Task(function () { pass(false); }, owner);
        poller = new Task(pollMembership, owner);
        reader = new LiveAPI(noop, 'live_set');
        locator = new LiveAPI(noop, 'live_set');
        structureDirty = true;
        ready = true;
        note('init', { settings: settings, autoUpdate: autoUpdate, colorStyle: colorStyle });
        song = new LiveAPI(onTracks, 'live_set');
        song.property = 'tracks';
        observerCount++;
        showStatus('Starting');
        if (trace) {
            traceSeen = '';
            tracer = new Task(traceNames, owner);
            tracer.schedule(TRACE_MS);
        }
        requestPass();
    }

    function dispose() {
        var id;
        if (debounce) { debounce.cancel(); }
        if (poller) { poller.cancel(); }
        if (tracer) { tracer.cancel(); }
        tracer = null;
        pollWaiting = false;
        for (id in known) {
            if (hasOwn(known, id)) { releaseEntry(known[id]); }
        }
        known = {};
        trackIds = [];
        if (song) { release(song); }
        song = null;
        reader = null;
        locator = null;
        membership = 'unknown';
        ready = false;
    }

    // A control changed. Numbers are positions in the control's list of
    // choices; the names themselves ("smart", "path", ...) work too.
    function setting(name, value) {
        var before = JSON.stringify([settings, autoUpdate, colorStyle]);
        var id, n;
        switch (String(name)) {
        case 'mode': settings.mode = pick(MODES, value, settings.mode); break;
        case 'nested': settings.nestedStyle = pick(NESTED_STYLES, value, settings.nestedStyle); break;
        case 'separator': settings.pathSeparator = pick(SEPARATORS, value, settings.pathSeparator); break;
        case 'padding': settings.padding = pick(PADDINGS, value, settings.padding); break;
        case 'single': settings.singleStyle = pick(SINGLE_STYLES, value, settings.singleStyle); break;
        case 'scope': settings.scope = pick(SCOPES, value, settings.scope); break;
        case 'start':
            n = parseInt(value, 10);
            settings.startAt = (n === 0) ? 0 : 1;
            break;
        case 'lock':
            n = parseInt(value, 10);
            if (n >= 0 && n < LOCK_MARKERS.length) { settings.lockMarker = LOCK_MARKERS[n]; }
            break;
        case 'marker':   // any text at all, for a marker the Lock menu does not offer
            settings.lockMarker = (value === undefined || value === null) ? '' : String(value);
            break;
        case 'auto': autoUpdate = toInt(value) !== 0; break;
        case 'color':
            colorStyle = pick(COLOR_STYLES, first(value), colorStyle);
            for (id in known) {
                if (hasOwn(known, id)) { watchColor(known[id]); }
            }
            break;
        default:
            log('Group Therapy: unknown setting "' + name + '"\n');
            return;
        }
        if (!ready || JSON.stringify([settings, autoUpdate, colorStyle]) === before) { return; }
        if (String(name) === 'auto') {
            // Switched on: catch up with whatever changed meanwhile. Switched
            // off: the pass that follows changes nothing and reports "Auto off".
            structureDirty = true;
            if (!autoUpdate) {
                poller.cancel();
                pollWaiting = false;
            }
            requestPass();
        } else if (autoUpdate) {
            requestPass();
        }
    }

    function renameNow() {
        if (!ready) { return; }
        debounce.cancel();
        pass(true);
    }

    function report() {
        var groups = 0;
        var id, info;
        for (id in known) {
            if (hasOwn(known, id) && known[id].foldable) { groups++; }
        }
        info = {
            ready: ready,
            tracks: trackIds.length,
            groups: groups,
            observers: observerCount,
            membership: membership,
            autoUpdate: autoUpdate,
            colorStyle: colorStyle,
            settings: settings,
            passes: stats.passes,
            totalRenamed: stats.totalRenamed,
            lastRenamed: stats.lastRenamed,
            lastColored: stats.lastColored,
            lastMs: stats.lastMs
        };
        log('Group Therapy: ' + JSON.stringify(info) + '\n');
        return info;
    }

    return {
        init: init,
        dispose: dispose,
        setting: setting,
        renameNow: renameNow,
        report: report
    };
}

// ---------------------------------------------------------------------------
// The [v8] object. Messages it understands:
//
//   bang                    from live.thisdevice: the device is loaded
//   setting <name> <value>  a control changed (see `setting` above)
//   rename                  the "Rename now" button
//   report                  print what it is doing to the Max Console
//
// The outlet sends a short status line ("Renamed 3", "Up to date"), one word
// per list item so a comment box shows it without quotes.
// ---------------------------------------------------------------------------

var gtDevice = null;
var gtHost = this;

// The controls in the patch, by the last part of their scripting name
// ("gt_mode", "gt_auto", ...). Each one sends `setting <name> <value>` when
// it changes. At load their values are also read straight from the controls,
// so the script starts from what the device shows, whatever order Max and
// Live wake things up in.
var GT_CONTROLS = ['mode', 'auto', 'nested', 'separator', 'padding', 'single',
    'start', 'lock', 'scope', 'color'];

function gtReadControls() {
    var i, box, value, home;
    for (i = 0; i < GT_CONTROLS.length; i++) {
        try {
            home = (gtHost && gtHost.patcher) ? gtHost.patcher : patcher;
            box = home.getnamed('gt_' + GT_CONTROLS[i]);
            if (!box) { continue; }
            value = box.getvalueof();
            if (value !== null && typeof value === 'object') { value = value[0]; }
            if (value !== undefined && value !== null) { gtDevice.setting(GT_CONTROLS[i], value); }
        } catch (e) {
            // No matter: the control reports its own value as well.
        }
    }
}

if (typeof LiveAPI !== 'undefined' && typeof outlet === 'function') {
    inlets = 1;
    outlets = 1;
    autowatch = 1;
    gtDevice = createGroupTherapy({
        LiveAPI: LiveAPI,
        Task: Task,
        post: post,
        owner: this,
        status: function (text) { outlet(0, String(text).split(' ')); },
        // GT_TRACE only exists in the trace build (`node build.js --trace <file>`).
        trace: (typeof GT_TRACE === 'function') ? GT_TRACE : null
    });
}

function bang() {
    if (gtDevice) {
        gtReadControls();
        gtDevice.init();
    }
}

function setting(name) {
    var rest = Array.prototype.slice.call(arguments, 1);
    if (gtDevice) { gtDevice.setting(name, rest.length > 1 ? rest.join(' ') : rest[0]); }
}

function rename() {
    if (gtDevice) { gtDevice.renameNow(); }
}

function report() {
    if (gtDevice) { gtDevice.report(); }
}

function notifydeleted() {
    if (gtDevice) { gtDevice.dispose(); }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createGroupTherapy: createGroupTherapy };
}
