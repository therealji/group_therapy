'use strict';

// Tests for the Live API layer, run against the fake Live in fake_live.js.
// After every test, the fake must have recorded no breach of Live's rules
// (no change made inside a notification, no read of a deleted object).

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createGroupTherapy } = require('../group_therapy.js');
const { bundle, OUTPUT } = require('../build.js');
const { FakeLive } = require('./fake_live.js');
const { t, auto, g } = require('./helpers.js');

const DEBOUNCE = 200;
const lives = [];

afterEach(() => {
  for (const live of lives.splice(0)) {
    assert.deepEqual(live.violations, [], 'the layer broke one of Live\'s rules');
  }
});

/**
 * A fake set with the device loaded into it. By default the load-time pass
 * has already run when this returns.
 *   live      options for FakeLive
 *   settings  { name: value } sent as control messages before the device loads
 *   device    outline id of the track the device sits on (default: the master)
 *   prepare   (live) => {} to touch the set before the device loads
 *   settle    false to stop before the load-time pass
 */
// Colours and clip colours are off here unless a test asks for them: most of
// these tests are about names, and count what the device reads and writes.
function boot(outline, { live: liveOptions, settings: asked = {}, device, prepare, settle = true } = {}) {
  const settings = { color: 0, clips: 0, ...asked };
  const live = new FakeLive(liveOptions);
  lives.push(live);
  live.load(outline);
  if (device) live.placeDevice(typeof device === 'string' ? { track: live.ids[device] } : device);
  if (prepare) prepare(live);
  const therapy = createGroupTherapy(live.env());
  for (const [name, value] of Object.entries(settings)) therapy.setting(name, value);
  therapy.init();
  if (settle) live.advance(DEBOUNCE);
  return { live, therapy, ids: live.ids };
}

const kickAndLoose = () => [
  g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2')], 'kick'),
  auto('Audio', 'loose'),
];

const kickAndSnare = () => [
  g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2')], 'kick'),
  g('Snare', [auto('Audio', 's1')], 'snare'),
  auto('Audio', 'loose'),
];

describe('loading', () => {
  it('touches nothing in Live until Live says the device is loaded', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load(kickAndLoose());
    const therapy = createGroupTherapy(live.env());
    therapy.setting('mode', 1);
    therapy.renameNow();
    therapy.report();
    live.advance(5000);
    assert.equal(live.calls.created, 0);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio']);
  });

  it('names the tracks a moment after loading, not during', () => {
    const { live } = boot(kickAndLoose(), { settle: false });
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio']);
    live.advance(DEBOUNCE - 1);
    assert.equal(live.sets.length, 0);
    live.advance(1);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio']);
    assert.equal(live.status, 'Renamed 2');
  });

  it('reports "Up to date" when there is nothing to do', () => {
    const { live } = boot([g('Kick', [t('Kick 1'), t('Kick 2')])]);
    assert.equal(live.sets.length, 0);
    assert.equal(live.status, 'Up to date');
  });
});

describe('auto-update', () => {
  it('follows a renamed group, after the debounce time', () => {
    const { live, ids } = boot(kickAndLoose());
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE - 1);
    assert.deepEqual(live.names(), ['Kik', 'Kick 1', 'Kick 2', '4-Audio']);
    live.advance(1);
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2', '4-Audio']);
  });

  it('turns a burst of changes into one pass', () => {
    const { live, therapy, ids } = boot(kickAndLoose());
    assert.equal(therapy.report().passes, 1);
    for (let i = 0; i < 10; i++) {
      live.userRename(ids.kick, `K${i}`);
      live.advance(20);
    }
    live.advance(DEBOUNCE - 21);          // 199 ms after the last change
    assert.equal(therapy.report().passes, 1);
    live.advance(1);
    assert.equal(therapy.report().passes, 2);
    assert.deepEqual(live.names(), ['K9', 'K9 1', 'K9 2', '4-Audio']);
  });

  it('names a track added to a group', () => {
    const { live, ids } = boot(kickAndLoose());
    live.userAdd({ groupId: ids.kick }, 3);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', '5-Audio']);
  });

  it('renumbers after a track is deleted', () => {
    const { live, ids } = boot(kickAndLoose());
    live.userDelete(ids.k1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', '3-Audio']);
  });

  it('renumbers after tracks are reordered', () => {
    const { live, ids } = boot(kickAndLoose());
    live.userMove(ids.k2, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.tracks.map((track) => track.id), [ids.kick, ids.k2, ids.k1, ids.loose]);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio']);
  });

  it('keeps a note after a dash while the number follows the track', () => {
    const { live, ids } = boot([g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2'), auto('Audio', 'k3')], 'kick')]);
    live.userRename(ids.k3, 'Kick 3 - Sub');
    live.advance(5000);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3 - Sub']);

    live.userMove(ids.k3, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1 - Sub', 'Kick 2', 'Kick 3']);

    live.userAdd({ groupId: ids.kick }, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2 - Sub', 'Kick 3', 'Kick 4']);

    // One undo takes the pass back, note and all, and it stays undone.
    assert.equal(live.undo(), 4);
    live.advance(5000);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', 'Kick 1 - Sub', 'Kick 2', 'Kick 3']);
  });

  it('renames a track dragged from one group to another', () => {
    const { live, ids } = boot(kickAndSnare());
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', '6-Audio']);
    live.userMove(ids.k1, 4, ids.snare);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Snare', 'Snare 1', 'Snare 2', '6-Audio']);
  });

  it('keeps the name of a track dragged out of its group', () => {
    const { live, ids } = boot(kickAndSnare());
    live.userMove(ids.k1, 5, null);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Snare', 'Snare 1', '5-Audio', 'Kick 1']);
  });

  it('copes with a whole group being deleted', () => {
    const { live, ids } = boot(kickAndSnare());
    live.userDelete(ids.kick);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Snare', 'Snare 1', '3-Audio']);
  });

  it('picks up a group made after the device loaded, and follows its name', () => {
    const { live } = boot([auto('Audio', 'a')]);
    const group = live.userAdd({ kind: 'Group', isFoldable: true }, 0);
    live.userSetGroup(live.ids.a, group);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['1-Group', '2-Audio']);   // not named yet: left alone
    live.userRename(group, 'Bass');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Bass', 'Bass 1']);
  });
});

describe('a track changes group without changing position', () => {
  const dropIntoGroup = (liveOptions) => {
    const booted = boot(kickAndLoose(), { live: liveOptions });
    booted.live.userSetGroup(booted.ids.loose, booted.ids.kick);
    return booted;
  };
  const named = ['Kick', 'Kick 1', 'Kick 2', 'Kick 3'];

  it('is seen through the group_track observer when Live allows one', () => {
    const { live, therapy } = dropIntoGroup({ tracksFiresOnRegroup: false });
    assert.equal(therapy.report().membership, 'observed');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), named);
  });

  it('is seen through the track list when Live reports it there', () => {
    const { live, therapy } = dropIntoGroup({ observableMembership: false });
    assert.equal(therapy.report().membership, 'polled');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), named);
  });

  it('is found by polling when Live reports it nowhere', () => {
    const { live, therapy } = dropIntoGroup({ observableMembership: false, tracksFiresOnRegroup: false });
    assert.equal(therapy.report().membership, 'polled');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio'], 'not noticed yet');
    live.advance(1000 - DEBOUNCE);
    assert.deepEqual(live.names(), named, 'noticed within a second');
  });

  it('asks Live for a group_track observer once, not once per track', () => {
    const { live } = boot(kickAndSnare(), { live: { observableMembership: false } });
    live.userAdd({ groupId: live.ids.kick }, 3);
    live.advance(5000);
    assert.equal(live.console.filter((line) => /cannot be listened to/.test(line)).length, 1);
  });

  it('still works if observers do not answer at once with the current value', () => {
    const { live, therapy } = dropIntoGroup({ answerOnInstall: false, tracksFiresOnRegroup: false });
    assert.equal(therapy.report().membership, 'polled');
    live.advance(1000);
    assert.deepEqual(live.names(), named);
  });

  it('stops polling while auto-update is off', () => {
    const { live, therapy } = boot(kickAndLoose(), { live: { observableMembership: false } });
    therapy.setting('auto', 0);
    live.advance(1000);
    const reads = live.calls.get;
    live.advance(10000);
    assert.equal(live.calls.get, reads);
    assert.equal(live.timers.size, 0);
  });
});

