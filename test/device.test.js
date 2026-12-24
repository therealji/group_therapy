'use strict';

// Tests for the device itself: the generated patch (device/GroupTherapy.maxpat),
// what happens when it is run in a mini Max against a fake Live, and the
// .amxd file. None of this needs Live or Max. What only Live can show is
// listed at the end of this file.

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { outputs, bundle, DEVICE_DIR } = require('../build.js');
const patch = require('../patch.js');
const planner = require('../planner.js');
const { FakeLive } = require('./fake_live.js');
const { MiniMax, atoms } = require('./mini_max.js');
const { t, auto, g } = require('./helpers.js');

const DEBOUNCE = 200;
const BLANK_DEVICE = '/Applications/Ableton Live 12 Suite.app/Contents/App-Resources/Misc/Max Devices/Max Audio Effect.amxd';

const onDisk = (name) => fs.readFileSync(path.join(DEVICE_DIR, name));
const patcher = () => JSON.parse(onDisk('GroupTherapy.maxpat').toString('utf8')).patcher;
const boxesOf = (p) => p.boxes.map((entry) => entry.box);
const firstWord = (box) => (box.maxclass === 'newobj' ? atoms(box.text)[0] : box.maxclass);

// What the handoff asks for: each control, the object it should be, and what
// each of its positions must mean to the planner.
const CHOICES = ['mode', 'lockMarker', 'nestedStyle', 'pathSeparator', 'padding', 'singleStyle', 'startAt', 'scope'];
const SMART = Object.fromEntries(CHOICES.map((key) => [key, planner.DEFAULT_SETTINGS[key]]));
const EXPECTED = {
  mode: { kind: 'live.tab', initial: 0, means: [{ mode: 'smart' }, { mode: 'all' }] },
  auto: { kind: 'live.toggle', initial: 1, means: [{ autoUpdate: false }, { autoUpdate: true }] },
  nested: { kind: 'live.menu', initial: 0, means: [{ nestedStyle: 'inner' }, { nestedStyle: 'path' }] },
  separator: { kind: 'live.menu', initial: 0, means: [{ pathSeparator: ' ' }, { pathSeparator: '/' }, { pathSeparator: '-' }] },
  padding: { kind: 'live.menu', initial: 0, means: [{ padding: 'none' }, { padding: 'auto' }, { padding: 'always' }] },
  start: { kind: 'live.tab', initial: 1, means: [{ startAt: 0 }, { startAt: 1 }] },
  single: { kind: 'live.menu', initial: 0, means: [{ singleStyle: 'numbered' }, { singleStyle: 'plain' }] },
  lock: { kind: 'live.menu', initial: 0, means: [{ lockMarker: '*' }, { lockMarker: '!' }, { lockMarker: '~' }, { lockMarker: '+' }, { lockMarker: '' }] },
  scope: { kind: 'live.menu', initial: 0, means: [{ scope: 'all' }, { scope: 'group' }] },
  color: { kind: 'live.menu', initial: 2, means: [{ colorStyle: 'off' }, { colorStyle: 'group' }, { colorStyle: 'shades' }] },
  clips: { kind: 'live.toggle', initial: 1, means: [{ clips: false }, { clips: true }] },
};

const lives = [];
const maxes = [];

afterEach(() => {
  for (const max of maxes.splice(0)) {
    assert.deepEqual(max.notUnderstood, [], 'an object in the patch got a message it does not understand');
  }
  for (const live of lives.splice(0)) {
    assert.deepEqual(live.violations, [], 'the device broke one of Live\'s rules');
  }
});

