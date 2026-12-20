'use strict';

// Tests for colors.js: Live's palette and the order in which the "Shades"
// style hands its colours to the tracks of a group.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const colors = require('../colors.js');

const { PALETTE, OMITTED_COLORS, rotation } = colors;
const GREYS = PALETTE.map((row) => row[13]);
const hex = (list) => list.map((color) => color.toString(16).toUpperCase().padStart(6, '0'));
const column = (index, firstRow = 0) => [0, 1, 2, 3, 4].map((i) => PALETTE[(firstRow + i) % 5][index]);

// Where Live keeps the palette it hands to control surfaces.
const LIVE_PALETTE = '/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/MIDI Remote Scripts/ableton/v3/control_surface/colors.pyc';

describe('the palette', () => {
  it('is Live\'s chooser: five rows of fourteen, seventy different colours', () => {
    assert.equal(PALETTE.length, 5);
    for (const row of PALETTE) assert.equal(row.length, 14);
    assert.equal(new Set(PALETTE.flat()).size, 70);
    assert.equal(colors.FAMILIES.length, 14);
  });

  it('has only colours that Live itself lists', { skip: !fs.existsSync(LIVE_PALETTE) && 'Live 12 Suite is not installed here' }, () => {
    const table = fs.readFileSync(LIVE_PALETTE);
    const missing = PALETTE.flat().filter((color) => {
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32LE(color, 0);
      return !table.includes(bytes);
    });
    assert.deepEqual(hex(missing), []);
  });

  it('keeps one hue to a column, apart from the greys', () => {
    const hueOf = (color) => {
      const [r, g, b] = [(color >> 16) & 255, (color >> 8) & 255, color & 255].map((v) => v / 255);
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max - min < 0.1) return null;                       // too grey to have a hue worth the name
      let hue;
      if (max === r) hue = ((g - b) / (max - min)) % 6;
      else if (max === g) hue = (b - r) / (max - min) + 2;
      else hue = (r - g) / (max - min) + 4;
      return (hue * 60 + 360) % 360;
    };
    for (let index = 0; index < 13; index++) {
      const hues = column(index).map(hueOf).filter((hue) => hue !== null);
      const spread = Math.max(...hues.map((a) => Math.max(...hues.map((b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))))));
      assert.ok(spread <= 75, `${colors.FAMILIES[index]}: hues ${hues.map(Math.round)} are ${Math.round(spread)} degrees apart`);
    }
    for (const grey of GREYS) assert.equal(hueOf(grey), null);
  });

  it('finds a colour\'s place, and the nearest place for a colour Live does not have', () => {
    assert.deepEqual(colors.locate(0xFF3636), { row: 1, column: 0 });
    assert.deepEqual(colors.locate(0x3C3C3C), { row: 4, column: 13 });
    assert.equal(colors.familyOf(0x10A4EE), 'sky blue');
    assert.equal(colors.nearest(0xFE3535), 0xFF3636);
    assert.equal(colors.nearest(0x000000), 0x3C3C3C);
  });
});

describe('the colours left out', () => {
  it('are the brown family, the two brown shades among the oranges, and the three reserved colours', () => {
    const RESERVED = [0x1AFF2F, 0xFFF034, 0xFF3636];     // bright green, yellow, red
    assert.deepEqual(hex(OMITTED_COLORS.slice().sort()), hex([...column(2), 0xB78256, 0xA95131, ...RESERVED].sort()));
    assert.equal(new Set(OMITTED_COLORS).size, OMITTED_COLORS.length);
    for (const color of OMITTED_COLORS) assert.ok(PALETTE.flat().includes(color), `${hex([color])} is a palette colour`);
  });

  it('never reach a track, whatever the group\'s colour', () => {
    for (const groupColor of PALETTE.flat()) {
      const given = rotation(groupColor);
      for (const color of OMITTED_COLORS) assert.equal(given.includes(color), false);
    }
  });

  it('can be replaced by another list', () => {
    assert.equal(rotation(0xFF3636, { omit: [] }).length, 64);
    assert.deepEqual(hex(rotation(0xF66C03, { omit: [] }).slice(0, 9)), hex([...column(1, 2).slice(0, 4), ...column(2, 1)]));
    const noPales = rotation(0xFF3636, { omit: PALETTE[2] });
    assert.equal(noPales.length, 51);
    assert.equal(noPales.includes(0xE2675A), false);
  });

  it('give an empty list when nothing is left', () => {
    assert.deepEqual(rotation(0xFF3636, { omit: PALETTE.flat() }), []);
  });
});