describe('feedback and undo', () => {
  for (const observableMembership of [true, false]) {
    it(`its own renames never set off another pass (membership ${observableMembership ? 'observed' : 'polled'})`, () => {
      const { live, therapy } = boot(kickAndSnare(), { live: { observableMembership } });
      assert.equal(therapy.report().passes, 1);
      const changes = live.sets.length;
      live.advance(60000);
      assert.equal(therapy.report().passes, 1);
      assert.equal(live.sets.length, changes);
    });
  }

  it('makes all the changes of a pass in one go', () => {
    const { live, ids } = boot(kickAndSnare(), { settings: { color: 1 }, prepare: (l) => { l.track(l.ids.kick).color = 7; } });
    assert.equal(live.sets.length, 5);     // three names, two colours
    assert.equal(new Set(live.sets.map((change) => change.turn)).size, 1);
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE);
    assert.equal(new Set(live.sets.slice(5).map((change) => change.turn)).size, 1);
  });

  it('leaves an undone pass undone until something else changes', () => {
    const { live, therapy, ids } = boot(kickAndLoose());
    assert.equal(live.undo(), 2);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio']);
    live.advance(60000);
    assert.equal(therapy.report().passes, 1);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio']);

    live.userAdd({ groupId: ids.kick }, 3);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', '5-Audio']);
  });

  it('settles cleanly when a group rename and its pass are both undone', () => {
    const { live, therapy, ids } = boot(kickAndLoose());
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2', '4-Audio']);

    live.undo();                            // the pass
    live.advance(60000);
    assert.deepEqual(live.names(), ['Kik', 'Kick 1', 'Kick 2', '4-Audio']);
    assert.equal(therapy.report().passes, 2);

    const changes = live.sets.length;
    live.undo();                            // the group rename
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio']);
    assert.equal(live.sets.length, changes, 'nothing left to rename');
  });
});

describe('auto-update off and the Rename now button', () => {
  it('changes nothing by itself when auto-update is off', () => {
    const { live, ids } = boot(kickAndLoose(), { settings: { auto: 0 } });
    assert.equal(live.status, 'Auto off');
    live.userRename(ids.kick, 'Kik');
    live.userAdd({ groupId: ids.kick }, 3);
    live.advance(60000);
    assert.equal(live.sets.length, 0);
  });

  it('Rename now runs a pass at once, auto-update or not', () => {
    const { live, therapy } = boot(kickAndLoose(), { settings: { auto: 0 } });
    therapy.renameNow();
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio']);
    assert.equal(live.status, 'Renamed 2');
  });

  it('Rename now sees tracks added and groups renamed while auto-update was off', () => {
    const { live, therapy, ids } = boot(kickAndLoose());
    therapy.setting('auto', 0);
    live.advance(DEBOUNCE);
    assert.equal(live.status, 'Auto off');
    live.userRename(ids.kick, 'Kik');
    live.userAdd({ groupId: ids.kick }, 3);
    live.advance(5000);
    assert.deepEqual(live.names(), ['Kik', 'Kick 1', 'Kick 2', '4-Audio', '5-Audio']);
    therapy.renameNow();
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2', 'Kik 3', '5-Audio']);
  });

  it('takes stock of existing names at load even with auto-update off', () => {
    const { live, therapy, ids } = boot([g('Kick', [t('Kick 1'), t('Kick 2')], 'kick')], { settings: { auto: 0 } });
    live.userRename(ids.kick, 'Kik');
    therapy.renameNow();
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2']);
  });

  it('catches up when auto-update is switched back on', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { settings: { auto: 0 } });
    live.userAdd({ groupId: ids.kick }, 3);
    therapy.setting('auto', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', '5-Audio']);
  });
});

describe('settings from the device controls', () => {
  const nested = () => [g('Drums', [g('Kick', [auto(), auto()]), auto()])];
  const cases = [
    [{}, ['Drums', 'Kick', 'Kick 1', 'Kick 2', 'Drums 1']],
    [{ nested: 1 }, ['Drums', 'Kick', 'Drums Kick 1', 'Drums Kick 2', 'Drums 1']],
    [{ nested: 1, separator: 1 }, ['Drums', 'Kick', 'Drums/Kick 1', 'Drums/Kick 2', 'Drums 1']],
    [{ nested: 1, separator: 2 }, ['Drums', 'Kick', 'Drums-Kick 1', 'Drums-Kick 2', 'Drums 1']],
    [{ nested: 'path', separator: '/' }, ['Drums', 'Kick', 'Drums/Kick 1', 'Drums/Kick 2', 'Drums 1']],
    [{ padding: 2 }, ['Drums', 'Kick', 'Kick 01', 'Kick 02', 'Drums 01']],
    [{ padding: 1 }, ['Drums', 'Kick', 'Kick 1', 'Kick 2', 'Drums 1']],
    [{ single: 1 }, ['Drums', 'Kick', 'Kick 1', 'Kick 2', 'Drums']],
    [{ start: 0 }, ['Drums', 'Kick', 'Kick 0', 'Kick 1', 'Drums 0']],
    [{ mode: 7, padding: 'nonsense', nested: -1 }, ['Drums', 'Kick', 'Kick 1', 'Kick 2', 'Drums 1']],
  ];
  for (const [settings, expected] of cases) {
    it(`${JSON.stringify(settings)}`, () => {
      assert.deepEqual(boot(nested(), { settings }).live.names(), expected);
    });
  }

  it('mode and lock marker', () => {
    const custom = () => [g('Kick', [t('Sub'), t('Top!'), t('Low*')])];
    assert.deepEqual(boot(custom()).live.names(), ['Kick', 'Sub', 'Top!', 'Low*']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1 } }).live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Low*']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1, marker: '!' } }).live.names(), ['Kick', 'Kick 1', 'Top!', 'Kick 2']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1, marker: undefined } }).live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3']);
    // The Lock menu sends a position: *, !, ~, +, no lock.
    assert.deepEqual(boot(custom(), { settings: { mode: 1, lock: 0 } }).live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Low*']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1, lock: 1 } }).live.names(), ['Kick', 'Kick 1', 'Top!', 'Kick 2']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1, lock: 4 } }).live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Kick 3']);
    assert.deepEqual(boot(custom(), { settings: { mode: 1, lock: 9 } }).live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Low*']);
  });

  it('a changed control runs a pass; an unchanged one does not', () => {
    const { live, therapy } = boot(nested());
    therapy.setting('padding', 2);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Drums', 'Kick', 'Kick 01', 'Kick 02', 'Drums 01']);
    assert.equal(therapy.report().passes, 2);
    therapy.setting('padding', 2);
    live.advance(5000);
    assert.equal(therapy.report().passes, 2);
  });

  it('says so when it is sent a setting it does not know', () => {
    const { live, therapy } = boot(nested());
    therapy.setting('volume', 11);
    assert.ok(live.console.some((line) => /unknown setting "volume"/.test(line)));
  });
});

describe('scope', () => {
  const set = () => [
    g('Drums', [g('Kick', [auto('Audio', 'k1')], 'kick'), auto('Audio', 'd1')], 'drums'),
    g('Bass', [auto('Audio', 'b1')], 'bass'),
  ];
  const untouched = ['Drums', 'Kick', '3-Audio', '4-Audio', 'Bass', '6-Audio'];

  it('"all groups" is the default', () => {
    assert.deepEqual(boot(set(), { device: 'k1' }).live.names(), ['Drums', 'Kick', 'Kick 1', 'Drums 1', 'Bass', 'Bass 1']);
  });

  it('"this group" covers only the group of the track the device is on', () => {
    assert.deepEqual(boot(set(), { device: 'k1', settings: { scope: 1 } }).live.names(),
      ['Drums', 'Kick', 'Kick 1', '4-Audio', 'Bass', '6-Audio']);
    assert.deepEqual(boot(set(), { device: 'bass', settings: { scope: 1 } }).live.names(),
      ['Drums', 'Kick', '3-Audio', '4-Audio', 'Bass', 'Bass 1']);
  });

  it('"this group" on a group track includes the groups inside it', () => {
    assert.deepEqual(boot(set(), { device: 'drums', settings: { scope: 1 } }).live.names(),
      ['Drums', 'Kick', 'Kick 1', 'Drums 1', 'Bass', '6-Audio']);
  });

  it('"this group" does nothing with the device on a return track or the master', () => {
    assert.deepEqual(boot(set(), { device: { master: true }, settings: { scope: 1 } }).live.names(), untouched);
    assert.deepEqual(boot(set(), { device: { return: 0 }, settings: { scope: 1 } }).live.names(), untouched);
  });

  it('follows the device when its track moves to another group', () => {
    const { live, ids } = boot(set(), { device: 'k1', settings: { scope: 1 } });
    live.userMove(ids.k1, 5, ids.bass);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Drums', 'Kick', '3-Audio', 'Bass', 'Bass 1', 'Bass 2']);
  });
});