/** The device as built, loaded into a fake set. */
function device(outline, { stored, controlsSpeak, prepare, settle = true } = {}) {
  const live = new FakeLive();
  lives.push(live);
  live.load(outline);
  if (prepare) prepare(live);
  const max = new MiniMax(patcher(), live, { stored });
  maxes.push(max);
  max.load({ controlsSpeak });
  if (settle) live.advance(DEBOUNCE);
  const report = () => {
    max.click(max.ofClass('message').find((box) => box.text === 'report'));
    const line = live.console[live.console.length - 1];
    return JSON.parse(line.replace(/^Group Therapy: /, ''));
  };
  /** What the script believes, flattened: planner settings, auto-update, the colour style and clip colours. */
  const believes = () => {
    const info = report();
    const choices = Object.fromEntries(CHOICES.map((key) => [key, info.settings[key]]));
    return { ...choices, autoUpdate: info.autoUpdate, colorStyle: info.colorStyle, clips: info.clips };
  };
  return { live, max, ids: live.ids, report, believes };
}

const drums = () => [
  g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2'), t('Sub layer', 'custom'), t('Thump*', 'locked')], 'kick'),
  g('Snare', [auto('MIDI', 's1')], 'snare'),
  auto('Audio', 'loose'),
];

describe('the files in device/', () => {
  it('are built from the current sources', () => {
    for (const [name, contents] of Object.entries(outputs())) {
      assert.ok(fs.existsSync(path.join(DEVICE_DIR, name)), `device/${name} is missing: run \`npm run build\``);
      assert.ok(onDisk(name).equals(contents), `device/${name} is stale: run \`npm run build\``);
    }
  });

  it('carry the whole script inside the patch, so the device is one file', () => {
    const scripts = boxesOf(patcher()).filter((box) => firstWord(box) === 'v8');
    assert.equal(scripts.length, 1);
    assert.match(scripts[0].text, /@embed 1/);
    assert.equal(scripts[0].textfile.embed, 1);
    assert.equal(scripts[0].textfile.text, bundle());
  });
});

