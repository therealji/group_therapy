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