describe('colours as the group', () => {
  const set = () => [
    g('Kick', [auto('Audio', 'k1'), t('Keep*', 'k2')], 'kick'),
    auto('Audio', 'loose'),
  ];
  const paintGroup = (live) => { live.track(live.ids.kick).color = 5; };

  it('is off by default: colours are left alone and not watched', () => {
    const { live, therapy, ids } = boot(set(), { prepare: paintGroup });
    assert.deepEqual(live.colors(), [5, 0, 0, 0]);
    live.userSetColor(ids.kick, 9);
    live.advance(5000);
    assert.equal(therapy.report().passes, 1);
    assert.deepEqual(live.colors(), [9, 0, 0, 0]);
  });

  it('gives tracks their group\'s colour, locked names included, but not tracks outside groups', () => {
    const { live } = boot(set(), { prepare: paintGroup, settings: { color: 1 } });
    assert.deepEqual(live.colors(), [5, 5, 5, 0]);
    assert.equal(live.status, 'Renamed 1, Coloured 2');
  });

  it('follows the group when its colour changes, then rests', () => {
    const { live, therapy, ids } = boot(set(), { prepare: paintGroup, settings: { color: 1 } });
    live.userSetColor(ids.kick, 9);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.colors(), [9, 9, 9, 0]);
    assert.equal(live.status, 'Coloured 2');
    live.advance(60000);
    assert.equal(therapy.report().passes, 2);
  });

  it('can be switched on and off while running', () => {
    const { live, therapy, ids } = boot(set(), { prepare: paintGroup });
    const idle = therapy.report().observers;
    therapy.setting('color', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.colors(), [5, 5, 5, 0]);
    assert.equal(therapy.report().observers, idle + 1);     // the group's colour

    therapy.setting('color', 0);
    live.advance(DEBOUNCE);
    assert.equal(therapy.report().observers, idle);
    live.userSetColor(ids.kick, 9);
    live.advance(5000);
    assert.deepEqual(live.colors(), [9, 5, 5, 0]);
  });

  it('colours nested tracks after their own group, and leaves group tracks alone', () => {
    const { live } = boot([g('Drums', [g('Kick', [auto('Audio', 'k1')], 'kick'), auto('Audio', 'd1')], 'drums')], {
      settings: { color: 1 },
      prepare: (l) => { l.track(l.ids.drums).color = 3; l.track(l.ids.kick).color = 8; },
    });
    assert.deepEqual(live.colors(), [3, 8, 8, 3]);
  });

  it('respects the scope', () => {
    const { live } = boot([g('A', [auto('Audio', 'a1')], 'a'), g('B', [auto('Audio', 'b1')], 'b')], {
      device: 'b1',
      settings: { color: 1, scope: 1 },
      prepare: (l) => { l.track(l.ids.a).color = 3; l.track(l.ids.b).color = 8; },
    });
    assert.deepEqual(live.colors(), [3, 0, 8, 8]);
  });
});

describe('colour shades', () => {
  const RED = 0xFF3636;
  const REDS = [0xE2675A, 0xC6928B, 0xAF3333, 0xFF94A6];     // the reds other than the group's
  const ORANGES = [0xF66C03, 0xFFA374, 0xFFA529];           // the brown shades are left out
  const BLUES = [0x10A4EE, 0xCDF1F8, 0x85A5C2, 0x1A2F96, 0x8BC5FF];
  const hex = (list) => list.map((color) => color.toString(16).toUpperCase().padStart(6, '0'));
  const kick = (count) => [
    g('Kick', Array.from({ length: count }, (_, i) => auto('Audio', `k${i + 1}`)), 'kick'),
    auto('Audio', 'loose'),
  ];
  const paint = (color, id = 'kick') => (live) => { live.track(live.ids[id]).color = color; };
  const shades = (outline, options = {}) => boot(outline, { ...options, settings: { color: 2, ...options.settings } });

  it('is what the script does unless told otherwise', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load(kick(1));
    assert.equal(createGroupTherapy(live.env()).report().colorStyle, 'shades');
  });

  it('gives a red group\'s tracks the other reds, the oranges, then the yellows: no browns', () => {
    const { live } = shades(kick(10), { prepare: paint(RED) });
    assert.deepEqual(hex(live.colors()), hex([RED, ...REDS, ...ORANGES, 0xEDFFAE, 0xBFBA69, 0xDBC300, 0]));
    assert.equal(live.status, 'Renamed 10, Coloured 10');
  });

  it('colours by place in the group: tracks added, deleted or moved shift the colours', () => {
    const { live, ids } = shades(kick(3), { prepare: paint(RED) });
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333, 0]));
    live.userDelete(ids.k1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0]));
    live.userAdd({ groupId: ids.kick }, 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333, 0]));
    live.userMove(ids.k3, 1, ids.kick);
    live.advance(DEBOUNCE);
    assert.equal(live.track(ids.k3).color, 0xE2675A, 'the track moved to the front takes the first colour');
  });

  it('colours a track with a note after a dash by its place, like any other', () => {
    const outline = [g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2'), t('Kick 3 - Sub', 'k3')], 'kick')];
    const { live, ids } = shades(outline, { prepare: paint(RED) });
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333]));
    live.userMove(ids.k3, 1, ids.kick);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1 - Sub', 'Kick 2', 'Kick 3']);
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333]));
    assert.equal(live.track(ids.k3).color, 0xE2675A, 'the colour of its new place');
  });

  it('follows the group when its colour changes, then rests', () => {
    const { live, ids } = shades(kick(3), { prepare: paint(RED) });
    live.userSetColor(ids.kick, BLUES[0]);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([BLUES[0], BLUES[1], BLUES[2], BLUES[3], 0]));
    const writes = live.sets.length;
    live.advance(5000);
    assert.equal(live.sets.length, writes);
  });

  it('colours a locked track by its place too: the lock is about names', () => {
    const { live } = shades([g('Kick', [auto('Audio'), t('Keep*', 'keep'), auto('Audio')], 'kick')], {
      prepare: (l) => { paint(RED)(l); l.track(l.ids.keep).color = 0x123456; },
    });
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Keep*', 'Kick 2']);
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333]));
  });

  it('leaves the tracks of a locked group alone', () => {
    const { live } = shades([g('Kick*', [auto('Audio'), auto('Audio')], 'kick')], { prepare: paint(RED) });
    assert.deepEqual(hex(live.colors()), hex([RED, 0, 0]));
  });

  it('never recolours a group track, and a nested group takes no place', () => {
    const { live } = shades([
      g('Drums', [auto('Audio'), g('Kick', [auto('Audio'), auto('Audio')], 'kick'), auto('Audio')], 'drums'),
    ], { prepare: (l) => { paint(RED, 'drums')(l); paint(BLUES[0])(l); } });
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, BLUES[0], BLUES[1], BLUES[2], 0xC6928B]));
  });

  it('keeps a grey group\'s tracks grey', () => {
    const { live } = shades(kick(7), { prepare: paint(0xD0D0D0) });
    assert.deepEqual(hex(live.colors().slice(1, 8)), hex([0xA9A9A9, 0x7B7B7B, 0x3C3C3C, 0xFFFFFF, 0xA9A9A9, 0x7B7B7B, 0x3C3C3C]));
  });

  it('lets a group be brown, and starts its tracks at the yellows', () => {
    const { live } = shades(kick(2), { prepare: paint(0x99724B) });
    assert.deepEqual(hex(live.colors()), hex([0x99724B, 0xEDFFAE, 0xBFBA69, 0]));
  });

  it('starts again from the first colour in a very large group', () => {
    const { live } = shades(kick(60), { prepare: paint(RED) });
    const given = live.colors().slice(1, 61);
    assert.equal(new Set(given.slice(0, 55)).size, 55);
    assert.equal(given.includes(RED), false, 'no track has the group\'s own colour');
    for (const reserved of [0x1AFF2F, 0xFFF034, 0xFF3636]) assert.equal(given.includes(reserved), false, 'no track has a reserved colour');
    assert.deepEqual(hex(given.slice(55)), hex([0xE2675A, 0xC6928B, 0xAF3333, 0xFF94A6, 0xF66C03]));
  });

  it('colours on Rename now when auto-update is off', () => {
    const { live, therapy } = shades(kick(2), { prepare: paint(RED), settings: { auto: 0 } });
    assert.deepEqual(live.colors(), [RED, 0, 0, 0]);
    therapy.renameNow();
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0]));
  });

  it('takes one undo for the names and colours of a pass', () => {
    const { live } = shades(kick(3), { prepare: paint(RED) });
    assert.equal(live.undo(), 6);
    assert.deepEqual(live.colors(), [RED, 0, 0, 0, 0]);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio', '5-Audio']);
  });

  it('switches between Off, As group and Shades while running', () => {
    const { live, therapy, ids } = boot(kick(3), { prepare: paint(RED) });
    const idle = therapy.report().observers;
    therapy.setting('color', 2);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE2675A, 0xC6928B, 0xAF3333, 0]));
    assert.equal(therapy.report().colorStyle, 'shades');
    therapy.setting('color', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([RED, RED, RED, RED, 0]));
    therapy.setting('color', 0);
    live.advance(DEBOUNCE);
    assert.equal(therapy.report().observers, idle, 'the group\'s colour is no longer watched');
    live.userSetColor(ids.kick, BLUES[0]);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.colors()), hex([BLUES[0], RED, RED, RED, 0]));
  });

  it('does not keep asking when Live settles on a slightly different colour', () => {
    const { live, ids } = shades(kick(2), {
      prepare: paint(RED),
      live: { snapColor: (color) => (color === 0xE2675A ? 0xE0655A : color) },
    });
    assert.deepEqual(hex(live.colors()), hex([RED, 0xE0655A, 0xC6928B, 0]));
    const colourWrites = () => live.sets.filter((change) => change.property === 'color').length;
    assert.equal(colourWrites(), 2);
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE);
    live.userAdd({}, 4);
    live.advance(DEBOUNCE);
    assert.equal(colourWrites(), 2, 'the colour Live kept is accepted');
  });
});