describe('GroupTherapy.maxpat', () => {
  it('has every control the handoff asks for, as the kind of object it asks for', () => {
    const boxes = boxesOf(patcher());
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const box = boxes.find((candidate) => candidate.varname === `gt_${name}`);
      assert.ok(box, `control "${name}"`);
      assert.equal(box.maxclass, expected.kind, name);
      const saved = box.saved_attribute_attributes.valueof;
      assert.equal(saved.parameter_enum.length, expected.means.length, `${name}: number of choices`);
      assert.equal(saved.parameter_mmax, expected.means.length - 1, `${name}: range`);
      assert.equal(saved.parameter_initial_enable, 1, `${name}: has a default`);
      assert.deepEqual(saved.parameter_initial, [expected.initial], `${name}: default`);
    }
    for (const [name, text] of [['rename', 'Rename now'], ['renameclips', 'Rename clips']]) {
      const button = boxes.find((candidate) => candidate.varname === `gt_${name}`);
      assert.equal(button.maxclass, 'live.text', name);
      assert.equal(button.mode, 0, `${name}: a button, not a switch`);
      assert.equal(button.text, text);
      assert.equal(button.saved_attribute_attributes.valueof.parameter_invisible, 2, `${name}: neither saved nor automated`);
    }
    assert.equal(patch.BUTTONS.length, 2);
    assert.equal(patch.CONTROLS.length, Object.keys(EXPECTED).length, 'a control was added: describe it in EXPECTED');
  });

  it('starts in Smart mode with auto-update on, Inner names, Shades colours and clip colours on', () => {
    const { believes } = device(drums());
    assert.deepEqual(believes(), {
      ...SMART,
      autoUpdate: true,
      colorStyle: 'shades',
      clips: true,
    });
  });

  it('gives every parameter its own name, and Live a list of them', () => {
    const p = patcher();
    const parameters = boxesOf(p).filter((box) => box.parameter_enable === 1);
    assert.equal(parameters.length, patch.CONTROLS.length + patch.BUTTONS.length);
    const longNames = parameters.map((box) => box.saved_attribute_attributes.valueof.parameter_longname);
    const scriptingNames = parameters.map((box) => box.varname);
    assert.equal(new Set(longNames).size, longNames.length);
    assert.equal(new Set(scriptingNames).size, scriptingNames.length);
    assert.deepEqual(Object.keys(p.parameters).sort(), parameters.map((box) => box.id).sort());
    for (const box of parameters) {
      assert.ok(box.annotation && box.annotation_name, `${box.varname}: text for Live's Info View`);
    }
  });

  it('joins only outlets and inlets that exist', () => {
    const p = patcher();
    const byId = new Map(boxesOf(p).map((box) => [box.id, box]));
    assert.equal(byId.size, p.boxes.length, 'box ids are unique');
    for (const { patchline } of p.lines) {
      const [from, outlet] = patchline.source;
      const [to, inlet] = patchline.destination;
      assert.ok(byId.has(from) && byId.has(to), `cord ${from} -> ${to}`);
      assert.ok(outlet < byId.get(from).numoutlets, `${byId.get(from).text || from} has no outlet ${outlet}`);
      assert.ok(inlet < byId.get(to).numinlets, `${byId.get(to).text || to} has no inlet ${inlet}`);
    }
  });

  it('sends every control to the script as "setting <name> <position>"', () => {
    const p = patcher();
    const byId = new Map(boxesOf(p).map((box) => [box.id, box]));
    const next = (box, outlet = 0) => p.lines
      .map((line) => line.patchline)
      .filter((cord) => cord.source[0] === box.id && cord.source[1] === outlet)
      .map((cord) => byId.get(cord.destination[0]));
    for (const name of Object.keys(EXPECTED)) {
      const control = boxesOf(p).find((box) => box.varname === `gt_${name}`);
      const [prepend, ...others] = next(control);
      assert.equal(others.length, 0, name);
      assert.equal(prepend.text, `prepend setting ${name}`);
      assert.deepEqual(next(prepend).map(firstWord), ['v8']);
    }
  });

  it('passes audio straight through, left and right', () => {
    const p = patcher();
    const find = (word) => boxesOf(p).find((box) => firstWord(box) === word);
    const cords = p.lines.map((line) => line.patchline)
      .filter((cord) => cord.source[0] === find('plugin~').id)
      .map((cord) => [cord.source[1], cord.destination[0], cord.destination[1]])
      .sort();
    assert.deepEqual(cords, [[0, find('plugout~').id, 0], [1, find('plugout~').id, 1]]);
  });

  it('lays the controls out inside the device, without overlaps', () => {
    const p = patcher();
    assert.equal(p.openinpresentation, 1, 'the device view is the presentation view');
    assert.equal(p.openrect[3], patch.DEVICE_HEIGHT);
    assert.equal(p.devicewidth, patch.DEVICE_WIDTH);
    const onShow = boxesOf(p).filter((box) => box.presentation === 1);
    assert.equal(onShow.length, patch.CONTROLS.length + patch.CONTROLS.filter((c) => c.label).length + patch.BUTTONS.length + 2,
      'controls, their labels, the buttons, the title and the status line');
    for (const box of onShow) {
      const [x, y, w, h] = box.presentation_rect;
      const what = box.varname || box.text;
      assert.ok(x >= 0 && y >= 0 && x + w <= patch.DEVICE_WIDTH && y + h <= patch.DEVICE_HEIGHT, `${what} is outside the device`);
    }
    for (let i = 0; i < onShow.length; i++) {
      for (let j = i + 1; j < onShow.length; j++) {
        const [ax, ay, aw, ah] = onShow[i].presentation_rect;
        const [bx, by, bw, bh] = onShow[j].presentation_rect;
        const apart = ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay;
        assert.ok(apart, `${onShow[i].varname || onShow[i].text} overlaps ${onShow[j].varname || onShow[j].text}`);
      }
    }
  });
});