describe('the order of the colours', () => {
  it('red group: the other reds, the oranges, the yellows, and on round the wheel', () => {
    assert.deepEqual(hex(rotation(0xFF3636).slice(0, 12)), hex([
      0xE2675A, 0xC6928B, 0xAF3333, 0xFF94A6,               // the reds after the group's own
      0xF66C03, 0xFFA374, 0xFFA529,                         // oranges, without the brown shades
      0xEDFFAE, 0xBFBA69, 0xDBC300, 0xF7F47C,               // no browns: straight on to the yellows, without the reserved one
      0x87FF67,                                             // then the limes
    ]));
  });

  it('orange group: the other oranges, then the yellows', () => {
    assert.deepEqual(hex(rotation(0xF66C03).slice(0, 5)), hex([0xFFA374, 0xFFA529, 0xEDFFAE, 0xBFBA69, 0xDBC300]));
  });

  it('passes over the reserved green, yellow and red inside their own colour families', () => {
    assert.deepEqual(hex(rotation(0x3DC300).slice(0, 4)), hex([0xBAD074, 0x7DB04D, 0x539F31, 0x00BFAF]));   // greens, then teals
    assert.deepEqual(hex(rotation(0xF7F47C).slice(0, 4)), hex([0xEDFFAE, 0xBFBA69, 0xDBC300, 0xBFFB00]));   // yellows, then limes
    assert.deepEqual(hex(rotation(0xFF94A6).slice(0, 4)), hex([0xE2675A, 0xC6928B, 0xAF3333, 0xFFA529]));   // reds, then oranges
  });

  it('still colours the tracks of a group that has a reserved colour itself', () => {
    assert.deepEqual(hex(rotation(0x1AFF2F).slice(0, 5)), hex([0x3DC300, 0xBAD074, 0x7DB04D, 0x539F31, 0x25FFA8]));
    assert.deepEqual(hex(rotation(0xFFF034).slice(0, 5)), hex([0xEDFFAE, 0xBFBA69, 0xDBC300, 0xF7F47C, 0x87FF67]));
  });

  it('blue group: blues, purples, pinks, then back to the reds', () => {
    const given = rotation(0x10A4EE);
    const families = given.map((color) => colors.familyOf(color)).filter((name, i, all) => name !== all[i - 1]);
    assert.deepEqual(families, ['sky blue', 'blue', 'violet', 'purple', 'pink', 'red', 'orange', 'yellow', 'lime', 'green', 'teal', 'cyan']);
    assert.deepEqual(hex(given.slice(0, 4)), hex(column(8, 2).slice(0, 4)));
  });

  it('never gives a track the group\'s own colour, and uses each colour once', () => {
    for (const groupColor of PALETTE.flat()) {
      const given = rotation(groupColor);
      assert.equal(new Set(given).size, given.length);
      assert.equal(given.includes(groupColor), false);
    }
  });

  it('starts with the next shade of the group\'s colour', () => {
    assert.equal(rotation(0xFF3636)[0], 0xE2675A);
    assert.equal(rotation(0xAF3333)[0], 0xFF94A6);     // from the bottom row back to the top
    assert.equal(rotation(0x10A4EE)[0], 0xCDF1F8);
  });

  it('gives a coloured group every colour but its own, the browns and the greys', () => {
    for (const groupColor of PALETTE.flat().filter((color) => !GREYS.includes(color))) {
      const given = rotation(groupColor);
      assert.equal(given.length, 65 - OMITTED_COLORS.length - (OMITTED_COLORS.includes(groupColor) ? 0 : 1));
      assert.equal(given.some((color) => GREYS.includes(color)), false);
    }
  });

  it('keeps a grey group grey', () => {
    assert.deepEqual(hex(rotation(0xD0D0D0)), hex([0xA9A9A9, 0x7B7B7B, 0x3C3C3C, 0xFFFFFF]));
  });

  it('starts a brown group\'s tracks at the next colour that is allowed', () => {
    assert.deepEqual(hex(rotation(0x99724B).slice(0, 3)), hex([0xEDFFAE, 0xBFBA69, 0xDBC300]));
    assert.deepEqual(hex(rotation(0xB78256).slice(0, 4)), hex([0xFFA529, 0xF66C03, 0xFFA374, 0xBFBA69]));
  });

  it('treats a colour Live does not have as the nearest one it has', () => {
    assert.deepEqual(rotation(0xFE3535), rotation(0xFF3636));
  });
});

describe('colors.js source', () => {
  it('sticks to ES5 syntax and methods, like planner.js', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'colors.js'), 'utf8');
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
    const banned = {
      'arrow function': /=>/,
      'template literal': /`/,
      'let/const/class': /\b(let|const|class|async|await|yield|import)\b/,
      'spread or rest': /\.\.\./,
      'ES2015+ method': /\.(includes|startsWith|endsWith|padStart|padEnd|repeat|find|findIndex|fill|flat|flatMap|assign|entries|values|from|of)\(/,
      'double-quoted string': /"/,
    };
    for (const [what, pattern] of Object.entries(banned)) {
      assert.equal(pattern.test(code), false, `colors.js uses ${what}`);
    }
  });
});