describe('clip colours', () => {
  const RED = 0xFF3636;
  const REDS = [0xE2675A, 0xC6928B, 0xAF3333, 0xFF94A6];     // what Shades gives a red group's tracks
  const BLUE = 0x10A4EE;
  const GREEN = 0x3DC300;
  const PINK = 0xFF39D4;
  const hex = (list) => list.map((item) => (Array.isArray(item) ? hex(item) : item.toString(16).toUpperCase().padStart(6, '0')));
  const clips = (outline, options = {}) => boot(outline, { ...options, settings: { clips: 1, ...options.settings } });

  // Kick (red) holds k1 and k2; `loose` is blue and in no group. Every clip
  // starts in a colour that is not its track's.
  const paintSet = (live) => {
    const { kick, k1, k2, loose } = live.ids;
    live.track(kick).color = RED;
    live.track(k1).color = BLUE;
    live.track(k2).color = BLUE;
    live.track(loose).color = BLUE;
    live.putClip(k1, 0, GREEN);
    live.putClip(k1, 2, GREEN);
    live.putClip(k1, 'arrangement', PINK);
    live.putClip(k2, 1, PINK);
    live.putClip(loose, 0, GREEN);
    live.putClip(loose, 'arrangement', GREEN);
  };
  const clipWrites = (live) => live.sets.filter((change) => change.clip);

  it('is what the script does unless told otherwise', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load(kickAndLoose());
    assert.equal(createGroupTherapy(live.env()).report().clips, true);
  });

  it('gives every clip its track\'s colour when the device loads, in a group or not', () => {
    const { live } = clips(kickAndLoose(), { prepare: paintSet });
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [BLUE, BLUE]]));
    assert.equal(clipWrites(live).length, 6);
    assert.equal(live.status, 'Renamed 2');
  });

  // The same set with every clip already in its track's colour, as Live makes them.
  const matchingSet = (live) => {
    paintSet(live);
    for (const track of live.tracks) for (const clip of live.clipsOf(track)) clip.color = track.color;
  };

  it('follows the colours Shades gives the tracks, in the same pass and the same undo', () => {
    const { live, therapy } = clips(kickAndLoose(), { prepare: matchingSet, settings: { color: 2 } });
    assert.deepEqual(hex(live.colors()), hex([RED, REDS[0], REDS[1], BLUE]));
    assert.deepEqual(hex(live.clipColors()), hex([[], [REDS[0], REDS[0], REDS[0]], [REDS[1]], [BLUE, BLUE]]));
    assert.equal(live.status, 'Renamed 2, Coloured 2');
    assert.equal(therapy.report().lastClips, 4);
    assert.equal(new Set(live.sets.map((change) => change.turn)).size, 1, 'names, track colours and clips in one go');

    live.advance(60000);
    assert.equal(therapy.report().clipChecks, 0, 'its own track colours do not send it back to the clips');

    assert.equal(live.undo(), 8, 'two names, two track colours and four clips in one step');
    live.advance(60000);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio']);
    assert.deepEqual(hex(live.colors()), hex([RED, BLUE, BLUE, BLUE]));
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [BLUE, BLUE]]));
    assert.equal(live.sets.length, 8, 'the undone pass stays undone, clips included');
    assert.equal(therapy.report().passes, 1);
  });

  it('after an undo, clips that never matched their track take the colour the track went back to', () => {
    const { live, therapy } = clips(kickAndLoose(), { prepare: paintSet, settings: { color: 2 } });
    assert.equal(live.undo(), 10, 'two names, two track colours and six clips in one step');
    live.advance(60000);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio'], 'the names stay undone');
    assert.deepEqual(hex(live.colors()), hex([RED, BLUE, BLUE, BLUE]), 'and so do the track colours');
    // k1 and k2 changed colour in the undo, so their clips were looked at again.
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [GREEN, GREEN]]));
    assert.equal(therapy.report().passes, 1);

    assert.equal(live.undo(), 4);
    live.advance(60000);
    assert.deepEqual(hex(live.clipColors()), hex([[], [GREEN, GREEN, PINK], [PINK], [GREEN, GREEN]]));
    assert.equal(live.sets.length, 14, 'and then it rests');
  });

  it('follows a track whose colour you change by hand, without running a pass', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), { prepare: paintSet });
    const before = live.sets.length;
    live.userSetColor(ids.loose, PINK);
    live.advance(DEBOUNCE - 1);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([BLUE, BLUE]), 'not before the debounce time');
    live.advance(1);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([PINK, PINK]));
    assert.equal(live.status, 'Coloured 2 clips');
    assert.equal(live.sets.length - before, 2, 'only the two clips of that track');
    assert.equal(therapy.report().passes, 1);
    assert.equal(therapy.report().clipChecks, 1);

    live.userSetColor(ids.k2, GREEN);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.k2)), hex([GREEN]));
    assert.equal(live.status, 'Coloured 1 clip');
  });

  it('follows the tracks of a group when the group\'s colour changes', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet, settings: { color: 2 } });
    const before = live.sets.length;
    live.userSetColor(ids.kick, BLUE);
    live.advance(DEBOUNCE);
    const [first, second] = live.colors().slice(1, 3);
    assert.notEqual(first, REDS[0]);
    assert.deepEqual(hex(live.clipColors()), hex([[], [first, first, first], [second], [BLUE, BLUE]]));
    assert.equal(new Set(live.sets.slice(before).map((change) => change.turn)).size, 1);
  });

  it('takes two undos to take back a colour changed by hand, and then rests', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet });
    live.userSetColor(ids.loose, PINK);
    live.advance(DEBOUNCE);
    const writes = live.sets.length;

    assert.equal(live.undo(), 2, 'first the clips');
    live.advance(60000);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([BLUE, BLUE]));
    assert.equal(live.track(ids.loose).color, PINK);
    assert.equal(live.sets.length, writes, 'no tug of war over the clips');

    assert.equal(live.undo(), 1, 'then the track');
    live.advance(60000);
    assert.equal(live.track(ids.loose).color, BLUE);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([BLUE, BLUE]));
    assert.equal(live.sets.length, writes, 'nothing left to do');
  });

  it('colours a locked track by its place, and has its clips follow', () => {
    const outline = [g('Kick', [auto('Audio', 'k1'), t('Thump*', 'locked')], 'kick')];
    const { live, ids } = clips(outline, {
      settings: { color: 2 },
      prepare: (l) => {
        l.track(l.ids.kick).color = RED;
        l.track(l.ids.locked).color = GREEN;
        l.putClip(l.ids.locked, 0, PINK);
      },
    });
    assert.deepEqual(hex(live.colors()), hex([RED, REDS[0], REDS[1]]));
    assert.deepEqual(hex(live.clipColors(ids.locked)), hex([REDS[1]]));
  });

  it('recolours a Session clip dragged in from another track, once Live shows it in Clip View', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet });
    live.userSetColor(ids.loose, PINK);
    live.advance(DEBOUNCE);
    const [, , , clip] = live.clipsOf(live.track(ids.k1)).map((c) => c.id).concat(live.clipsOf(live.track(ids.loose)).map((c) => c.id));
    const moved = live.userMoveClip(clip, ids.k1, 5);
    assert.equal(live.clip(moved).color, PINK, 'a moved clip keeps its colour in Live');
    live.advance(DEBOUNCE);
    assert.equal(live.clip(moved).color, BLUE);
    assert.equal(live.status, 'Coloured 1 clip');
  });

  it('recolours a clip that lands on a track in the Arrangement', () => {
    for (const observableArrangement of [true, false]) {
      const { live, ids } = clips(kickAndLoose(), { prepare: paintSet, live: { observableArrangement } });
      live.userSetColor(ids.loose, PINK);
      live.advance(DEBOUNCE);
      const clip = live.track(ids.loose).arrangement[0].id;
      const moved = live.userMoveClip(clip, ids.k2, 'arrangement');
      live.advance(DEBOUNCE);
      assert.equal(live.clip(moved).color, BLUE, `arrangement_clips observable: ${observableArrangement}`);
    }
  });

  it('looks only at the new clips when an Arrangement changes', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), {
      prepare: (l) => {
        l.track(l.ids.loose).color = BLUE;
        for (let i = 0; i < 200; i++) l.putClip(l.ids.loose, 'arrangement');
      },
    });
    assert.equal(clipWrites(live).length, 0);
    live.calls.get = 0; live.calls.goto = 0;
    live.detailClip = null;
    const added = live.putClip(ids.loose, 'arrangement', PINK);
    live.turn++;
    live.notify(live.track(ids.loose), 'arrangement_clips');     // split, pasted, recorded: no clip is shown
    live.advance(DEBOUNCE);
    assert.equal(live.clip(added).color, BLUE);
    assert.ok(live.calls.get <= 4, `the list, the new clip's colour, and the colour Live kept: ${live.calls.get} reads`);
    assert.equal(therapy.report().clipChecks, 1);
  });

  it('brings a clip you coloured by hand back to its track\'s colour at the next look', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), { prepare: paintSet });
    const [first, second] = live.clipsOf(live.track(ids.k1));
    live.userSetClipColor(first.id, PINK);
    live.userSetClipColor(second.id, PINK);
    live.advance(60000);
    assert.equal(first.color, PINK, 'a clip\'s own colour is not watched');

    live.userSelectClip(first.id);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex([first.color, second.color]), hex([BLUE, PINK]), 'the clip shown in Clip View');

    therapy.renameNow();
    assert.equal(second.color, BLUE, 'Rename now looks at every clip');
  });

  it('respects the scope', () => {
    const { live, therapy, ids } = clips(kickAndSnare(), {
      settings: { scope: 1 },
      device: 'k1',
      prepare: (l) => {
        for (const id of ['k1', 'k2', 's1', 'loose']) {
          l.track(l.ids[id]).color = BLUE;
          l.putClip(l.ids[id], 0, GREEN);
        }
      },
    });
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE], [BLUE], [], [GREEN], [GREEN]]));
    live.userSetColor(ids.s1, PINK);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.s1)), hex([GREEN]), 'outside the device\'s group');

    therapy.setting('scope', 0);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE], [BLUE], [], [PINK], [BLUE]]));
  });

  it('with Clips off, leaves clips alone and watches nothing for them', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { prepare: paintSet });
    const idle = therapy.report().observers;
    assert.equal(clipWrites(live).length, 0);

    therapy.setting('clips', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [BLUE, BLUE]]));
    // per ordinary track its colour and its Arrangement clips, and the clip shown in Clip View
    assert.equal(therapy.report().observers, idle + 3 * 2 + 1);
    assert.equal(live.observers.size, idle + 7);

    therapy.setting('clips', 0);
    live.advance(DEBOUNCE);
    assert.equal(therapy.report().observers, idle);
    assert.equal(live.observers.size, idle);
    const writes = live.sets.length;
    live.userSetColor(ids.loose, PINK);
    live.userAddClip(ids.k1, 4, GREEN);
    live.advance(60000);
    assert.equal(live.sets.length, writes);

    therapy.setting('clips', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE, BLUE], [BLUE], [PINK, PINK]]), 'switched back on: every clip is looked at');
  });

  it('still works if observers do not answer at once with the current value', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet, live: { answerOnInstall: false } });
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [BLUE, BLUE]]));
    live.userSetColor(ids.loose, PINK);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([PINK, PINK]));
  });

  it('goes by the track\'s colour as it is when Clips is switched on, not as it was', () => {
    const outline = [g('Kick', [auto('Audio', 'k1')], 'kick')];
    const { live, therapy, ids } = boot(outline, {
      settings: { color: 2 },
      live: { answerOnInstall: false },
      prepare: (l) => { l.track(l.ids.kick).color = RED; l.putClip(l.ids.k1, 0, GREEN); },
    });
    assert.equal(live.track(ids.k1).color, REDS[0]);
    therapy.setting('color', 0);               // Colours off: the track's colour is the user's from here on
    live.advance(DEBOUNCE);
    live.userSetColor(ids.k1, PINK);
    therapy.setting('clips', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.k1)), hex([PINK]));
  });

  it('with auto-update off, waits for Rename now', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), { prepare: paintSet, settings: { auto: 0 } });
    live.userSetColor(ids.loose, PINK);
    live.advance(60000);
    assert.equal(clipWrites(live).length, 0);
    therapy.renameNow();
    assert.deepEqual(hex(live.clipColors()), hex([[], [BLUE, BLUE, BLUE], [BLUE], [PINK, PINK]]));

    live.userSetColor(ids.k2, GREEN);
    live.advance(60000);
    assert.deepEqual(hex(live.clipColors(ids.k2)), hex([BLUE]));
    therapy.setting('auto', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.k2)), hex([GREEN]), 'caught up when auto-update comes back on');
  });

  it('looks at the clips of a track made after the device loaded', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet });
    const id = live.userAdd({ groupId: ids.kick }, 3);
    live.track(id).color = PINK;
    live.putClip(id, 1, GREEN);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(id)), hex([PINK]));
  });

  it('does not keep asking when Live settles on a slightly different clip colour', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), {
      prepare: paintSet,
      live: { snapClipColor: (color) => (color === BLUE ? 0x10A4EF : color) },
    });
    assert.equal(clipWrites(live).length, 6);
    therapy.renameNow();
    live.userSelectClip(live.clipsOf(live.track(ids.k1))[0].id);
    live.advance(DEBOUNCE);
    assert.equal(clipWrites(live).length, 6, 'the colour Live kept is accepted');
  });

  it('reads each clip slot once at load, one track\'s slots after a colour change, and nothing while idle', (context) => {
    const outline = Array.from({ length: 5 }, (_, i) => g(`Bus ${i}`, Array.from({ length: 10 }, (_unused, j) => auto('Audio', `t${i}_${j}`)), `bus${i}`));
    const { live, ids } = clips(outline, {
      prepare: (l) => {
        for (const track of l.tracks) {
          if (track.isFoldable) continue;
          for (let scene = 1; scene < 20; scene += 2) l.putClip(track.id, scene);
        }
      },
    });
    context.diagnostic(`load, 50 tracks x 20 scenes: ${live.calls.goto} path lookups, ${live.calls.get} reads, ${live.calls.set} writes`);
    assert.equal(live.calls.goto, 50 * 21, 'each track and each of its slots');
    assert.equal(clipWrites(live).length, 0);

    live.calls.get = 0; live.calls.goto = 0;
    live.userSetColor(ids.t3_4, PINK);
    live.advance(DEBOUNCE);
    context.diagnostic(`one track recoloured: ${live.calls.goto} path lookups, ${live.calls.get} reads`);
    assert.equal(live.calls.goto, 21);
    assert.equal(clipWrites(live).length, 10);

    live.calls.get = 0; live.calls.goto = 0;
    live.advance(60000);
    assert.equal(live.calls.get + live.calls.goto, 0, 'idle means idle');
  });

  it('reports a failed clip check and recovers', () => {
    const { live, ids } = clips(kickAndLoose(), { prepare: paintSet });
    live.failNextSet = true;
    live.userSetColor(ids.loose, PINK);
    live.advance(DEBOUNCE);
    assert.equal(live.status, 'Error: see Max Console');
    assert.ok(live.console.some((line) => /clip check failed/.test(line)));
    live.userSetColor(ids.loose, GREEN);
    live.advance(DEBOUNCE);
    assert.deepEqual(hex(live.clipColors(ids.loose)), hex([GREEN, GREEN]));
  });

  it('lets go of everything when the device is removed', () => {
    const { live, therapy, ids } = clips(kickAndLoose(), { prepare: paintSet });
    therapy.dispose();
    assert.equal(live.observers.size, 0);
    assert.equal(live.timers.size, 0);
    const writes = live.sets.length;
    live.userSetColor(ids.loose, PINK);
    live.userSelectClip(live.clipsOf(live.track(ids.k1))[0].id);
    live.advance(60000);
    assert.equal(live.sets.length, writes);
  });
});