describe('the device, run in a mini Max against a fake Live', () => {
  it('names the tracks when it loads, keeping custom and locked names', () => {
    const { live, max } = device(drums());
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Sub layer', 'Thump*', 'Snare', 'Snare 1', '8-Audio']);
    // Colours are on from the start: every track in a group, the locked one included.
    assert.equal(max.shown('gt_status'), 'Renamed 3, Coloured 5');
  });

  it('follows a group being renamed, and tracks being added', () => {
    const { live, max, ids } = device(drums());
    live.userRename(ids.kick, 'BD');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names().slice(0, 5), ['BD', 'BD 1', 'BD 2', 'Sub layer', 'Thump*']);

    live.userAdd({ groupId: ids.kick }, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names().slice(0, 6), ['BD', 'BD 1', 'BD 2', 'BD 3', 'Sub layer', 'Thump*']);
    // The new track is first in the group, so the colours after it move along.
    assert.equal(max.shown('gt_status'), 'Renamed 3, Coloured 5');
  });

  it('keeps a note after a dash, and renumbers the name in front of it', () => {
    const { live, ids } = device(drums());
    live.userRename(ids.k2, 'Kick 2 - Sub');
    live.userMove(ids.k2, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names().slice(0, 5), ['Kick', 'Kick 1 - Sub', 'Kick 2', 'Sub layer', 'Thump*']);
  });

  it('takes one Cmd+Z to undo a pass, and does not redo it behind your back', () => {
    const { live, ids } = device(drums());
    live.userRename(ids.kick, 'BD');
    live.advance(DEBOUNCE);
    assert.equal(live.undo(), 2, 'both renames of the pass in one step');
    live.advance(5000);
    assert.deepEqual(live.names().slice(0, 3), ['BD', 'Kick 1', 'Kick 2']);
  });

  for (const [name, expected] of Object.entries(EXPECTED)) {
    it(`control "${name}" changes its own setting and nothing else`, () => {
      const { max, believes } = device(drums());
      const start = believes();
      const order = expected.means.map((_, position) => position);
      // Visit every position, ending away from the default and coming back.
      for (const position of [...order, ...order.reverse()]) {
        max.choose(`gt_${name}`, position);
        assert.deepEqual(believes(), { ...start, ...expected.means[position] }, `${name} at ${position}`);
      }
    });
  }

  it('picks up the values saved with the set, however Max wakes the controls', () => {
    const stored = { gt_mode: 1, gt_auto: 0, gt_nested: 1, gt_separator: 2, gt_padding: 2, gt_start: 0, gt_single: 1, gt_lock: 1, gt_scope: 1, gt_color: 1, gt_clips: 0 };
    const expected = {
      ...SMART,
      mode: 'all', nestedStyle: 'path', pathSeparator: '-', padding: 'always', startAt: 0,
      singleStyle: 'plain', lockMarker: '!', scope: 'group',
      autoUpdate: false, colorStyle: 'group', clips: false,
    };
    for (const controlsSpeak of [true, false]) {
      const { believes, max } = device(drums(), { stored, controlsSpeak });
      assert.deepEqual(believes(), expected, `controls speak at load: ${controlsSpeak}`);
      assert.equal(max.named('gt_auto').value, 0, 'loading must not flip a switch');
      assert.equal(max.named('gt_clips').value, 0, 'loading must not flip a switch');
      assert.equal(max.named('gt_color').value, 1, 'loading must not change a menu');
    }
  });

  it('with auto-update off, changes nothing until Rename now is pressed', () => {
    const { live, max, ids } = device(drums(), { stored: { gt_auto: 0 } });
    assert.deepEqual(live.names().slice(0, 3), ['Kick', '2-Audio', '3-Audio']);
    assert.equal(max.shown('gt_status'), 'Auto off');

    live.userRename(ids.kick, 'BD');
    live.advance(5000);
    assert.deepEqual(live.names().slice(0, 3), ['BD', '2-Audio', '3-Audio']);

    max.click('gt_rename');
    assert.deepEqual(live.names().slice(0, 5), ['BD', 'BD 1', 'BD 2', 'Sub layer', 'Thump*']);
    assert.equal(max.shown('gt_status'), 'Renamed 3, Coloured 5');

    max.click('gt_rename');
    assert.equal(max.shown('gt_status'), 'Up to date');
  });

  it('applies a control as soon as it is touched', () => {
    const { live, max } = device(drums());
    max.choose('gt_padding', 2);
    max.choose('gt_mode', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 01', 'Kick 02', 'Kick 03', 'Thump*', 'Snare', 'Snare 01', '8-Audio']);
    max.choose('gt_lock', 4);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names().slice(0, 5), ['Kick', 'Kick 01', 'Kick 02', 'Kick 03', 'Kick 04']);
  });

  it('colours the tracks in Shades from the start, and follows the Colours menu', () => {
    const { live, max, ids } = device(drums());
    live.userSetColor(ids.kick, 0xFF3636);
    live.advance(DEBOUNCE);
    // Kick's four tracks: two renamed, one with a name of its own, one locked.
    // All four are coloured: Mode and the lock are about names.
    assert.deepEqual(live.colors().slice(0, 5), [0xFF3636, 0xE2675A, 0xC6928B, 0xAF3333, 0xFF94A6]);
    max.choose('gt_color', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.colors().slice(0, 5), [0xFF3636, 0xFF3636, 0xFF3636, 0xFF3636, 0xFF3636]);
    max.choose('gt_color', 0);
    live.userSetColor(ids.kick, 0x10A4EE);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.colors().slice(0, 5), [0x10A4EE, 0xFF3636, 0xFF3636, 0xFF3636, 0xFF3636]);
  });

  it('gives clips their track\'s colour from the start, and follows the Clips switch', () => {
    const PINK = 0xFF39D4;
    const GREEN = 0x3DC300;
    const { live, max, ids } = device(drums(), {
      prepare: (l) => {
        l.track(l.ids.kick).color = 0xFF3636;
        l.putClip(l.ids.k1, 0, PINK);
        l.putClip(l.ids.k1, 'arrangement', PINK);
        l.putClip(l.ids.loose, 2, PINK);
      },
    });
    // k1 is the first track of a red group; `loose` is in no group and keeps colour 0.
    assert.deepEqual(live.clipColors(ids.k1), [0xE2675A, 0xE2675A]);
    assert.deepEqual(live.clipColors(ids.loose), [0]);
    assert.equal(max.shown('gt_status'), 'Renamed 3, Coloured 5');

    live.userSetColor(ids.loose, GREEN);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.clipColors(ids.loose), [GREEN]);
    assert.equal(max.shown('gt_status'), 'Coloured 1 clip');

    max.choose('gt_clips', 0);
    live.userSetColor(ids.loose, PINK);
    live.advance(5000);
    assert.deepEqual(live.clipColors(ids.loose), [GREEN], 'Clips off: left alone');

    max.choose('gt_clips', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.clipColors(ids.loose), [PINK]);
  });

  it('renames clips only when Rename clips is pressed, and one Cmd+Z takes it back', () => {
    const { live, max, ids } = device(drums(), {
      prepare: (l) => {
        l.putClip(l.ids.k1, 0, undefined, 'amen break');
        l.putClip(l.ids.k1, 'arrangement', undefined, 'take 4');
        l.putClip(l.ids.custom, 1, undefined, '');
        l.putClip(l.ids.loose, 0, undefined, 'reference');
      },
    });
    live.userRename(ids.kick, 'BD');
    live.advance(DEBOUNCE);
    max.click('gt_rename');
    assert.deepEqual(live.clipNames(ids.k1), ['amen break', 'take 4'], 'passes and Rename now leave clip names alone');

    max.click('gt_renameclips');
    assert.deepEqual(live.clipNames(ids.k1), ['BD 1', 'BD 1']);
    assert.deepEqual(live.clipNames(ids.custom), ['Sub layer']);
    assert.deepEqual(live.clipNames(ids.loose), ['reference'], 'not in a group: not the device\'s to name');
    assert.equal(max.shown('gt_status'), 'Renamed 3 clips');

    assert.equal(live.undo(), 3);
    assert.deepEqual(live.clipNames(ids.k1), ['amen break', 'take 4']);
    live.advance(5000);
    assert.deepEqual(live.clipNames(ids.k1), ['amen break', 'take 4'], 'and it stays undone');
    assert.deepEqual(live.names().slice(0, 3), ['BD', 'BD 1', 'BD 2']);

    max.click('gt_renameclips');
    max.click('gt_renameclips');
    assert.equal(max.shown('gt_status'), 'Clips up to date');
  });

  it('survives Live banging live.thisdevice again, as it does when the device is saved', () => {
    const { live, max, ids, report } = device(drums());
    const before = report().observers;
    max.load();
    live.advance(DEBOUNCE);
    assert.equal(report().observers, before, 'no second set of observers');
    live.userRename(ids.snare, 'SD');
    live.advance(DEBOUNCE);
    assert.equal(live.names()[6], 'SD 1');
  });

  it('lets go of Live when the device is deleted', () => {
    const { live, max } = device(drums());
    max.close();
    assert.equal(live.observers.size, 0);
    assert.equal(live.timers.size, 0);
  });
});

