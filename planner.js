/*
 * Group Therapy planner.
 *
 * Pure naming logic: no Live API, no Max globals. Given the set's tracks, the
 * device settings and what the device did last time, it works out which tracks
 * to rename.
 *
 *   plan(tracks, settings, previousState) -> { renames, nextState }
 *
 *   tracks         flat list in Live's order: { id, name, isFoldable, groupId }
 *                  (groupId is null for a track that is not in a group)
 *   settings       see DEFAULT_SETTINGS; anything missing or invalid falls back
 *   previousState  the nextState of the previous pass, or null on first run
 *
 *   renames        [{ trackId, newName }], in track order, only real changes
 *   nextState      { version, tracks: { <id>: { names: [...] } } }: for every
 *                  track the device manages, the names it has given it, newest
 *                  first. Smart mode uses this to recognise its own work after
 *                  a group is renamed, a track changes group, or an undo.
 *
 * A name may carry a note after a dash: "Kick 3 - Sub". The device manages
 * the part in front of the dash and leaves the note as typed, so the track
 * is renumbered with its neighbours ("Kick 1 - Sub"). The names in nextState
 * are stored without the note.
 *
 * Written in ES5 so the same file runs in Node, [v8] and the older [js].
 */
var GroupTherapyPlanner = (function () {
    'use strict';

    var STATE_VERSION = 1;
    var HISTORY_LIMIT = 5;

    /*
     * Names that Live gives a track on its own. Smart mode may rename these.
     * Each entry is a regular expression, tested against the whole track name
     * without regard to upper and lower case.
     * "{n}" stands for the track's own position in the set (1 for the first
     * track), which is the number Live puts in front of its automatic names.
     * Edit this list to taste, or pass settings.defaultNamePatterns.
     */
    var DEFAULT_NAME_PATTERNS = [
        // "1-Audio", "2-MIDI", "3-Operator", "4-Amen Break": the name the
        // Live API reports for any track the user has not named.
        '^{n}-.*$',
        // A default track saved under a name that uses Live's "#" numbering,
        // such as "# AUDIO". Live reports it as "5 AUDIO" on the fifth track
        // (seen in Live 12.4.17); the "#" spelling is listed in case another
        // version reports the name as saved.
        '^({n}|#) ?(Audio|MIDI)$',
        // The bare type names, without Live's number.
        '^(Audio|MIDI)$'
    ];

    /*
     * Names that Live gives a group on its own ("3-Group" for a group made
     * in third place). While a group still has one of these, its tracks are
     * left alone (see skipDefaultNamedGroups), so nothing gets called
     * "5-Group 1". Same syntax as above.
     */
    var DEFAULT_GROUP_NAME_PATTERNS = [
        '^{n}-Group$',
        '^Group$'
    ];

    var DEFAULT_SETTINGS = {
        mode: 'smart',               // 'smart' | 'all'
        lockMarker: '*',             // names ending in this are never renamed; '' turns it off
        nestedStyle: 'inner',        // 'inner' (Kick 1) | 'path' (Drums Kick 1)
        pathSeparator: ' ',          // between group names in 'path' style: ' ', '/', '-'
        padding: 'none',             // 'none' (1) | 'auto' (01 when 10+ tracks) | 'always' (01)
        singleStyle: 'numbered',     // lone track in a group: 'numbered' (Kick 1) | 'plain' (Kick)
        startAt: 1,                  // first number: 0 or 1
        scope: 'all',                // 'all' | 'group' (only the group scopeTrackId belongs to)
        scopeTrackId: null,          // id of the track the device sits on
        skipDefaultNamedGroups: true, // leave "3-Group" alone until the user names it
        defaultNamePatterns: DEFAULT_NAME_PATTERNS,
        defaultGroupNamePatterns: DEFAULT_GROUP_NAME_PATTERNS
    };

    // ---------------------------------------------------------------- helpers

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function oneOf(value, allowed, fallback) {
        return allowed.indexOf(value) === -1 ? fallback : value;
    }

    function rtrim(s) {
        return s.replace(/\s+$/, '');
    }

    function trim(s) {
        return s.replace(/^\s+|\s+$/g, '');
    }

    function endsWith(s, suffix) {
        return s.length >= suffix.length &&
            s.indexOf(suffix, s.length - suffix.length) !== -1;
    }

    function normalizeSettings(input) {
        var s = (input && typeof input === 'object') ? input : {};
        var d = DEFAULT_SETTINGS;
        var startAt = parseInt(s.startAt, 10);
        return {
            mode: oneOf(s.mode, ['smart', 'all'], d.mode),
            lockMarker: typeof s.lockMarker === 'string' ? trim(s.lockMarker) : d.lockMarker,
            nestedStyle: oneOf(s.nestedStyle, ['inner', 'path'], d.nestedStyle),
            pathSeparator: (typeof s.pathSeparator === 'string' && s.pathSeparator !== '')
                ? s.pathSeparator : d.pathSeparator,
            padding: oneOf(s.padding, ['none', 'auto', 'always'], d.padding),
            singleStyle: oneOf(s.singleStyle, ['numbered', 'plain'], d.singleStyle),
            startAt: (isNaN(startAt) || startAt < 0) ? d.startAt : startAt,
            scope: oneOf(s.scope, ['all', 'group'], d.scope),
            scopeTrackId: s.scopeTrackId == null ? null : String(s.scopeTrackId),
            skipDefaultNamedGroups: typeof s.skipDefaultNamedGroups === 'boolean'
                ? s.skipDefaultNamedGroups : d.skipDefaultNamedGroups,
            defaultNamePatterns: (s.defaultNamePatterns instanceof Array)
                ? s.defaultNamePatterns : d.defaultNamePatterns,
            defaultGroupNamePatterns: (s.defaultGroupNamePatterns instanceof Array)
                ? s.defaultGroupNamePatterns : d.defaultGroupNamePatterns
        };
    }

    // Turns the pattern list into matchers. A pattern that is not a valid
    // regular expression is ignored rather than breaking the pass.
    function compilePatterns(patterns) {
        var out = [];
        var i, source, positional;
        for (i = 0; i < patterns.length; i++) {
            source = patterns[i];
            if (typeof source !== 'string' || source === '') { continue; }
            positional = source.indexOf('{n}') !== -1;
            try {
                // Compile once now to reject bad patterns early.
                var probe = new RegExp(positional ? source.split('{n}').join('1') : source, 'i');
                out.push({ source: source, positional: positional, re: positional ? null : probe });
            } catch (e) {
                // skip it
            }
        }
        return out;
    }

    function isDefaultName(name, position, matchers) {
        var i, m, re;
        for (i = 0; i < matchers.length; i++) {
            m = matchers[i];
            re = m.positional ? new RegExp(m.source.split('{n}').join(String(position)), 'i') : m.re;
            if (re.test(name)) { return true; }
        }
        return false;
    }

    function isLocked(name, marker) {
        return marker !== '' && endsWith(rtrim(name), marker);
    }

    // "Kick 2*" -> "Kick 2"
    function withoutMarker(name, marker) {
        var s = rtrim(name);
        return trim(s.substring(0, s.length - marker.length));
    }

    // The number in "<label> <number>", or null if the name is not of that
    // form. The label has to match exactly, so "808 2" in group "808" is
    // number 2 and never mistaken for something belonging to group "808 2".
    function generatedNumber(name, label) {
        var prefix = label + ' ';
        var rest;
        if (name.length <= prefix.length || name.indexOf(prefix) !== 0) { return null; }
        rest = name.substring(prefix.length);
        return /^\d+$/.test(rest) ? parseInt(rest, 10) : null;
    }

    function looksGenerated(name, label) {
        return name === label || generatedNumber(name, label) !== null;
    }

    /*
     * Where a note could start in a name: at a dash with a space on each
     * side, with text before it and after it. "Kick 3 - Sub" has one such
     * place; "1-Audio", "Lo-Fi", "Kick 3 -Sub" and "Kick 3 -" have none. A
     * hyphen, an en dash or an em dash will do. Returns the positions of the
     * space in front of each dash.
     */
    function noteStarts(name) {
        var re = /\s+[-\u2013\u2014]\s+\S/g;
        var out = [];
        var found;
        while ((found = re.exec(name)) !== null) {
            if (trim(name.substring(0, found.index)) !== '') { out.push(found.index); }
        }
        return out;
    }

    /*
     * Splits a name into the part the device may treat as its own and the
     * note after it: "Kick 3 - Sub" -> { base: 'Kick 3', note: ' - Sub' }.
     * `isOurs` says whether a candidate is the device's work. The whole name
     * is tried first and then each dash from the left, so a dash in the
     * group's own name is not taken for a note: in a group called
     * "Kick - Top", "Kick - Top 2" has no note and "Kick - Top 2 - Sub" has
     * the note " - Sub". Returns null when no part of the name is ours.
     */
    function splitNote(name, isOurs) {
        var starts, k, base;
        if (isOurs(name)) { return { base: name, note: '' }; }
        starts = noteStarts(name);
        for (k = 0; k < starts.length; k++) {
            base = name.substring(0, starts[k]);
            if (isOurs(base)) { return { base: base, note: name.substring(starts[k]) }; }
        }
        return null;
    }

    function pad(number, width) {
        var s = String(number);
        while (s.length < width) { s = '0' + s; }
        return s;
    }

    function numberWidth(padding, count, highest) {
        var digits = String(highest).length;
        if (padding === 'always') { return Math.max(2, digits); }
        if (padding === 'auto' && count >= 10) { return Math.max(2, digits); }
        return 1;
    }

    function previousNames(previousState, id) {
        var entry;
        if (!previousState || typeof previousState !== 'object') { return null; }
        if (!previousState.tracks || typeof previousState.tracks !== 'object') { return null; }
        if (!hasOwn(previousState.tracks, id)) { return null; }
        entry = previousState.tracks[id];
        return (entry && entry.names instanceof Array) ? entry.names : null;
    }

    function buildHistory(newName, currentName, currentIsOurs, older) {
        var candidates = [newName];
        var out = [];
        var i;
        if (currentIsOurs) { candidates.push(currentName); }
        if (older) { candidates = candidates.concat(older); }
        for (i = 0; i < candidates.length && out.length < HISTORY_LIMIT; i++) {
            if (typeof candidates[i] === 'string' && out.indexOf(candidates[i]) === -1) {
                out.push(candidates[i]);
            }
        }
        return out;
    }

    // ------------------------------------------------------------------- plan

    function plan(tracks, settingsInput, previousState) {
        var settings = normalizeSettings(settingsInput);
        var matchers = compilePatterns(settings.defaultNamePatterns);
        var groupMatchers = compilePatterns(settings.defaultGroupNamePatterns);
        var list = [];          // normalized tracks, in order
        var byId = {};
        var members = {};       // group id -> its direct non-group tracks, in order
        var labelCache = {};
        var usableCache = {};
        var newNames = [];      // by track index; undefined = leave alone
        var nextTracks = {};
        var renames = [];
        var scopeRoot = null;
        var i, t, g;

        tracks = (tracks instanceof Array) ? tracks : [];

        for (i = 0; i < tracks.length; i++) {
            t = tracks[i] || {};
            t = {
                index: i,
                position: i + 1,
                id: String(t.id),
                name: t.name == null ? '' : String(t.name),
                isFoldable: !!t.isFoldable,
                groupId: t.groupId == null ? null : String(t.groupId)
            };
            list.push(t);
            byId[t.id] = t;
        }

        function parentOf(track) {
            var p = (track.groupId !== null && hasOwn(byId, track.groupId)) ? byId[track.groupId] : null;
            return (p && p.isFoldable && p !== track) ? p : null;
        }

        // A group's name as used in track names: trimmed, without the lock
        // marker, and '' when the group has no name of its own yet.
        function usableName(group) {
            var name;
            if (hasOwn(usableCache, group.id)) { return usableCache[group.id]; }
            name = isLocked(group.name, settings.lockMarker)
                ? withoutMarker(group.name, settings.lockMarker)
                : trim(group.name);
            if (name !== '' && settings.skipDefaultNamedGroups &&
                    isDefaultName(trim(group.name), group.position, groupMatchers)) {
                name = '';
            }
            usableCache[group.id] = name;
            return name;
        }

        // What goes in front of the number for tracks directly inside `group`.
        // '' means "do not touch this group's tracks": the group has no name
        // yet, or its own name carries the lock marker.
        function labelOf(group) {
            var own, parts, p, depth;
            if (hasOwn(labelCache, group.id)) { return labelCache[group.id]; }
            own = isLocked(group.name, settings.lockMarker) ? '' : usableName(group);
            if (own !== '' && settings.nestedStyle === 'path') {
                parts = [own];
                p = parentOf(group);
                depth = 0;
                while (p && depth < list.length) {
                    if (usableName(p) !== '') { parts.unshift(usableName(p)); }
                    p = parentOf(p);
                    depth++;
                }
                own = parts.join(settings.pathSeparator);
            }
            labelCache[group.id] = own;
            return own;
        }

        function inScope(group) {
            var p = group;
            var depth = 0;
            if (settings.scope === 'all') { return true; }
            while (p && depth <= list.length) {
                if (p === scopeRoot) { return true; }
                p = parentOf(p);
                depth++;
            }
            return false;
        }

        function carryOver(track) {
            var names = previousNames(previousState, track.id);
            if (names) { nextTracks[track.id] = { names: names.slice(0, HISTORY_LIMIT) }; }
        }

        if (settings.scope === 'group' && settings.scopeTrackId !== null &&
                hasOwn(byId, settings.scopeTrackId)) {
            t = byId[settings.scopeTrackId];
            scopeRoot = t.isFoldable ? t : parentOf(t);
        }

        // Group tracks are never renamed, and a track outside any group is
        // never renamed and no longer tracked; both simply drop out here.
        for (i = 0; i < list.length; i++) {
            t = list[i];
            if (t.isFoldable) { continue; }
            g = parentOf(t);
            if (!g) { continue; }
            if (!hasOwn(members, g.id)) { members[g.id] = []; }
            members[g.id].push(t);
        }

        function planGroup(group) {
            var tracksInGroup = members[group.id];
            var label = labelOf(group);
            var managed = [];
            var reserved = {};      // numbers held by locked tracks
            var plainTaken = false; // a locked track already has the bare label
            var numbers = [];
            var older = null;       // the names the device gave the track in hand
            var j, track, mine, base, n, next, width, usePlain, name;

            function generatedHere(candidate) {
                return looksGenerated(candidate, label);
            }

            function ours(candidate) {
                return (older !== null && older.indexOf(candidate) !== -1) ||
                    looksGenerated(candidate, label);
            }

            if (label === '' || !inScope(group)) {
                for (j = 0; j < tracksInGroup.length; j++) { carryOver(tracksInGroup[j]); }
                return;
            }

            for (j = 0; j < tracksInGroup.length; j++) {
                track = tracksInGroup[j];

                if (isLocked(track.name, settings.lockMarker)) {
                    // Keep its name, keep remembering it, and do not hand its
                    // number to a neighbour ("Kick 2*" and "Kick 2 - Sub*"
                    // both keep 2 taken).
                    carryOver(track);
                    mine = splitNote(withoutMarker(track.name, settings.lockMarker), generatedHere);
                    if (mine !== null) {
                        n = generatedNumber(mine.base, label);
                        if (n !== null) { reserved[n] = true; }
                        if (mine.base === label) { plainTaken = true; }
                    }
                    continue;
                }

                // "Kick 3 - Sub" is ours up to the dash; the note is kept.
                older = previousNames(previousState, track.id);
                mine = splitNote(track.name, ours);

                if (settings.mode === 'all' || mine !== null ||
                        isDefaultName(track.name, track.position, matchers)) {
                    managed.push({
                        track: track,
                        ours: mine !== null,
                        base: mine !== null ? mine.base : track.name,
                        note: mine !== null ? mine.note : '',
                        older: older
                    });
                }
                // Otherwise it is a custom name: leave it and forget the track.
            }

            next = settings.startAt;
            for (j = 0; j < managed.length; j++) {
                while (hasOwn(reserved, next)) { next++; }
                numbers.push(next);
                next++;
            }

            usePlain = managed.length === 1 && settings.singleStyle === 'plain' && !plainTaken;
            width = managed.length
                ? numberWidth(settings.padding, managed.length, numbers[numbers.length - 1])
                : 1;

            for (j = 0; j < managed.length; j++) {
                track = managed[j].track;
                base = usePlain ? label : label + ' ' + pad(numbers[j], width);
                name = base + managed[j].note;
                if (name !== track.name) { newNames[track.index] = name; }
                nextTracks[track.id] = {
                    names: buildHistory(base, managed[j].base, managed[j].ours, managed[j].older)
                };
            }
        }

        for (i = 0; i < list.length; i++) {
            if (list[i].isFoldable && hasOwn(members, list[i].id)) { planGroup(list[i]); }
        }

        for (i = 0; i < list.length; i++) {
            if (typeof newNames[i] === 'string') {
                renames.push({ trackId: tracks[i].id, newName: newNames[i] });
            }
        }

        return {
            renames: renames,
            nextState: { version: STATE_VERSION, tracks: nextTracks }
        };
    }

    return {
        plan: plan,
        isLocked: isLocked,
        DEFAULT_SETTINGS: DEFAULT_SETTINGS,
        DEFAULT_NAME_PATTERNS: DEFAULT_NAME_PATTERNS,
        DEFAULT_GROUP_NAME_PATTERNS: DEFAULT_GROUP_NAME_PATTERNS,
        STATE_VERSION: STATE_VERSION,
        HISTORY_LIMIT: HISTORY_LIMIT
    };
}());

if (typeof module !== 'undefined' && module.exports) {
    module.exports = GroupTherapyPlanner;
}