describe('clip names', () => {
  const BLUE = 0x10A4EE;
  const PINK = 0xFF39D4;

  // Kick holds k1 and k2; `loose` is in no group. One clip already has its
  // track's name, one has none, as a new MIDI clip.
  const nameSet = (live) => {
    const { k1, k2, loose } = live.ids;
    live.putClip(k1, 0, undefined, 'amen break');
    live.putClip(k1, 2, undefined, '');
    live.putClip(k1, 'arrangement', undefined, 'take 4');
    live.putClip(k2, 1, undefined, 'Kick 2');
    live.putClip(loose, 0, undefined, 'reference');
    live.putClip(loose, 'arrangement', undefined, 'reference');
  };
  const untouched = [[], ['amen break', '', 'take 4'], ['Kick 2'], ['reference', 'reference']];
  const nameWrites = (live) => live.sets.filter((change) => change.clip && change.property === 'name');
  /** The user presses "Rename clips": an action of their own, so its own undo step. */
  const press = (live, therapy) => {
    live.turn++;
    therapy.renameClips();
  };

  it('never renames a clip by itself: not at load, not in a pass, not with Rename now', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { prepare: nameSet, settings: { clips: 1, color: 2 } });
    assert.deepEqual(live.clipNames(), untouched);
    live.userRename(ids.kick, 'BD');
    live.userSetColor(ids.loose, BLUE);
    live.userSelectClip(live.clipsOf(live.track(ids.k1))[0].id);
    live.advance(5000);
    live.turn++;
    therapy.renameNow();
    assert.deepEqual(live.names(), ['BD', 'BD 1', 'BD 2', '4-Audio']);
    assert.deepEqual(live.clipNames(), untouched);
    assert.equal(nameWrites(live).length, 0);
  });

  it('gives the clips of every track inside a group their track\'s name when Rename clips is pressed', () => {
    const { live, therapy } = boot(kickAndLoose(), { prepare: nameSet });
    const before = live.sets.length;
    press(live, therapy);
    assert.deepEqual(live.clipNames(), [[], ['Kick 1', 'Kick 1', 'Kick 1'], ['Kick 2'], ['reference', 'reference']]);
    assert.equal(live.status, 'Renamed 3 clips');
    assert.equal(live.sets.length - before, 3, 'the clip that already had the name is not written, and nothing but clip names is');
    assert.equal(nameWrites(live).length, 3);
    assert.equal(new Set(nameWrites(live).map((change) => change.turn)).size, 1, 'all in one go');

    press(live, therapy);
    assert.equal(live.status, 'Clips up to date');
    assert.equal(nameWrites(live).length, 3);
    assert.equal(therapy.report().lastClipsNamed, 0);
  });

  it('says "1 clip" for one', () => {
    const { live, therapy } = boot(kickAndLoose(), { prepare: (l) => l.putClip(l.ids.k1, 0, undefined, 'x') });
    press(live, therapy);
    assert.equal(live.status, 'Renamed 1 clip');
  });

  it('takes one undo, and stays undone', () => {
    const { live, therapy } = boot(kickAndLoose(), { prepare: nameSet, settings: { clips: 1 } });
    press(live, therapy);
    assert.equal(live.undo(), 3);
    assert.deepEqual(live.clipNames(), untouched);
    live.advance(60000);
    assert.deepEqual(live.clipNames(), untouched);
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', '4-Audio'], 'the tracks keep their names');
  });

  it('uses the name the track has now, whatever kind of name it is', () => {
    const outline = [
      g('Drums', [
        g('Kick', [auto('Audio', 'plain'), t('Sub layer', 'custom'), t('Thump*', 'locked'), t('Kick 9 - Sub', 'noted')], 'kick'),
        t('Room', 'room'),
      ], 'drums'),
    ];
    const { live, therapy } = boot(outline, {
      prepare: (l) => { for (const id of ['plain', 'custom', 'locked', 'noted', 'room']) l.putClip(l.ids[id], 0, undefined, 'x'); },
    });
    assert.deepEqual(live.names(), ['Drums', 'Kick', 'Kick 1', 'Sub layer', 'Thump*', 'Kick 2 - Sub', 'Room']);
    press(live, therapy);
    assert.deepEqual(live.clipNames(), [[], [], ['Kick 1'], ['Sub layer'], ['Thump*'], ['Kick 2 - Sub'], ['Room']]);
  });

  it('follows the tracks when they are renamed, at the next press', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { prepare: nameSet });
    press(live, therapy);
    live.userRename(ids.kick, 'BD');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.clipNames(ids.k1), ['Kick 1', 'Kick 1', 'Kick 1'], 'not before the button is pressed');
    press(live, therapy);
    assert.deepEqual(live.clipNames(), [[], ['BD 1', 'BD 1', 'BD 1'], ['BD 2'], ['reference', 'reference']]);
    assert.equal(live.status, 'Renamed 4 clips');
  });

  it('respects the scope', () => {
    const { live, therapy } = boot(kickAndSnare(), {
      settings: { scope: 1 },
      device: 'k1',
      prepare: (l) => { for (const id of ['k1', 'k2', 's1', 'loose']) l.putClip(l.ids[id], 0, undefined, 'x'); },
    });
    press(live, therapy);
    assert.deepEqual(live.clipNames(), [[], ['Kick 1'], ['Kick 2'], [], ['x'], ['x']]);

    therapy.setting('scope', 0);
    live.advance(DEBOUNCE);
    press(live, therapy);
    assert.deepEqual(live.clipNames(), [[], ['Kick 1'], ['Kick 2'], [], ['Snare 1'], ['x']]);
  });

  it('works with auto-update off, on the names as they stand, and renames no track', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { settings: { auto: 0 }, prepare: nameSet });
    const added = live.userAdd({ groupId: ids.kick }, 3);     // the device has not looked at this track yet
    live.putClip(added, 0, undefined, 'new');
    press(live, therapy);
    assert.deepEqual(live.names(), ['Kick', '2-Audio', '3-Audio', '4-Audio', '5-Audio']);
    assert.deepEqual(live.clipNames(), [[], ['2-Audio', '2-Audio', '2-Audio'], ['3-Audio'], ['4-Audio'], ['reference', 'reference']]);
    assert.equal(live.sets.filter((change) => !change.clip).length, 0);
  });

  it('carries quotes, unicode and spaces, and knows a name it reads back', () => {
    for (const wrapNamesInQuotes of [false, true]) {
      const { live, therapy, ids } = boot([g('Kick "808" ü', [auto('Audio', 'a')], 'kick')], {
        live: { wrapNamesInQuotes },
        prepare: (l) => l.putClip(l.ids.a, 0, undefined, 'x'),
      });
      press(live, therapy);
      assert.deepEqual(live.clipNames(ids.a), ['Kick "808" ü 1']);
      press(live, therapy);
      assert.equal(nameWrites(live).length, 1, `not written twice (names wrapped in quotes: ${wrapNamesInQuotes})`);
    }
  });

  it('leaves clip colours, and what the device remembers about them, alone', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), {
      settings: { clips: 1 },
      prepare: (l) => { l.track(l.ids.k1).color = BLUE; l.putClip(l.ids.k1, 'arrangement', BLUE, 'x'); },
    });
    live.detailClip = null;
    const added = live.putClip(ids.k1, 'arrangement', PINK, 'y');
    live.turn++;
    live.notify(live.track(ids.k1), 'arrangement_clips');       // pasted: Live says so, the device has not looked yet
    press(live, therapy);
    assert.equal(live.clip(added).color, PINK, 'the button is about names only');
    assert.deepEqual(live.clipNames(ids.k1), ['Kick 1', 'Kick 1']);
    live.advance(DEBOUNCE);
    assert.equal(live.clip(added).color, BLUE, 'the new clip is still coloured when its turn comes');
  });

  it('does nothing before the device has loaded or after it is removed', () => {
    const { live, therapy } = boot(kickAndLoose(), { prepare: nameSet, settle: false });
    const early = createGroupTherapy(live.env());
    early.renameClips();
    therapy.dispose();
    press(live, therapy);
    assert.deepEqual(live.clipNames(), untouched);
  });

  it('reports a failure and works again at the next press', () => {
    const { live, therapy, ids } = boot(kickAndLoose(), { prepare: nameSet });
    live.failNextSet = true;
    press(live, therapy);
    assert.equal(live.status, 'Error: see Max Console');
    assert.ok(live.console.some((line) => /renaming clips failed/.test(line)));
    press(live, therapy);
    assert.deepEqual(live.clipNames(ids.k1), ['Kick 1', 'Kick 1', 'Kick 1']);
  });

  it('looks at each clip slot of the grouped tracks once: 50 tracks x 20 scenes', (context) => {
    const outline = [
      ...Array.from({ length: 5 }, (_, i) => g(`Bus ${i}`, Array.from({ length: 10 }, () => auto()), `bus${i}`)),
      ...Array.from({ length: 10 }, () => auto()),
    ];
    const { live, therapy } = boot(outline, {
      prepare: (l) => {
        for (const track of l.tracks) {
          if (track.isFoldable) continue;
          for (let scene = 1; scene < 20; scene += 2) l.putClip(track.id, scene, undefined, 'x');
        }
      },
    });
    live.calls.get = 0; live.calls.set = 0; live.calls.goto = 0;
    press(live, therapy);
    context.diagnostic(`${live.calls.goto} path lookups, ${live.calls.get} reads, ${live.calls.set} writes`);
    assert.equal(live.calls.set, 500, 'ten clips on each of fifty grouped tracks');
    assert.equal(live.calls.goto, 50 * 21, 'each grouped track and each of its slots; tracks outside groups are not looked at');

    live.calls.set = 0;
    press(live, therapy);
    assert.equal(live.calls.set, 0);
  });
});