describe('GroupTherapy.amxd', () => {
  const parse = (bytes) => ({
    magic: bytes.subarray(0, 4).toString('latin1'),
    version: bytes.readUInt32LE(4),
    type: bytes.subarray(8, 12).toString('latin1'),
    metaTag: bytes.subarray(12, 16).toString('latin1'),
    metaLength: bytes.readUInt32LE(16),
    meta: bytes.readUInt32LE(20),
    patchTag: bytes.subarray(24, 28).toString('latin1'),
    patchLength: bytes.readUInt32LE(28),
    body: bytes.subarray(32),
  });
  const documentOf = (file) => JSON.parse(file.body.subarray(0, file.body.length - 1).toString('utf8'));

  it('is a Max Audio Effect container around the same patch', () => {
    const file = parse(onDisk('GroupTherapy.amxd'));
    assert.deepEqual(
      [file.magic, file.version, file.type, file.metaTag, file.metaLength, file.meta, file.patchTag],
      ['ampf', 4, 'aaaa', 'meta', 4, 0, 'ptch'],
    );
    assert.equal(file.patchLength, file.body.length, 'the length field covers the rest of the file');
    assert.equal(file.body[file.body.length - 1], 0, 'closing zero byte');
    assert.equal(file.body.subarray(file.body.length - 3).toString('latin1'), '}\n\0');

    const inside = documentOf(file).patcher;
    const loose = patcher();
    assert.deepEqual(inside.boxes, loose.boxes);
    assert.deepEqual(inside.lines, loose.lines);
    assert.deepEqual(inside.parameters, loose.parameters);
    assert.equal(inside.project.amxdtype, Buffer.from('aaaa').readUInt32BE(0), 'marked as an audio effect');
  });

  it('matches the blank Max Audio Effect that ships with Live', { skip: !fs.existsSync(BLANK_DEVICE) && 'Live 12 Suite is not installed here' }, () => {
    const blank = parse(fs.readFileSync(BLANK_DEVICE));
    const ours = parse(onDisk('GroupTherapy.amxd'));
    assert.ok(onDisk('GroupTherapy.amxd').subarray(0, 28).equals(fs.readFileSync(BLANK_DEVICE).subarray(0, 28)), 'same header');
    assert.equal(blank.patchLength, blank.body.length, 'the blank device is laid out the way this test assumes');

    const theirs = documentOf(blank).patcher;
    const mine = documentOf(ours).patcher;
    const missing = Object.keys(theirs).filter((key) => !(key in mine));
    assert.deepEqual(missing, [], 'every patcher setting Live\'s blank device saves');
    assert.deepEqual(mine.project, theirs.project);
    assert.deepEqual(mine.openrect, theirs.openrect, 'the fixed device height');
  });
});

// Not covered here, because only Live and Max can show it:
//   - that Live accepts the generated .amxd (the container and the patch are
//     checked against Live's own files, but never loaded);
//   - how the controls look in Live's device view;
//   - whether Live folds one pass into a single undo step;
//   - whether Live lets a device observe `group_track`, or the poll is used.
