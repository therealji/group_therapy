// Group Therapy: the script for the [v8] object in GroupTherapy.amxd.
// Built by build.js from planner.js, colors.js and group_therapy.js. Do not
// edit this file: change those and run `npm run build`.

// ===== planner.js =====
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

// ===== colors.js =====
/*
 * Group Therapy colours.
 *
 * Pure colour logic: no Live API, no Max globals. Given a group's colour it
 * works out the colours for the tracks inside the group, in the "Shades"
 * style: first the other shades of the group's own colour family, then the
 * next family round the colour wheel, and so on. No track is given the
 * group's own colour, so a group track always stands out from its tracks.
 * The colours in OMITTED_COLORS (the browns and three reserved colours) are
 * never given to a track either.
 *
 *   rotation(groupColor, options) -> [color, color, ...]
 *
 *   groupColor  the group's colour as Live reports it: 0xRRGGBB
 *   options     { omit: [colors] } to replace OMITTED_COLORS
 *
 *   The first entry is for the first track in the group, the second for the
 *   second, and so on. A group with more tracks than entries starts again
 *   from the first. The list is empty only when every colour is omitted.
 *
 * Written in ES5, like planner.js, so it loads in [v8] and in the older [js].
 */
var GroupTherapyColors = (function () {
    'use strict';

    /*
     * Live's track colour chooser: five rows of fourteen, as 0xRRGGBB, in the
     * order the chooser shows them. Every value was checked against the
     * palette in Live 12.4's own files.
     *
     * Each column is one colour family, five shades of one hue, and the
     * columns already run round the colour wheel. The last column is the
     * greys.
     */
    var PALETTE = [
        [0xFF94A6, 0xFFA529, 0xCC9927, 0xF7F47C, 0xBFFB00, 0x1AFF2F, 0x25FFA8,
            0x5CFFE8, 0x8BC5FF, 0x5480E4, 0x92A7FF, 0xD86CE4, 0xE553A0, 0xFFFFFF],
        [0xFF3636, 0xF66C03, 0x99724B, 0xFFF034, 0x87FF67, 0x3DC300, 0x00BFAF,
            0x19E9FF, 0x10A4EE, 0x007DC0, 0x886CE4, 0xB677C6, 0xFF39D4, 0xD0D0D0],
        [0xE2675A, 0xFFA374, 0xD3AD71, 0xEDFFAE, 0xD2E498, 0xBAD074, 0x9BC48D,
            0xD4FDE1, 0xCDF1F8, 0xB9C1E3, 0xCDBBE4, 0xAE98E5, 0xE5DCE1, 0xA9A9A9],
        [0xC6928B, 0xB78256, 0x99836A, 0xBFBA69, 0xA6BE00, 0x7DB04D, 0x88C2BA,
            0x9BB3C4, 0x85A5C2, 0x8393CC, 0xA595B5, 0xBF9FBE, 0xBC7196, 0x7B7B7B],
        [0xAF3333, 0xA95131, 0x724F41, 0xDBC300, 0x85961F, 0x539F31, 0x0A9C8E,
            0x236384, 0x1A2F96, 0x2F52A2, 0x624BAD, 0xA34BAD, 0xCC2E6E, 0x3C3C3C]
    ];

    // The families, by column. Only used to make the palette readable.
    var FAMILIES = ['red', 'orange', 'brown', 'yellow', 'lime', 'green', 'teal',
        'cyan', 'sky blue', 'blue', 'violet', 'purple', 'pink', 'grey'];

    var ROWS = PALETTE.length;
    var COLUMNS = PALETTE[0].length;
    var GREY = COLUMNS - 1;

    /*
     * Colours the Shades style never gives a track. A group may still have
     * one of these colours itself: its tracks then start from the next colour
     * that is allowed.
     *
     * Edit this list to taste (any colour from PALETTE), then run `npm test`,
     * which also rebuilds the device.
     */
    var OMITTED_COLORS = [
        // The brown family: the whole third column of the chooser.
        0xCC9927, 0x99724B, 0xD3AD71, 0x99836A, 0x724F41,
        // The two brown shades at the bottom of the orange column.
        0xB78256, 0xA95131,
        // Reserved colours, kept out of the rotation:
        0x1AFF2F,   // the bright green at the top of the green column
        0xFFF034,   // the yellow second from the top of the yellow column
        0xFF3636    // the red second from the top of the red column
    ];

    function distance(a, b) {
        var dr = ((a >> 16) & 255) - ((b >> 16) & 255);
        var dg = ((a >> 8) & 255) - ((b >> 8) & 255);
        var db = (a & 255) - (b & 255);
        return dr * dr + dg * dg + db * db;
    }

    // Where a colour sits in the chooser: { row, column }. A colour that is
    // not in the palette is placed at the palette colour nearest to it.
    function locate(color) {
        var best = null;
        var bestDistance = Infinity;
        var row, column, d;
        color = Number(color) & 0xFFFFFF;
        for (row = 0; row < ROWS; row++) {
            for (column = 0; column < COLUMNS; column++) {
                d = distance(color, PALETTE[row][column]);
                if (d < bestDistance) {
                    bestDistance = d;
                    best = { row: row, column: column };
                }
            }
        }
        return best;
    }

    function nearest(color) {
        var at = locate(color);
        return PALETTE[at.row][at.column];
    }

    function familyOf(color) {
        return FAMILIES[locate(color).column];
    }

    function rotation(groupColor, options) {
        var omit = (options && options.omit instanceof Array) ? options.omit : OMITTED_COLORS;
        var at = locate(groupColor);
        var own = PALETTE[at.row][at.column];
        var skipped = {};
        var out = [];
        var families = [];
        var i, f, r, color;

        for (i = 0; i < omit.length; i++) { skipped[Number(omit[i]) & 0xFFFFFF] = true; }

        // A grey group stays grey. Any other group walks the colour families
        // from its own, round the wheel and back, never through the greys.
        if (at.column === GREY) {
            families.push(GREY);
        } else {
            for (i = 0; i < GREY; i++) { families.push((at.column + i) % GREY); }
        }

        // Within a family, start on the group's own row, so every family
        // starts on the same kind of shade as the group. The group's own
        // colour is passed over: its family starts one shade further on.
        for (f = 0; f < families.length; f++) {
            for (r = 0; r < ROWS; r++) {
                color = PALETTE[(at.row + r) % ROWS][families[f]];
                if (color !== own && !skipped[color]) { out.push(color); }
            }
        }
        return out;
    }

    return {
        rotation: rotation,
        locate: locate,
        nearest: nearest,
        familyOf: familyOf,
        PALETTE: PALETTE,
        FAMILIES: FAMILIES,
        OMITTED_COLORS: OMITTED_COLORS
    };
}());