describe('names on the wire', () => {
  it('carries quote characters to and from Live intact', () => {
    const { live, ids } = boot([g('Kick "808"', [auto()], 'kick')]);
    assert.deepEqual(live.names(), ['Kick "808"', 'Kick "808" 1']);
    live.userRename(ids.kick, '"Lead" & "Backing"');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['"Lead" & "Backing"', '"Lead" & "Backing" 1']);
  });

  it('copes with Live handing names back wrapped in quotes', () => {
    const { live, ids } = boot([g('Kick Drum', [auto(), t('Kick Drum 7'), t('Sub Bass')], 'kick')], { live: { wrapNamesInQuotes: true } });
    assert.deepEqual(live.names(), ['Kick Drum', 'Kick Drum 1', 'Kick Drum 2', 'Sub Bass']);
    live.userRename(ids.kick, 'Big Kick');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Big Kick', 'Big Kick 1', 'Big Kick 2', 'Sub Bass']);
  });

  it('carries unicode names', () => {
    assert.deepEqual(boot([g('Bässe 🎹', [auto(), auto()])]).live.names(), ['Bässe 🎹', 'Bässe 🎹 1', 'Bässe 🎹 2']);
  });
});

describe('housekeeping', () => {
  it('keeps one observer per thing watched, however often tracks come and go', () => {
    const { live, therapy, ids } = boot(kickAndSnare());
    // the track list + 2 group names + group membership of all 6 tracks
    assert.equal(therapy.report().observers, 9);
    assert.equal(live.observers.size, 9);
    const created = live.calls.created;
    for (let i = 0; i < 50; i++) {
      const id = live.userAdd({ groupId: ids.kick }, 3);
      live.advance(DEBOUNCE);
      assert.equal(live.observers.size, 10);
      live.userDelete(id);
      live.advance(DEBOUNCE);
    }
    assert.equal(therapy.report().observers, 9);
    assert.equal(live.observers.size, 9);
    assert.equal(live.calls.created - created, 50, 'one new LiveAPI object per new track, none per pass');
    assert.deepEqual(live.names(), ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', '6-Audio']);
  });

  it('needs only the track list and group names when membership is polled', () => {
    const { live, therapy, ids } = boot(kickAndSnare(), { live: { observableMembership: false } });
    assert.equal(therapy.report().observers, 3);
    const created = live.calls.created;
    for (let i = 0; i < 50; i++) {
      const id = live.userAdd({ groupId: ids.kick }, 3);
      live.advance(DEBOUNCE);
      live.userDelete(id);
      live.advance(DEBOUNCE);
    }
    assert.equal(live.observers.size, 3);
    assert.equal(live.calls.created, created, 'no LiveAPI objects made after loading');
  });

  it('lets go of everything when the device is removed', () => {
    const { live, therapy, ids } = boot(kickAndSnare(), { settings: { color: 1 } });
    therapy.dispose();
    assert.equal(live.observers.size, 0);
    assert.equal(live.timers.size, 0);
    const changes = live.sets.length;
    live.userRename(ids.kick, 'Kik');
    live.userAdd({ groupId: ids.kick }, 3);
    live.advance(60000);
    assert.equal(live.sets.length, changes);
  });

  it('can be loaded again after being removed', () => {
    const { live, therapy, ids } = boot(kickAndSnare());
    therapy.dispose();
    therapy.init();
    live.advance(DEBOUNCE);
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2', 'Snare', 'Snare 1', '6-Audio']);
    assert.equal(live.observers.size, 9);
  });

  it('reports a failed pass and recovers on the next one', () => {
    const { live, ids } = boot(kickAndLoose(), { settle: false });
    live.failNextSet = true;
    live.advance(DEBOUNCE);
    assert.equal(live.status, 'Error: see Max Console');
    assert.ok(live.console.some((line) => /pass failed/.test(line)));
    live.userRename(ids.kick, 'Kik');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kik', 'Kik 1', 'Kik 2', '4-Audio']);
  });
});

describe('edge cases from the handoff, end to end', () => {
  it('saving and reopening: a fresh device picks up from the names in the set', () => {
    const before = boot([g('Kick', [auto('Audio'), t('Sub layer'), auto('Audio')])]);
    assert.deepEqual(before.live.names(), ['Kick', 'Kick 1', 'Sub layer', 'Kick 2']);

    // The same set reopened: same names, new Live ids, a device with no memory.
    const { live, ids } = boot([g('Kick', [t('Kick 1'), t('Sub layer'), t('Kick 2')], 'kick')]);
    assert.equal(live.sets.length, 0, 'nothing is renamed on load');
    live.userRename(ids.kick, 'BD');
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['BD', 'BD 1', 'Sub layer', 'BD 2']);
  });

  it('a group renamed while the device was away is only followed in All mode', () => {
    const outline = () => [g('BD', [t('Kick 1'), t('Kick 2')], 'bd')];
    assert.equal(boot(outline()).live.sets.length, 0, 'Smart mode cannot tell these were its own');
    assert.deepEqual(boot(outline(), { settings: { mode: 1 } }).live.names(), ['BD', 'BD 1', 'BD 2']);
  });

  it('writes only to tracks inside groups: never a group track or a loose track', () => {
    const { live, therapy, ids } = boot([
      auto('Audio', 'loose'),
      g('Drums', [g('Kick', [auto('Audio'), t('Sub')], 'kick'), auto('Audio')], 'drums'),
      g('Vox', [], 'vox'),
      t('Reference'),
    ], { settings: { mode: 1, color: 1, nested: 1 } });
    live.userRename(ids.drums, 'Kit');
    live.userSetColor(ids.kick, 7);
    live.userAdd({ groupId: ids.vox }, 6);
    live.advance(1000);
    therapy.renameNow();
    assert.ok(live.sets.length > 0);
    for (const change of live.sets) {
      const track = live.track(change.id);
      assert.ok(track.groupId !== null && !track.isFoldable, `wrote ${change.property} to ${live.nameOf(track)}`);
    }
    assert.deepEqual([live.names()[0], live.names()[live.names().length - 1]], ['1-Audio', 'Reference']);
  });
});

describe('large sets', () => {
  it('keeps Live API traffic proportional to the set: 310 tracks', (context) => {
    const outline = Array.from({ length: 10 }, (_, i) => g(`Bus ${i}`, Array.from({ length: 30 }, () => auto()), `bus${i}`));
    const { live, ids } = boot(outline);
    assert.equal(live.tracks.length, 310);
    context.diagnostic(`load: ${live.calls.get} reads, ${live.calls.set} writes, ${live.calls.created} LiveAPI objects`);
    assert.equal(live.calls.set, 300);

    live.calls.get = 0; live.calls.set = 0;
    live.userRename(ids.bus3, 'Strings');
    live.advance(DEBOUNCE);
    context.diagnostic(`a group renamed: ${live.calls.get} reads, ${live.calls.set} writes`);
    assert.equal(live.calls.set, 30);
    assert.ok(live.calls.get <= 300, 'one read per track in a group, nothing else');

    live.calls.get = 0; live.calls.set = 0;
    live.userAdd({ groupId: ids.bus3 }, 100);
    live.advance(DEBOUNCE);
    context.diagnostic(`a track added: ${live.calls.get} reads, ${live.calls.set} writes`);
    assert.ok(live.calls.get <= 2 * 311 + 10 + 5, 'about two reads per track after the track list changes');

    live.calls.get = 0;
    live.advance(60000);
    assert.equal(live.calls.get, 0, 'idle means idle');
  });
});