if (typeof module !== 'undefined' && module.exports) {
    module.exports = GroupTherapyColors;
}

// ===== group_therapy.js =====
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
 * And for the clips, only while Clips is on:
 *
 *   track     color         The track's clips take the new colour.
 *   track     arrangement_clips
 *                           A clip was added to the track in the Arrangement,
 *                           or moved onto it: the new clips are checked.
 *   live_set view  detail_clip
 *                           The clip shown in Clip View changed. That is the
 *                           clip just selected, dropped or pasted, so it is
 *                           checked against its track. Session clips have no
 *                           cheaper signal: watching every slot would take
 *                           one observer per track per scene.
 *
 * It never watches the names of ordinary tracks. Those are the only names it
 * writes, so its own renames cannot set off another pass, and a pass you undo
 * stays undone until something else in the set changes. The three clip
 * signals never start a pass either: they only have clips checked against
 * the colour their track already has.
 *
 * Live refuses changes made from inside a notification, so the callbacks only
 * take notes and start a timer. The timer restarts on every notification,
 * which also turns a burst of changes into one pass. Max's timers stand still
 * while Live's audio engine is off, so nothing happens by itself then; the
 * "Rename now" button does not use a timer.
 *
 * Clip names are never changed by any of this. Only the "Rename clips" button
 * does that: it gives the clips of every track inside a group their track's
 * name, in one call, and uses no timer either.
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
    var clipsFollow = true;      // clips take the colour of their track

    var ready = false;
    var song = null;        // observes live_set tracks
    var reader = null;      // one reusable object for every read and write
    var locator = null;     // finds the track this device sits on
    var view = null;        // observes live_set view detail_clip
    var debounce = null;
    var wantPass = false;   // the timer is running for a pass, not just a clip check
    var forceClips = false; // the next pass looks at every clip, whatever is remembered
    var writing = false;    // a track colour is being set by this script right now
    var detailPending = null;   // id of a clip shown in Clip View and not checked yet
    var clipSnap = {};      // colour asked for a clip -> the colour Live then kept
    var poller = null;
    var tracer = null;
    var traceSeen = '';
    var pollWaiting = false;
    var pollCursor = 0;

    var trackIds = [];      // ids in Live's order, as strings
    var known = {};         // id -> { id, foldable, groupId, name, color, clipsAs, observers, ... }
    var structureDirty = true;
    var membership = 'unknown';   // 'unknown' | 'observed' | 'polled'
    var membershipAnswered = false;
    var memory = null;      // the planner's nextState from the last pass
    var observerCount = 0;
    var stats = {
        passes: 0, clipChecks: 0, clipRenames: 0, lastMs: 0, lastRenamed: 0, lastColored: 0, lastClips: 0,
        lastClipsNamed: 0, totalRenamed: 0
    };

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
        wantPass = true;
        debounce.cancel();
        debounce.schedule(DEBOUNCE_MS);
    }

    // Only the clips need a look: no renaming, no track colours. If a pass
    // is already due, the timer still runs that pass.
    function requestClips() {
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

    // A group's colour decides the colours of its tracks, so a change means
    // a pass. An ordinary track's colour only decides the colour of its own
    // clips: they are checked, and nothing else is touched.
    function onColor(id, args) {
        var entry = known[id];
        var before, color;
        if (!entry || !isList(args) || args[0] !== 'color') { return; }
        color = toInt(args[1]);
        before = entry.color;
        entry.color = color;
        if (entry.foldable) {
            if (before !== undefined && before !== color && autoUpdate && colorStyle !== 'off') { requestPass(); }
            return;
        }
        note('notify', { what: 'color', id: id, color: color });
        // `writing`: this script is setting the colour, and the same pass
        // goes on to do the clips. `clipsAs` undefined: never checked yet,
        // and the pass that created the entry does that.
        if (writing || !autoUpdate || !clipsFollow) { return; }
        if (entry.clipsAs !== undefined && entry.clipsAs !== color) { requestClips(); }
    }

    function onArrangement(id, args) {
        var entry = known[id];
        if (!entry || !isList(args) || args[0] !== 'arrangement_clips') { return; }
        if (entry.arr === undefined) { return; }   // not looked at yet: the first look reads them all
        note('notify', { what: 'arrangement_clips', id: id });
        entry.arrDirty = true;
        if (autoUpdate && clipsFollow) { requestClips(); }
    }

    function onDetailClip(args) {
        var id;
        if (!isList(args) || args[0] !== 'detail_clip') { return; }
        id = parseGroupId(args);   // ["detail_clip", "id", 31] -> "31"; no clip -> null
        note('notify', { what: 'detail_clip', id: id });
        detailPending = id;
        if (id !== null && autoUpdate && clipsFollow) { requestClips(); }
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

    // A group's colour is watched while the Colours menu is not Off; an
    // ordinary track's colour and its Arrangement clips while Clips is on.
    function watchColor(entry) {
        var wantColor = entry.foldable ? (colorStyle !== 'off') : clipsFollow;
        var wantClips = !entry.foldable && clipsFollow;
        if (wantColor && !entry.observers.color) {
            // Forget any colour noted while nobody was watching: Live's
            // answer to the new observer, or the first read, replaces it.
            entry.color = undefined;
            entry.observers.color = observe(entry.id, 'color', onColor);
        } else if (!wantColor && entry.observers.color) {
            release(entry.observers.color);
            entry.observers.color = null;
            entry.color = undefined;
        }
        if (wantClips && !entry.observers.arrangement) {
            entry.observers.arrangement = observe(entry.id, 'arrangement_clips', onArrangement);
        } else if (!wantClips && entry.observers.arrangement) {
            release(entry.observers.arrangement);
            entry.observers.arrangement = null;
        }
        if (!wantClips) {
            // Whatever is remembered about the clips goes stale while they
            // are not watched; switching Clips back on looks at all of them.
            entry.clipsAs = undefined;
            entry.arr = undefined;
            entry.arrDirty = false;
        }
    }

    function watchView() {
        if (ready && clipsFollow && !view) {
            view = new LiveAPI(onDetailClip, 'live_set view');
            view.property = 'detail_clip';
            observerCount++;
        } else if (!(ready && clipsFollow) && view) {
            release(view);
            view = null;
            detailPending = null;
        }
    }

    function createEntry(id) {
        var entry = {
            id: id,
            foldable: toInt(point(reader, id).get('is_foldable')) === 1,
            groupId: undefined,
            name: undefined,
            color: undefined,
            clipsAs: undefined,     // the track colour its clips were last brought in line with
            arr: undefined,         // ids of the Arrangement clips seen at the last look
            arrDirty: false,        // Live said the Arrangement clips changed since
            observers: { name: null, membership: null, color: null, arrangement: null }
        };
        known[id] = entry;
        if (entry.foldable) { entry.observers.name = observe(id, 'name', onGroupName); }
        watchColor(entry);
        watchMembership(entry);
        return entry;
    }

    function releaseEntry(entry) {
        release(entry.observers.name);
        release(entry.observers.membership);
        release(entry.observers.color);
        release(entry.observers.arrangement);
        entry.observers = { name: null, membership: null, color: null, arrangement: null };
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

    // With Scope on "This group": the group everything is limited to, or
    // null when the device is not inside one.
    function scopeRootOf(used) {
        var deviceTrack;
        if (used.scope !== 'group' || used.scopeTrackId === null || !hasOwn(known, used.scopeTrackId)) { return null; }
        deviceTrack = known[used.scopeTrackId];
        return deviceTrack.foldable ? deviceTrack.id : deviceTrack.groupId;
    }

    // Colours the tracks inside groups. "group" gives each track its group's
    // colour. "shades" gives the tracks of a group different colours by their
    // place in it: shades of the group's colour first, then the next colours
    // round the wheel (colors.js). Group tracks keep their own colour. The
    // lock marker is about names: a locked track is coloured by its place
    // like any other. Only the tracks of a locked group are left alone.
    function applyColors(tracks, used) {
        var usingScope = used.scope === 'group';
        var scopeRoot = scopeRootOf(used);
        var changed = 0;
        var places = {};      // group id -> how many of its tracks have gone by
        var rotations = {};   // group id -> the colours for its tracks, in order
        var i, track, entry, group, color, place, wanted, list;

        for (i = 0; i < tracks.length; i++) {
            track = tracks[i];
            if (track.isFoldable || track.groupId === null) { continue; }
            group = known[track.groupId];
            if (!group) { continue; }

            place = hasOwn(places, group.id) ? places[group.id] : 0;
            places[group.id] = place + 1;

            if (!groupIsInScope(group.id, scopeRoot, usingScope)) { continue; }
            if (planner.isLocked(group.name || '', used.lockMarker)) { continue; }
            if (group.color === undefined) { group.color = toInt(point(reader, group.id).get('color')); }

            wanted = group.color;
            if (colorStyle === 'shades') {
                if (!hasOwn(rotations, group.id)) { rotations[group.id] = colors.rotation(group.color); }
                list = rotations[group.id];
                if (list.length) { wanted = list[place % list.length]; }
            }

            entry = known[track.id];
            color = toInt(point(reader, track.id).get('color'));
            if (entry) { entry.color = color; }
            if (color === wanted) { continue; }

            // Live keeps the nearest colour of its own palette. Should that
            // ever differ from the colour asked for, asking again would
            // change nothing and only pile up undo steps.
            if (entry && entry.colorAsked === wanted && entry.colorGot === color) { continue; }

            writing = true;
            try {
                point(reader, track.id).set('color', wanted);
            } finally {
                writing = false;
            }
            changed++;
            if (entry) {
                entry.colorAsked = wanted;
                entry.colorGot = toInt(point(reader, track.id).get('color'));
                entry.color = entry.colorGot;   // the clip check below goes by this
            }
        }
        return changed;
    }

    // ---------------------------------------------------------------- clips

    // The reader is on a clip. Returns 1 if the clip had to be recoloured.
    function paintClip(color) {
        var current = toInt(reader.get('color'));
        if (current === color) { return 0; }
        // Live keeps the nearest colour of the clip palette. Should that ever
        // differ from the track's colour, asking again would change nothing
        // and only pile up undo steps.
        if (hasOwn(clipSnap, color) && clipSnap[color] === current) { return 0; }
        reader.set('color', color);
        if (!hasOwn(clipSnap, color)) { clipSnap[color] = toInt(reader.get('color')); }
        return 1;
    }

    // Every clip of one track: its Session slots, then its Arrangement clips.
    // `visit(value)` is called with the reader on each clip and returns 1 if
    // it changed the clip. Returns how many were changed, or null if the
    // track is no longer at `index` in the track list. `seen`, when given,
    // collects the ids of the Arrangement clips.
    function eachClip(entry, index, scenes, visit, value, seen) {
        var prefix = 'live_set tracks ' + index;
        var changed = 0;
        var ids, i;
        reader.goto(prefix);
        if (String(toInt(reader.id)) !== entry.id) { return null; }
        for (i = 0; i < scenes; i++) {
            reader.goto(prefix + ' clip_slots ' + i + ' clip');
            if (toInt(reader.id) !== 0) { changed += visit(value); }
        }
        ids = parseIds(point(reader, entry.id).get('arrangement_clips'));
        for (i = 0; i < ids.length; i++) {
            if (seen) { seen[ids[i]] = true; }
            point(reader, ids[i]);
            changed += visit(value);
        }
        return changed;
    }

    // Recolours every clip of one track. Returns how many it changed, or
    // null if the track is no longer at `index`.
    function paintTrack(entry, index, color, scenes) {
        var seen = {};
        var changed = eachClip(entry, index, scenes, paintClip, color, seen);
        if (changed !== null) { entry.arr = seen; }
        return changed;
    }

    // Only the Arrangement clips that were not there at the last look. A
    // track can hold hundreds of clips, and Live reports every edit.
    function paintNewArrangementClips(entry, color) {
        var ids = parseIds(point(reader, entry.id).get('arrangement_clips'));
        var seen = entry.arr || {};
        var next = {};
        var changed = 0;
        var i;
        for (i = 0; i < ids.length; i++) {
            next[ids[i]] = true;
            if (!hasOwn(seen, ids[i])) {
                point(reader, ids[i]);
                changed += paintClip(color);
            }
        }
        entry.arr = next;
        return changed;
    }

    function colorOfTrack(entry, fresh) {
        if (fresh || entry.color === undefined) { entry.color = toInt(point(reader, entry.id).get('color')); }
        return entry.color;
    }

    // The clip shown in Clip View, if Live reported a new one since the last
    // look: the clip the user just selected, dropped or pasted.
    function paintDetailClip(usingScope, scopeRoot) {
        var id = detailPending;
        var path, match, entry, color;
        detailPending = null;
        if (id === null) { return 0; }
        point(reader, id);
        path = String(reader.unquotedpath || reader.path || '').replace(/"/g, '');
        match = /^live_set tracks (\d+) (?:clip_slots \d+ clip|arrangement_clips \d+)$/.exec(path);
        if (!match) { return 0; }   // gone again, or not a clip this device colours
        locator.goto('live_set tracks ' + match[1]);
        entry = known[String(toInt(locator.id))];
        if (!entry || entry.foldable || !groupIsInScope(entry.groupId, scopeRoot, usingScope)) { return 0; }
        color = colorOfTrack(entry, false);
        point(reader, id);
        return paintClip(color);
    }

    // Gives clips the colour of their track. A track's clips are looked at
    // when its colour is not the one they were last given, when the track is
    // new to this script, or when `force` says to look at everything; beyond
    // that only the clips Live pointed at. Locked names do not matter here:
    // a locked track's clips follow its colour like any others.
    function applyClips(used, force) {
        var usingScope = used.scope === 'group';
        var scopeRoot = scopeRootOf(used);
        var scenes = -1;
        var changed = 0;
        var i, entry, color, painted;
        for (i = 0; i < trackIds.length; i++) {
            entry = known[trackIds[i]];
            if (!entry || entry.foldable) { continue; }   // a group track holds no clips
            if (!groupIsInScope(entry.groupId, scopeRoot, usingScope)) { continue; }
            color = colorOfTrack(entry, force);
            if (force || entry.clipsAs !== color) {
                if (scenes < 0) { scenes = toInt(song.getcount('scenes')); }
                painted = paintTrack(entry, i, color, scenes);
                if (painted === null) {
                    structureDirty = true;   // the track list moved on: the next pass sorts it out
                    continue;
                }
                changed += painted;
                entry.clipsAs = color;
                entry.arrDirty = false;
            } else if (entry.arrDirty) {
                changed += paintNewArrangementClips(entry, color);
                entry.arrDirty = false;
            }
        }
        changed += paintDetailClip(usingScope, scopeRoot);
        return changed;
    }

    // The status line is short: clips are only mentioned when nothing else
    // changed. `report` has all three numbers.
    function describe(renamed, colored, clips, dry) {
        var parts = [];
        if (dry) { return 'Auto off'; }
        if (renamed) { parts.push('Renamed ' + renamed); }
        if (colored) { parts.push('Coloured ' + colored); }
        if (!parts.length && clips) { return 'Coloured ' + clips + (clips === 1 ? ' clip' : ' clips'); }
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
        var clips = 0;
        var used, tracks, result;
        if (!ready) { return; }
        wantPass = false;
        try {
            if (structureDirty || manual) { syncStructure(); }
            used = currentSettings();
            tracks = snapshot();
            result = planner.plan(tracks, used, memory);
            if (!dry) {
                renamed = applyRenames(result.renames);
                if (colorStyle !== 'off') { colored = applyColors(tracks, used); }
                // In the same call as the names and track colours, so that
                // one undo takes back all three.
                if (clipsFollow) {
                    clips = applyClips(used, !!manual || forceClips);
                    forceClips = false;
                }
            }
            memory = result.nextState;
            stats.passes++;
            stats.lastRenamed = renamed;
            stats.lastColored = colored;
            stats.lastClips = clips;
            stats.totalRenamed += renamed;
            stats.lastMs = now() - started;
            showStatus(describe(renamed, colored, clips, dry));
            note('pass', {
                manual: !!manual,
                dry: dry,
                ms: stats.lastMs,
                tracks: trackIds.length,
                membership: membership,
                observers: observerCount,
                clips: clips,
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

    // A look at the clips only, after one of the clip signals. It never
    // renames or recolours a track, so it cannot redo a pass that was undone.
    // When every clip already has its track's colour, as after an undo, it
    // writes nothing and leaves the status line alone.
    function clipCheck() {
        var started = now();
        var clips;
        if (!ready || !autoUpdate || !clipsFollow) { return; }
        if (structureDirty) {   // the track list is out of date: that takes a pass
            pass(false);
            return;
        }
        try {
            clips = applyClips(currentSettings(), false);
            stats.clipChecks++;
            if (clips) {
                stats.lastClips = clips;
                showStatus(describe(0, 0, clips, false));
            }
            note('clips', { ms: now() - started, clips: clips });
        } catch (e) {
            // Whatever was not reached keeps its old note, so the next
            // signal for that track tries again.
            note('error', { message: String(e) });
            log('Group Therapy: clip check failed: ' + e + '\n');
            showStatus('Error: see Max Console');
        }
    }

    function onTimer() {
        if (wantPass) { pass(false); } else { clipCheck(); }
    }

    // ----------------------------------------------------------- clip names

    // The reader is on a clip. Returns 1 if the clip had to be renamed.
    function nameClip(name) {
        var value = reader.get('name');
        if (decodeName(isList(value) ? joinFrom(value, 0) : value) === name) { return 0; }
        reader.set('name', encodeName(name));
        return 1;
    }

    // The "Rename clips" button: every clip on a track inside a group takes
    // the name its track has right now, lock marker, note and all. Nothing
    // else does this: no pass, no timer and no signal from Live renames a
    // clip. It renames no track and changes no colour, and it is all one
    // call, so one undo takes it back. Scope applies; tracks outside groups
    // are not the device's to name, and neither are their clips.
    function renameClips() {
        var started = now();
        var changed = 0;
        var scenes = -1;
        var used, usingScope, scopeRoot, i, entry, named;
        if (!ready) { return; }
        try {
            syncStructure();
            used = currentSettings();
            usingScope = used.scope === 'group';
            scopeRoot = scopeRootOf(used);
            for (i = 0; i < trackIds.length; i++) {
                entry = known[trackIds[i]];
                if (!entry || entry.foldable || entry.groupId === null) { continue; }
                if (!groupIsInScope(entry.groupId, scopeRoot, usingScope)) { continue; }
                if (scenes < 0) { scenes = toInt(song.getcount('scenes')); }
                named = eachClip(entry, i, scenes, nameClip, readName(entry.id));
                if (named === null) {
                    structureDirty = true;   // the track list moved on under us
                    continue;
                }
                changed += named;
            }
            stats.clipRenames++;
            stats.lastClipsNamed = changed;
            showStatus(changed ? 'Renamed ' + changed + (changed === 1 ? ' clip' : ' clips') : 'Clips up to date');
            note('clipnames', { ms: now() - started, clips: changed });
        } catch (e) {
            note('error', { message: String(e) });
            structureDirty = true;
            log('Group Therapy: renaming clips failed: ' + e + '\n');
            showStatus('Error: see Max Console');
        }
    }

    // ----------------------------------------------------------- public API

    // Call once Live says the device is loaded (live.thisdevice): the Live
    // API cannot be used before that.
    function init() {
        if (ready) { dispose(); }
        debounce = new Task(onTimer, owner);
        poller = new Task(pollMembership, owner);
        reader = new LiveAPI(noop, 'live_set');
        locator = new LiveAPI(noop, 'live_set');
        structureDirty = true;
        ready = true;
        note('init', { settings: settings, autoUpdate: autoUpdate, colorStyle: colorStyle, clips: clipsFollow });
        song = new LiveAPI(onTracks, 'live_set');
        song.property = 'tracks';
        observerCount++;
        watchView();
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
        if (view) { release(view); }
        view = null;
        detailPending = null;
        wantPass = false;
        forceClips = false;
        reader = null;
        locator = null;
        membership = 'unknown';
        ready = false;
    }

    // A control changed. Numbers are positions in the control's list of
    // choices; the names themselves ("smart", "path", ...) work too.
    function setting(name, value) {
        var before = JSON.stringify([settings, autoUpdate, colorStyle, clipsFollow]);
        var id, n;
        switch (String(name)) {
        case 'mode': settings.mode = pick(MODES, value, settings.mode); break;
        case 'nested': settings.nestedStyle = pick(NESTED_STYLES, value, settings.nestedStyle); break;
        case 'separator': settings.pathSeparator = pick(SEPARATORS, value, settings.pathSeparator); break;
        case 'padding': settings.padding = pick(PADDINGS, value, settings.padding); break;
        case 'single': settings.singleStyle = pick(SINGLE_STYLES, value, settings.singleStyle); break;
        case 'scope':
            n = settings.scope;
            settings.scope = pick(SCOPES, value, settings.scope);
            // Other tracks are in reach now: look at all their clips.
            if (settings.scope !== n) { forceClips = true; }
            break;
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
        case 'clips':
            clipsFollow = toInt(value) !== 0;
            for (id in known) {
                if (hasOwn(known, id)) { watchColor(known[id]); }
            }
            watchView();
            break;
        default:
            log('Group Therapy: unknown setting "' + name + '"\n');
            return;
        }
        if (!ready || JSON.stringify([settings, autoUpdate, colorStyle, clipsFollow]) === before) { return; }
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
            clips: clipsFollow,
            settings: settings,
            passes: stats.passes,
            clipChecks: stats.clipChecks,
            totalRenamed: stats.totalRenamed,
            lastRenamed: stats.lastRenamed,
            lastColored: stats.lastColored,
            lastClips: stats.lastClips,
            clipRenames: stats.clipRenames,
            lastClipsNamed: stats.lastClipsNamed,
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
        renameClips: renameClips,
        report: report
    };
}

// ---------------------------------------------------------------------------
// The [v8] object. Messages it understands:
//
//   bang                    from live.thisdevice: the device is loaded
//   setting <name> <value>  a control changed (see `setting` above)
//   rename                  the "Rename now" button
//   renameclips             the "Rename clips" button: clips take their track's name
//   report                  print what it is doing to the Max Console
//
// The outlet sends a short status line ("Renamed 3", "Coloured 2 clips"), one word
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
    'start', 'lock', 'scope', 'color', 'clips'];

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

function renameclips() {
    if (gtDevice) { gtDevice.renameClips(); }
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