describe('the script Max loads', () => {
  const es5Problems = (source) => {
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
    };
    return Object.entries(banned).filter(([, pattern]) => pattern.test(code)).map(([what]) => what);
  };

  it('group_therapy.js sticks to ES5, like planner.js', () => {
    assert.deepEqual(es5Problems(fs.readFileSync(path.join(__dirname, '..', 'group_therapy.js'), 'utf8')), []);
  });

  it('device/GroupTherapy.js is built from the current sources', () => {
    assert.ok(fs.existsSync(OUTPUT), 'run `npm run build`');
    assert.equal(fs.readFileSync(OUTPUT, 'utf8'), bundle(), 'device/GroupTherapy.js is stale: run `npm run build`');
  });

  it('runs as a [v8] script: globals in, message handlers out, no require', () => {
    const live = new FakeLive();
    lives.push(live);
    live.load(kickAndLoose());
    const env = live.env();
    const sent = [];
    const shown = { gt_padding: 2, gt_start: [0], gt_auto: 1, gt_color: 0 };   // what the device's controls show at load
    const max = {
      LiveAPI: env.LiveAPI,
      Task: env.Task,
      post: env.post,
      outlet: (index, words) => sent.push([index, Array.from(words).join(' ')]),
      // The controls in the patch, as the script finds them by scripting name.
      patcher: {
        getnamed: (name) => (name in shown ? { getvalueof: () => shown[name] } : null),
      },
    };
    vm.createContext(max);
    vm.runInContext(bundle(), max, { filename: 'GroupTherapy.js' });

    assert.equal(max.inlets, 1);
    assert.equal(max.outlets, 1);
    for (const handler of ['bang', 'setting', 'rename', 'renameclips', 'report', 'notifydeleted']) {
      assert.equal(typeof max[handler], 'function', `${handler} message`);
    }

    max.bang();                               // live.thisdevice: read the controls, then start
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 00', 'Kick 01', '4-Audio']);
    assert.deepEqual(sent[sent.length - 1], [0, 'Renamed 2']);
    max.setting('start', 1);
    live.advance(DEBOUNCE);
    assert.deepEqual(live.names(), ['Kick', 'Kick 01', 'Kick 02', '4-Audio']);

    max.setting('marker', 'keep', 'me');      // a marker typed with a space arrives as two atoms
    max.setting('auto', 0);
    live.userRename(live.ids.kick, 'Kik');
    max.rename();
    assert.deepEqual(live.names(), ['Kik', 'Kik 01', 'Kik 02', '4-Audio']);

    max.report();
    assert.ok(live.console.some((line) => /"lockMarker":"keep me"/.test(line)));

    max.notifydeleted();
    assert.equal(live.observers.size, 0);
    assert.equal(live.timers.size, 0);
  });
});

describe('trace build', () => {
  const traced = (outline) => {
    const live = new FakeLive();
    lives.push(live);
    live.load(outline);
    const events = [];
    const therapy = createGroupTherapy({
      ...live.env(),
      trace: (event) => events.push(JSON.parse(JSON.stringify(event))),
    });
    therapy.setting('color', 0);     // these tests follow the names
    therapy.init();
    return { live, therapy, events, of: (kind) => events.filter((event) => event.event === kind) };
  };
  const lastNames = (run) => run.of('names').pop().tracks.map((track) => track.name);

  it('notes the start, every pass and what Live says', () => {
    const run = traced(kickAndLoose());
    run.live.advance(1000);
    assert.equal(run.events[0].event, 'init');
    assert.equal(run.events[0].settings.mode, 'smart');
    assert.equal(run.of('pass').length, 1);
    assert.deepEqual(run.of('pass')[0].renames.map((r) => r.newName), ['Kick 1', 'Kick 2']);
    assert.equal(run.of('pass')[0].membership, 'observed');

    run.live.userRename(run.live.ids.kick, 'Snare');
    run.live.advance(1000);
    assert.ok(run.of('notify').some((n) => n.what === 'name' && n.name === 'Snare'));
    assert.deepEqual(run.of('pass')[1].renames.map((r) => r.newName), ['Snare 1', 'Snare 2']);
    run.therapy.dispose();
  });

  it('notes every change of a track name, including what an undo takes back', () => {
    const run = traced(kickAndLoose());
    run.live.advance(1000);
    assert.deepEqual(lastNames(run), ['Kick', 'Kick 1', 'Kick 2', '4-Audio']);
    const seen = run.of('names').length;

    run.live.advance(5000);
    assert.equal(run.of('names').length, seen, 'nothing changed, nothing noted');

    assert.equal(run.live.undo(), 2);
    run.live.advance(1000);
    assert.deepEqual(lastNames(run), ['Kick', '2-Audio', '3-Audio', '4-Audio']);
    assert.equal(run.of('pass').length, 1, 'looking at the names does not start a pass');

    run.therapy.dispose();
    assert.equal(run.live.timers.size, 0, 'the trace timer stops with the device');
  });

  it('is absent from the normal build and writes to the given file in the trace build', () => {
    assert.ok(!/function GT_TRACE/.test(bundle()));
    const script = bundle({ trace: '/somewhere/trace.jsonl' });
    assert.ok(script.includes('var GT_TRACE_FILE = "/somewhere/trace.jsonl";'));

    const written = [];
    class File {
      constructor(name, access) { this.name = name; this.access = access; this.isopen = true; this.eof = 7; this.position = 0; }
      writeline(text) { written.push({ name: this.name, at: this.position, text }); }
      close() { this.isopen = false; }
    }
    const live = new FakeLive();
    lives.push(live);
    live.load(kickAndLoose());
    const max = vm.createContext({ ...live.env(), File, outlet() {}, patcher: { getnamed: () => null } });
    vm.runInContext(script, max, { filename: 'GroupTherapy.js' });
    max.bang();
    live.advance(1000);
    const kinds = written.map((line) => JSON.parse(line.text).event);
    assert.equal(kinds[0], 'init');
    assert.ok(kinds.includes('pass') && kinds.includes('names'));
    assert.ok(written.every((line) => line.name === '/somewhere/trace.jsonl' && line.at === 7), 'appends');
    max.notifydeleted();
    assert.equal(live.timers.size, 0);
  });
});
