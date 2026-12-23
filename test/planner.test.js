'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const planner = require('../planner.js');
const { plan } = planner;
const { t, auto, g, autoG, build, rearrange, rename, apply, names, settle } = require('./helpers.js');

// A small session with a bit of everything: nested groups, custom names, a
// locked name, an unnamed group, an empty group and loose tracks.
const typical = () => build([
  g('Drums', [
    g('Kick', [auto('Audio'), auto('Simpler'), t('Kick Sub*')]),
    g('Snare', [auto('Audio'), t('Clap layer')]),
    g('Hats', [auto('MIDI')]),
    auto('Audio'),
  ]),
  g('Bass', [auto('Operator'), t('Reese')]),
  autoG([auto('Audio'), auto('Audio')]),
  g('Vox', []),
  auto('MIDI'),
  t('Reference'),
]);

// Two groups whose tracks have ids, for "what happens when the user then..." tests.
const kickAndSnare = () => build([
  g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2'), auto('Audio', 'k3')], 'kick'),
  g('Snare', [auto('Audio', 's1')], 'snare'),
]);
const settledKickAndSnare = () => settle(kickAndSnare(), {}, null);

const kickWith = (count) => build([g('Kick', Array.from({ length: count }, () => auto()))]);
const numbered = (label, from, to, width = 1) => {
  const out = [];
  for (let n = from; n <= to; n++) out.push(`${label} ${String(n).padStart(width, '0')}`);
  return out;
};

describe('basics', () => {
  it('All mode renames every track inside a group, like v1', () => {
    const set = build([t('Bass'), g('Kick', [t('Sub'), t('Click'), t('Room')])]);
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Bass', 'Kick', 'Kick 1', 'Kick 2', 'Kick 3']);
  });

  it('Smart mode is the default: Live default names are renamed, custom names stay', () => {
    const set = build([g('Kick', [auto('Audio'), t('Sub layer'), auto('MIDI')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Sub layer', 'Kick 2']);
    assert.deepEqual(settle(set, {}).names, settle(set, { mode: 'smart' }).names);
  });

  it('returns only the tracks whose names change', () => {
    const set = build([g('Kick', [t('Kick 1', 'a'), auto('Audio', 'b'), t('Kick 3', 'c')], 'kick')]);
    assert.deepEqual(plan(set, {}, null).renames, [{ trackId: 'b', newName: 'Kick 2' }]);
  });

  it('returns nothing at all when every name is already right', () => {
    const set = build([g('Kick', [t('Kick 1'), t('Kick 2')]), g('Snare', [t('Snare 1')])]);
    assert.deepEqual(plan(set, {}, null).renames, []);
    assert.deepEqual(plan(set, { mode: 'all' }, null).renames, []);
  });

  it('lists renames in track order', () => {
    const set = build([
      g('B', [auto('Audio', 'b1'), auto('Audio', 'b2')]),
      g('A', [auto('Audio', 'a1')]),
    ]);
    assert.deepEqual(plan(set, {}, null).renames.map((r) => r.trackId), ['b1', 'b2', 'a1']);
  });

  it('handles a typical session', () => {
    assert.deepEqual(settle(typical()).names, [
      'Drums', 'Kick', 'Kick 1', 'Kick 2', 'Kick Sub*', 'Snare', 'Snare 1', 'Clap layer',
      'Hats', 'Hats 1', 'Drums 1', 'Bass', 'Bass 1', 'Reese',
      '15-Group', '16-Audio', '17-Audio', 'Vox', '19-MIDI', 'Reference',
    ]);
  });

  it('is idempotent for every combination of settings', () => {
    let previous = null;
    let tracks = typical();
    let combinations = 0;
    for (const mode of ['smart', 'all']) {
      for (const nestedStyle of ['inner', 'path']) {
        for (const pathSeparator of [' ', '/', '-']) {
          for (const padding of ['none', 'auto', 'always']) {
            for (const singleStyle of ['numbered', 'plain']) {
              for (const startAt of [0, 1]) {
                const settings = { mode, nestedStyle, pathSeparator, padding, singleStyle, startAt };
                // From scratch...
                const fresh = settle(typical(), settings, null);
                // ...and arriving from whatever the previous settings left behind.
                const chained = settle(tracks, settings, previous);
                for (const result of [fresh, chained]) {
                  assert.equal(result.names[4], 'Kick Sub*', 'locked name kept');
                  assert.equal(result.names[18], '19-MIDI', 'ungrouped track kept');
                  assert.equal(result.names[19], 'Reference', 'ungrouped track kept');
                  assert.equal(result.names[15], '16-Audio', 'unnamed group left alone');
                }
                tracks = chained.tracks;
                previous = chained.state;
                combinations++;
              }
            }
          }
        }
      }
    }
    assert.equal(combinations, 144);
  });
});

describe('Live default names', () => {
  it('recognises "<own position>-<anything>" and the bare type names', () => {
    const set = build([g('Drums', [
      t('2-Operator'),   // position 2: Live named it
      t('2-Step Hats'),  // position 3: the user typed this
      t('808-Sub'),      // position 4: so did they here
      t('Audio'),
      t('MIDI'),
      t('Audio 2'),
    ])]);
    assert.deepEqual(settle(set).names,
      ['Drums', 'Drums 1', '2-Step Hats', '808-Sub', 'Drums 2', 'Drums 3', 'Audio 2']);
  });

  it('recognises a default track saved with "#" numbering, such as "# AUDIO"', () => {
    // What Live reports for "# AUDIO" is "<own position> AUDIO".
    const reported = build([g('Kick', [
      t('2 AUDIO'),     // position 2: the default track's name
      t('3 audio'),     // position 3: case does not matter
      t('9 AUDIO'),     // position 4: not its own position, so the user typed it
      t('5 Bass'),      // position 5: "# Bass" is a name the user chose
      t('6 MIDI'),
    ])]);
    assert.deepEqual(settle(reported).names, ['Kick', 'Kick 1', 'Kick 2', '9 AUDIO', '5 Bass', 'Kick 3']);

    // In case a version of Live reports the name as saved, "#" and all.
    const saved = build([g('Kick', [t('# AUDIO'), t('#MIDI'), t('# Bass'), t('#')])]);
    assert.deepEqual(settle(saved).names, ['Kick', 'Kick 1', 'Kick 2', '# Bass', '#']);
  });

  it('follows such tracks as they are added, moved and deleted, as Live renumbers them', () => {
    // The set from the check in Live: a group with one renamed track and two new audio tracks.
    const set = [
      { id: 'g', name: 'Kick', isFoldable: true, groupId: null },
      { id: 'a', name: 'Kick 1', isFoldable: false, groupId: 'g' },
      { id: 'b', name: '3 AUDIO', isFoldable: false, groupId: 'g' },
      { id: 'c', name: '4 AUDIO', isFoldable: false, groupId: 'g' },
      { id: 'd', name: '5 AUDIO', isFoldable: false, groupId: null },
    ];
    const first = settle(set, {}, null);
    assert.deepEqual(first.names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', '5 AUDIO']);

    // The loose track is dragged into the group: same position, new group.
    const joined = first.tracks.map((track) => (track.id === 'd' ? { ...track, groupId: 'g' } : track));
    assert.deepEqual(settle(joined, {}, first.state).names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', 'Kick 4']);
  });

  it('matches default names without regard to case', () => {
    const set = build([g('Kick', [t('AUDIO'), t('midi'), t('2-audio'), t('Audio')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Kick 2', '2-audio', 'Kick 3']);
  });

  it('uses the pattern list from the settings when given one', () => {
    const set = build([g('Kick', [auto('Audio'), t('Untitled'), t('Untitled 2'), t('Keep')])]);
    const settings = { defaultNamePatterns: ['^Untitled( \\d+)?$'] };
    assert.deepEqual(settle(set, settings).names, ['Kick', '2-Audio', 'Kick 1', 'Kick 2', 'Keep']);
  });

  it('ignores entries in the pattern list that are not valid patterns', () => {
    const set = build([g('Kick', [auto('Audio')])]);
    const settings = { defaultNamePatterns: ['([', 42, '', null, '^{n}-.*$'] };
    assert.deepEqual(settle(set, settings).names, ['Kick', 'Kick 1']);
  });
});

describe('lock marker', () => {
  it('never renames a track whose name ends with the marker, in Smart mode', () => {
    const set = build([g('Kick', [t('Kick 1'), t('Punchy*'), auto('Audio')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Punchy*', 'Kick 2']);
  });

  it('never renames it in All mode either, trailing spaces or not', () => {
    const set = build([g('Kick', [t('A'), t('B*'), t('C *  ')])]);
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Kick', 'Kick 1', 'B*', 'C *  ']);
  });

  it('lets the user choose the marker', () => {
    const set = build([g('Kick', [t('Sub [L]'), t('Top*')])]);
    assert.deepEqual(settle(set, { mode: 'all', lockMarker: '[L]' }).names, ['Kick', 'Sub [L]', 'Kick 1']);
  });

  it('is switched off by an empty marker', () => {
    const set = build([g('Kick', [t('A'), t('B*')])]);
    assert.deepEqual(settle(set, { mode: 'all', lockMarker: '' }).names, ['Kick', 'Kick 1', 'Kick 2']);
  });

  it('keeps a locked track\'s number out of circulation', () => {
    const set = build([g('Kick', [t('Kick 1'), t('Kick 2*'), t('Kick 3'), auto('Audio', 'new')])]);
    const result = settle(set);
    assert.deepEqual(result.names, ['Kick', 'Kick 1', 'Kick 2*', 'Kick 3', 'Kick 4']);
    assert.deepEqual(result.renames, [{ trackId: 'new', newName: 'Kick 4' }]);

    const other = build([g('Kick', [t('a'), t('Kick 1*'), t('b')])]);
    assert.deepEqual(settle(other, { mode: 'all' }).names, ['Kick', 'Kick 2', 'Kick 1*', 'Kick 3']);
  });

  it('does not give a lone track the plain name if a locked track already has it', () => {
    const set = build([g('Kick', [t('Kick*'), t('other')])]);
    assert.deepEqual(settle(set, { mode: 'all', singleStyle: 'plain' }).names, ['Kick', 'Kick*', 'Kick 1']);
  });

  it('on a group, leaves that group\'s own tracks alone', () => {
    const set = build([g('Kick*', [t('a'), auto('Audio')])]);
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Kick*', 'a', '3-Audio']);
  });

  it('on a group, is left out of the path of the groups inside it', () => {
    const set = build([g('Drums*', [t('x'), g('Kick', [t('y')])])]);
    assert.deepEqual(settle(set, { mode: 'all', nestedStyle: 'path' }).names,
      ['Drums*', 'x', 'Kick', 'Drums Kick 1']);
  });

  it('pauses a track rather than forgetting it: unlocking brings it back', () => {
    const start = settledKickAndSnare();
    let tracks = rename(start.tracks, 'k2', 'Kick 2*');
    tracks = rename(tracks, 'kick', 'Kik');
    const locked = settle(tracks, {}, start.state);
    assert.deepEqual(locked.names, ['Kik', 'Kik 1', 'Kick 2*', 'Kik 2', 'Snare', 'Snare 1']);

    const unlocked = settle(rename(locked.tracks, 'k2', 'Kick 2'), {}, locked.state);
    assert.deepEqual(unlocked.names, ['Kik', 'Kik 1', 'Kik 2', 'Kik 3', 'Snare', 'Snare 1']);
  });
});

describe('notes after a dash', () => {
  const idNames = (tracks) => tracks.map((track) => `${track.id}=${track.name}`);

  it('keeps the note and manages the number in front of it', () => {
    const set = build([g('Kick', [t('Kick 1', 'a'), t('Kick 2', 'b'), t('Kick 3 - Sub', 'c')], 'kick')]);
    const start = settle(set);
    assert.deepEqual(start.renames, []);

    // Moved to the top, the track takes the number of its new place.
    const moved = settle(rearrange(start.tracks, ['kick', 'c', 'a', 'b']), {}, start.state);
    assert.deepEqual(idNames(moved.tracks), ['kick=Kick', 'c=Kick 1 - Sub', 'a=Kick 2', 'b=Kick 3']);
  });

  it('renumbers it when a track is added above', () => {
    const set = build([g('Kick', [auto('Audio'), t('Kick 1'), t('Kick 2 - Sub')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3 - Sub']);
  });

  it('corrects a number typed by hand, as it does without a note', () => {
    const set = build([g('Kick', [t('Kick 9 - Sub'), t('Kick 4')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1 - Sub', 'Kick 2']);
  });

  it('leaves the note exactly as typed', () => {
    const set = build([g('Kick', [t('Kick 5 \u2013 Sub'), t('Kick 9  \u2014  Top layer'), t('Kick 7 - a - b')])]);
    assert.deepEqual(settle(set).names,
      ['Kick', 'Kick 1 \u2013 Sub', 'Kick 2  \u2014  Top layer', 'Kick 3 - a - b']);
  });

  it('wants a space on each side of the dash, and text after it', () => {
    for (const name of ['Kick 1-Sub', 'Kick 1 -Sub', 'Kick 1- Sub', 'Kick 1 -']) {
      const set = build([g('Kick', [t(name), auto('Audio')])]);
      assert.deepEqual(settle(set).names, ['Kick', name, 'Kick 1'], name);
    }
  });

  it('follows the group to a new name, and the track to another group', () => {
    const start = settledKickAndSnare();
    const noted = settle(rename(start.tracks, 'k2', 'Kick 2 - Sub'), {}, start.state);
    assert.deepEqual(noted.renames, []);

    const renamed = settle(rename(noted.tracks, 'kick', 'Kik'), {}, noted.state);
    assert.deepEqual(renamed.names, ['Kik', 'Kik 1', 'Kik 2 - Sub', 'Kik 3', 'Snare', 'Snare 1']);

    const regrouped = settle(
      rearrange(noted.tracks, ['kick', 'k1', 'k3', 'snare', 's1', 'k2'], { k2: 'snare' }), {}, noted.state);
    assert.deepEqual(regrouped.names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Snare 2 - Sub']);
  });

  it('only reads a note off a name it knows: anything else is a name like any other', () => {
    const set = build([g('Snare', [t('Kick 2 - Sub'), t('Sub - layered'), auto('Audio')])]);
    assert.deepEqual(settle(set).names, ['Snare', 'Kick 2 - Sub', 'Sub - layered', 'Snare 1']);
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Snare', 'Snare 1', 'Snare 2', 'Snare 3']);
  });

  it('still treats a Live default name as one name, dash or not', () => {
    const set = build([g('Kick', [auto('Amen - Break'), auto('Audio')])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Kick 2']);
  });

  it('is not fooled by a dash in the group\'s own name', () => {
    const set = build([g('Kick - Top', [auto('Audio', 'a'), auto('Audio', 'b'), auto('Audio', 'c')], 'kick')]);
    const first = settle(set);
    assert.deepEqual(first.names, ['Kick - Top', 'Kick - Top 1', 'Kick - Top 2', 'Kick - Top 3']);

    const noted = settle(rename(first.tracks, 'b', 'Kick - Top 2 - Sub'), {}, first.state);
    assert.deepEqual(noted.renames, []);

    const moved = settle(rearrange(noted.tracks, ['kick', 'b', 'c', 'a']), {}, noted.state);
    assert.deepEqual(idNames(moved.tracks),
      ['kick=Kick - Top', 'b=Kick - Top 1 - Sub', 'c=Kick - Top 2', 'a=Kick - Top 3']);

    const renamed = settle(rename(moved.tracks, 'kick', 'Kick - Low'), {}, moved.state);
    assert.deepEqual(idNames(renamed.tracks),
      ['kick=Kick - Low', 'b=Kick - Low 1 - Sub', 'c=Kick - Low 2', 'a=Kick - Low 3']);

    // Read cold, with nothing remembered, the names still split in the right place.
    assert.deepEqual(plan(moved.tracks, {}, null).renames, []);
  });

  it('pads the number and follows a full path like any other name', () => {
    const set = build([g('Drums', [g('Kick', [t('x'), t('Drums Kick 7 - Sub'), t('y')])])]);
    assert.deepEqual(settle(set, { mode: 'all', nestedStyle: 'path', padding: 'always' }).names,
      ['Drums', 'Kick', 'Drums Kick 01', 'Drums Kick 02 - Sub', 'Drums Kick 03']);
  });

  it('gives a lone track the plain name with its note, when lone tracks go plain', () => {
    const alone = build([g('Kick', [t('Kick 1 - Sub', 'a')], 'kick')]);
    const plain = settle(alone, { singleStyle: 'plain' });
    assert.deepEqual(plain.names, ['Kick', 'Kick - Sub']);

    // It is numbered again when it gets company.
    const company = [...plain.tracks, { id: 'b', name: '3-Audio', isFoldable: false, groupId: 'kick' }];
    assert.deepEqual(settle(company, { singleStyle: 'plain' }, plain.state).names,
      ['Kick', 'Kick 1 - Sub', 'Kick 2']);
  });

  it('under the lock marker nothing changes, and the number stays taken', () => {
    const set = build([g('Kick', [t('a'), t('b'), t('Kick 3 - Sub*'), t('c')])]);
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3 - Sub*', 'Kick 4']);
  });

  it('is about tracks only: a group with a dash in its name still names its tracks', () => {
    const set = build([g('Drums - Live', [auto('Audio')])]);
    assert.deepEqual(settle(set).names, ['Drums - Live', 'Drums - Live 1']);
  });

  it('remembers the name without the note', () => {
    const set = build([g('Kick', [t('Kick 4 - Sub', 'a')])]);
    assert.deepEqual(plan(set, {}, null).nextState.tracks.a, { names: ['Kick 1', 'Kick 4'] });
  });
});

describe('nested groups', () => {
  const nested = () => build([
    g('Drums', [
      g('Kick', [auto(), auto()]),
      g('Snare', [auto()]),
      auto(),
    ]),
    g('Bass', []),                      // an empty group
    g('FX', [g('Sends', [auto()])]),    // a group containing only a group
  ]);
  const innerNames = ['Drums', 'Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Drums 1',
    'Bass', 'FX', 'Sends', 'Sends 1'];
  const pathNames = (sep) => ['Drums', 'Kick', `Drums${sep}Kick 1`, `Drums${sep}Kick 2`, 'Snare',
    `Drums${sep}Snare 1`, 'Drums 1', 'Bass', 'FX', 'Sends', `FX${sep}Sends 1`];

  it('Inner style (the default) uses the nearest group only', () => {
    assert.deepEqual(settle(nested()).names, innerNames);
    assert.deepEqual(settle(nested(), { nestedStyle: 'inner' }).names, innerNames);
  });

  it('Full path style joins the group names with a space, "/" or "-"', () => {
    assert.deepEqual(settle(nested(), { nestedStyle: 'path' }).names, pathNames(' '));
    assert.deepEqual(settle(nested(), { nestedStyle: 'path', pathSeparator: '/' }).names, pathNames('/'));
    assert.deepEqual(settle(nested(), { nestedStyle: 'path', pathSeparator: '-' }).names, pathNames('-'));
  });

  it('never renames a group track, in any mode or style', () => {
    for (const mode of ['smart', 'all']) {
      for (const nestedStyle of ['inner', 'path']) {
        const before = nested();
        const result = settle(before, { mode, nestedStyle });
        before.forEach((track, i) => {
          if (track.isFoldable) assert.equal(result.names[i], track.name);
        });
      }
    }
  });

  it('copes with an empty group and a group that only holds another group', () => {
    const set = build([g('Bass', []), g('FX', [g('Sends', [])])]);
    assert.deepEqual(plan(set, { mode: 'all' }, null).renames, []);
    assert.deepEqual(plan(set, { mode: 'all', nestedStyle: 'path' }, null).renames, []);
  });

  it('follows groups three levels deep', () => {
    const deep = () => build([g('A', [g('B', [g('C', [auto()])])])]);
    assert.deepEqual(settle(deep()).names, ['A', 'B', 'C', 'C 1']);
    assert.deepEqual(settle(deep(), { nestedStyle: 'path', pathSeparator: '/' }).names,
      ['A', 'B', 'C', 'A/B/C 1']);
  });

  it('leaves unnamed groups out of the path', () => {
    const blank = build([g('A', [g('', [g('C', [auto()])])])]);
    assert.deepEqual(settle(blank, { nestedStyle: 'path' }).names, ['A', '', 'C', 'A C 1']);
    const untitled = build([g('A', [autoG([g('C', [auto()])])])]);
    assert.deepEqual(settle(untitled, { nestedStyle: 'path' }).names, ['A', '2-Group', 'C', 'A C 1']);
  });

  it('leaves tracks that sit directly in an unnamed group alone, even in a named parent', () => {
    const set = build([g('A', [g('  ', [auto('Audio')])])]);
    assert.deepEqual(settle(set, { nestedStyle: 'path' }).names, ['A', '  ', '3-Audio']);
  });

  it('renames from one style to the other when the setting changes', () => {
    const inner = settle(nested(), { nestedStyle: 'inner' });
    const full = settle(inner.tracks, { nestedStyle: 'path', pathSeparator: '/' }, inner.state);
    assert.deepEqual(full.names, pathNames('/'));
    const back = settle(full.tracks, { nestedStyle: 'inner' }, full.state);
    assert.deepEqual(back.names, innerNames);
  });
});

describe('number format', () => {
  it('no padding by default', () => {
    assert.deepEqual(settle(kickWith(12)).names.slice(1), numbered('Kick', 1, 12));
  });

  it('"auto" pads to two digits once the group has 10 tracks', () => {
    assert.deepEqual(settle(kickWith(9), { padding: 'auto' }).names.slice(1), numbered('Kick', 1, 9));
    assert.deepEqual(settle(kickWith(10), { padding: 'auto' }).names.slice(1), numbered('Kick', 1, 10, 2));
  });

  it('"always" pads to two digits whatever the size', () => {
    assert.deepEqual(settle(kickWith(3), { padding: 'always' }).names.slice(1), ['Kick 01', 'Kick 02', 'Kick 03']);
  });

  it('widens to three digits for 100 tracks, so names still sort', () => {
    for (const padding of ['auto', 'always']) {
      const result = settle(kickWith(100), { padding });
      assert.deepEqual(result.names.slice(1), numbered('Kick', 1, 100, 3));
    }
  });

  it('can start counting at 0', () => {
    assert.deepEqual(settle(kickWith(2), { startAt: 0 }).names, ['Kick', 'Kick 0', 'Kick 1']);
    assert.deepEqual(settle(kickWith(2), { startAt: '0' }).names, ['Kick', 'Kick 0', 'Kick 1']);
    assert.deepEqual(settle(kickWith(10), { startAt: 0, padding: 'auto' }).names.slice(1),
      numbered('Kick', 0, 9, 2));
  });

  it('names a lone track "Kick 1" or plain "Kick"', () => {
    assert.deepEqual(settle(kickWith(1)).names, ['Kick', 'Kick 1']);
    assert.deepEqual(settle(kickWith(1), { singleStyle: 'numbered' }).names, ['Kick', 'Kick 1']);
    assert.deepEqual(settle(kickWith(1), { singleStyle: 'plain' }).names, ['Kick', 'Kick']);
    assert.deepEqual(settle(kickWith(2), { singleStyle: 'plain' }).names, ['Kick', 'Kick 1', 'Kick 2']);
  });

  it('moves between "Kick" and "Kick 1" as a group grows and shrinks', () => {
    const plain = { singleStyle: 'plain' };
    const one = settle(build([g('Kick', [auto('Audio', 'a')], 'kick')]), plain);
    assert.deepEqual(one.names, ['Kick', 'Kick']);

    const added = [...one.tracks, { id: 'b', name: '3-Audio', isFoldable: false, groupId: 'kick' }];
    const two = settle(added, plain, one.state);
    assert.deepEqual(two.names, ['Kick', 'Kick 1', 'Kick 2']);

    const removed = two.tracks.filter((track) => track.id !== 'a');
    assert.deepEqual(settle(removed, plain, two.state).names, ['Kick', 'Kick']);
  });

  it('re-pads existing names when the padding setting changes, with or without memory', () => {
    const plainNumbers = settle(kickWith(3));
    assert.deepEqual(settle(plainNumbers.tracks, { padding: 'always' }, plainNumbers.state).names,
      ['Kick', 'Kick 01', 'Kick 02', 'Kick 03']);
    assert.deepEqual(settle(plainNumbers.tracks, { padding: 'always' }, null).names,
      ['Kick', 'Kick 01', 'Kick 02', 'Kick 03']);
  });

  it('falls back to the defaults for settings it does not understand', () => {
    const odd = { mode: 'x', padding: 'banana', startAt: -3, singleStyle: 7, nestedStyle: null, pathSeparator: '', scope: 'everything' };
    assert.deepEqual(settle(kickWith(2), odd).names, ['Kick', 'Kick 1', 'Kick 2']);
  });
});

describe('group names', () => {
  it('leaves the tracks of a group with an empty or blank name alone', () => {
    for (const blank of ['', '   ', '\t']) {
      const set = build([g(blank, [auto(), t('x')])]);
      assert.deepEqual(settle(set, { mode: 'all' }).names, [blank, '2-Audio', 'x']);
    }
  });

  it('numbers the tracks of a group whose own name ends in a number', () => {
    const set = build([g('808 2', [auto(), auto()])]);
    assert.deepEqual(settle(set).names, ['808 2', '808 2 1', '808 2 2']);
  });

  it('keeps "808 2" in group "808" apart from group "808 2"', () => {
    const set = build([
      g('808', [t('808 1'), t('808 2')]),
      g('808 2', [t('808 2 1'), t('808 2 2')]),
    ]);
    assert.deepEqual(plan(set, {}, null).renames, []);
    assert.deepEqual(plan(set, { mode: 'all' }, null).renames, []);
  });

  it('matches generated names against the exact group name only', () => {
    const inNumbered = build([g('808 2', [t('808 3'), t('808 2 7x'), t('808 2  4'), auto()])]);
    assert.deepEqual(settle(inNumbered).names, ['808 2', '808 3', '808 2 7x', '808 2  4', '808 2 1']);
    const inPlain = build([g('808', [t('808 2 7'), t('8081'), t('808')])]);
    assert.deepEqual(settle(inPlain).names, ['808', '808 2 7', '8081', '808 1']);
  });

  it('renames "808 2" correctly when it moves from group "808" into group "808 2"', () => {
    const start = settle(build([
      g('808', [auto('Audio', 'a'), auto('Audio', 'b')], 'g808'),
      g('808 2', [auto('Audio', 'c')], 'g8082'),
    ]));
    assert.deepEqual(start.names, ['808', '808 1', '808 2', '808 2', '808 2 1']);

    const moved = rearrange(start.tracks, ['g808', 'a', 'g8082', 'c', 'b'], { b: 'g8082' });
    assert.deepEqual(settle(moved, {}, start.state).names, ['808', '808 1', '808 2', '808 2 1', '808 2 2']);
  });

  it('copes with quotes, unicode, regex characters and inner spaces', () => {
    const awkward = ['"Lead" Vox', "Kick 'n' Snare", 'Bässe 🎹', 'ドラム', 'Ударные', 'طبول',
      'a/b\\c', '100%', 'Kick   Drum', 'C++ (v2) [x]', '$1 ^.*$', 'e\u0301te\u0301'];
    for (const name of awkward) {
      const result = settle(build([g(name, [auto(), auto()])]));
      assert.deepEqual(result.names, [name, `${name} 1`, `${name} 2`]);
      // ...and recognises those names as its own later, with no memory to help.
      assert.deepEqual(plan(result.tracks, {}, null).renames, []);
      const more = [...result.tracks, { id: 'new', name: '4-Audio', isFoldable: false, groupId: '#1' }];
      assert.deepEqual(settle(more, {}, null).names, [name, `${name} 1`, `${name} 2`, `${name} 3`]);
    }
  });

  it('trims spaces around a group name but keeps the ones inside it', () => {
    assert.deepEqual(settle(build([g('  Kick  ', [auto()])])).names, ['  Kick  ', 'Kick 1']);
  });

  it('numbers two groups with the same name separately', () => {
    const set = build([g('Kick', [auto(), auto()]), g('Kick', [auto(), auto(), auto()])]);
    assert.deepEqual(settle(set).names, ['Kick', 'Kick 1', 'Kick 2', 'Kick', 'Kick 1', 'Kick 2', 'Kick 3']);
  });

  it('waits for the user to name a group before touching its tracks', () => {
    assert.deepEqual(settle(build([autoG([auto(), auto()])])).names, ['1-Group', '2-Audio', '3-Audio']);
    assert.deepEqual(settle(build([autoG([auto(), t('x')])]), { mode: 'all' }).names, ['1-Group', '2-Audio', 'x']);
    assert.deepEqual(settle(build([g('Group', [auto()])])).names, ['Group', '2-Audio']);
  });

  it('can be told to use Live\'s default group names too', () => {
    const settings = { skipDefaultNamedGroups: false };
    assert.deepEqual(settle(build([autoG([auto(), auto()])]), settings).names,
      ['1-Group', '1-Group 1', '1-Group 2']);
  });

  it('does not mistake a group the user called "Audio" for an unnamed one', () => {
    assert.deepEqual(settle(build([g('Audio', [auto()])])).names, ['Audio', 'Audio 1']);
    assert.deepEqual(settle(build([t('x'), g('1-Group', [auto()])])).names, ['x', '1-Group', '1-Group 1']);
  });
});

describe('when the set changes', () => {
  it('starts from Kick 1-3 and Snare 1', () => {
    const start = settledKickAndSnare();
    assert.deepEqual(start.names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', 'Snare', 'Snare 1']);
    assert.deepEqual(start.state, {
      version: 1,
      tracks: {
        k1: { names: ['Kick 1'] },
        k2: { names: ['Kick 2'] },
        k3: { names: ['Kick 3'] },
        s1: { names: ['Snare 1'] },
      },
    });
  });

  it('renames a track that moves to another group, and closes the gap it left', () => {
    const start = settledKickAndSnare();
    const moved = rearrange(start.tracks, ['kick', 'k1', 'k3', 'snare', 's1', 'k2'], { k2: 'snare' });
    const result = settle(moved, {}, start.state);
    assert.deepEqual(result.names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Snare 2']);
    assert.deepEqual(result.renames, [
      { trackId: 'k3', newName: 'Kick 2' },
      { trackId: 'k2', newName: 'Snare 2' },
    ]);
  });

  it('moving "Kick 2" into an empty Snare group makes it "Snare 1"', () => {
    const start = settle(build([
      g('Kick', [auto('Audio', 'k1'), auto('Audio', 'k2')], 'kick'),
      g('Snare', [], 'snare'),
    ]));
    const moved = rearrange(start.tracks, ['kick', 'k1', 'snare', 'k2'], { k2: 'snare' });
    assert.deepEqual(settle(moved, {}, start.state).names, ['Kick', 'Kick 1', 'Snare', 'Snare 1']);
  });

  it('treats "Kick 2" inside Snare as a custom name if it has no memory of naming it', () => {
    const start = settledKickAndSnare();
    const moved = rearrange(start.tracks, ['kick', 'k1', 'k3', 'snare', 's1', 'k2'], { k2: 'snare' });
    assert.deepEqual(settle(moved, {}, null).names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Kick 2']);
  });

  it('keeps the name of a track that leaves its group, and stops tracking it', () => {
    const start = settledKickAndSnare();
    const order = ['kick', 'k1', 'k3', 'snare', 's1', 'k2'];
    const ungrouped = settle(rearrange(start.tracks, order, { k2: null }), {}, start.state);
    assert.deepEqual(ungrouped.names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Kick 2']);
    assert.deepEqual(Object.keys(ungrouped.state.tracks).sort(), ['k1', 'k3', 's1']);

    // Dropped into Snare later, it is a custom name like any other...
    const intoSnare = settle(rearrange(ungrouped.tracks, order, { k2: 'snare' }), {}, ungrouped.state);
    assert.deepEqual(intoSnare.names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1', 'Kick 2']);

    // ...but back in Kick its name fits, so it joins the numbering again.
    const backHome = rearrange(ungrouped.tracks, ['kick', 'k1', 'k3', 'k2', 'snare', 's1'], { k2: 'kick' });
    assert.deepEqual(settle(backHome, {}, ungrouped.state).names,
      ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', 'Snare', 'Snare 1']);
  });

  it('renumbers after a track is deleted, and forgets the deleted track', () => {
    const start = settledKickAndSnare();
    const result = settle(start.tracks.filter((track) => track.id !== 'k1'), {}, start.state);
    assert.deepEqual(result.names, ['Kick', 'Kick 1', 'Kick 2', 'Snare', 'Snare 1']);
    assert.equal('k1' in result.state.tracks, false);
  });

  it('renumbers top to bottom after tracks are reordered', () => {
    const start = settledKickAndSnare();
    const result = settle(rearrange(start.tracks, ['kick', 'k3', 'k1', 'k2', 'snare', 's1']), {}, start.state);
    assert.deepEqual(result.tracks.map((track) => `${track.id}=${track.name}`),
      ['kick=Kick', 'k3=Kick 1', 'k1=Kick 2', 'k2=Kick 3', 'snare=Snare', 's1=Snare 1']);
  });

  it('names a track added to a group', () => {
    const start = settledKickAndSnare();
    const added = [...start.tracks];
    added.splice(4, 0, { id: 'k4', name: '5-Audio', isFoldable: false, groupId: 'kick' });
    const result = settle(added, {}, start.state);
    assert.deepEqual(result.names, ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', 'Kick 4', 'Snare', 'Snare 1']);
    assert.deepEqual(result.renames, [{ trackId: 'k4', newName: 'Kick 4' }]);
  });

  it('renumbers around a duplicated track', () => {
    const start = settledKickAndSnare();
    const duplicated = [...start.tracks];
    duplicated.splice(3, 0, { id: 'k2copy', name: 'Kick 2', isFoldable: false, groupId: 'kick' });
    const result = settle(duplicated, {}, start.state);
    assert.deepEqual(result.renames, [
      { trackId: 'k2copy', newName: 'Kick 3' },
      { trackId: 'k3', newName: 'Kick 4' },
    ]);
  });

  it('renames every track it named when the group is renamed', () => {
    const start = settledKickAndSnare();
    const result = settle(rename(start.tracks, 'kick', 'Kik'), {}, start.state);
    assert.deepEqual(result.names, ['Kik', 'Kik 1', 'Kik 2', 'Kik 3', 'Snare', 'Snare 1']);
  });

  it('with no memory, only All mode follows a renamed group', () => {
    const renamed = rename(settledKickAndSnare().tracks, 'kick', 'Kik');
    assert.deepEqual(plan(renamed, {}, null).renames, []);
    assert.deepEqual(settle(renamed, { mode: 'all' }, null).names,
      ['Kik', 'Kik 1', 'Kik 2', 'Kik 3', 'Snare', 'Snare 1']);
  });
});

describe('recognising its own names', () => {
  it('treats a generated name the user changed by hand as custom from then on', () => {
    const start = settledKickAndSnare();
    const edited = settle(rename(start.tracks, 'k2', 'Sub'), {}, start.state);
    assert.deepEqual(edited.names, ['Kick', 'Kick 1', 'Sub', 'Kick 2', 'Snare', 'Snare 1']);
    assert.equal('k2' in edited.state.tracks, false);

    const later = settle(rename(edited.tracks, 'kick', 'Kik'), {}, edited.state);
    assert.deepEqual(later.names, ['Kik', 'Kik 1', 'Sub', 'Kik 2', 'Snare', 'Snare 1']);
  });

  it('still owns a hand-typed name that has the generated form for its group', () => {
    const start = settledKickAndSnare();
    const result = settle(rename(start.tracks, 'k2', 'Kick 9'), {}, start.state);
    assert.deepEqual(result.renames, [{ trackId: 'k2', newName: 'Kick 2' }]);
  });

  it('recognises its earlier names after the user undoes a pass', () => {
    const before = settledKickAndSnare();
    const after = settle(rename(before.tracks, 'kick', 'Kik'), {}, before.state);

    // One undo: the track names go back, the group is still "Kik".
    const oneUndo = after.tracks.map((track) => (track.groupId === 'kick'
      ? { ...track, name: before.tracks.find((old) => old.id === track.id).name }
      : { ...track }));
    assert.deepEqual(names(oneUndo), ['Kik', 'Kick 1', 'Kick 2', 'Kick 3', 'Snare', 'Snare 1']);
    assert.deepEqual(settle(oneUndo, {}, after.state).names, after.names);

    // Two undos: the group is "Kick" again and there is nothing to do.
    assert.deepEqual(plan(before.tracks, {}, after.state).renames, []);
  });

  it('rebuilds its memory from the names in a reopened set', () => {
    const saved = settledKickAndSnare();
    const reopened = plan(saved.tracks, {}, null);
    assert.deepEqual(reopened.renames, []);
    assert.deepEqual(reopened.nextState, saved.state);

    const result = settle(rename(saved.tracks, 'kick', 'Kik'), {}, reopened.nextState);
    assert.deepEqual(result.names, ['Kik', 'Kik 1', 'Kik 2', 'Kik 3', 'Snare', 'Snare 1']);
  });

  it('remembers tracks that All mode took over', () => {
    const all = settle(build([g('Kick', [t('Sub', 'a')], 'kick')]), { mode: 'all' });
    assert.deepEqual(all.names, ['Kick', 'Kick 1']);
    assert.deepEqual(settle(rename(all.tracks, 'kick', 'Kik'), { mode: 'smart' }, all.state).names, ['Kik', 'Kik 1']);
  });

  it('keeps only a short history per track', () => {
    let current = settledKickAndSnare();
    for (const letter of 'ABCDEFGHIJKL') {
      current = settle(rename(current.tracks, 'kick', `Kick ${letter}`), {}, current.state);
      for (const track of current.tracks.filter((candidate) => candidate.groupId === 'kick')) {
        const history = current.state.tracks[track.id].names;
        assert.equal(history[0], track.name);
        assert.ok(history.length <= planner.HISTORY_LIMIT);
        assert.equal(new Set(history).size, history.length);
      }
    }
    assert.deepEqual(current.names, ['Kick L', 'Kick L 1', 'Kick L 2', 'Kick L 3', 'Snare', 'Snare 1']);
  });
});

describe('tracks outside groups', () => {
  it('never touches an ungrouped track, whatever its name or the mode', () => {
    const set = build([auto('Audio'), auto('MIDI'), t('Kick 1'), t('Bass'), t('Locked*')]);
    for (const mode of ['smart', 'all']) {
      const result = plan(set, { mode, nestedStyle: 'path' }, null);
      assert.deepEqual(result.renames, []);
      assert.deepEqual(result.nextState.tracks, {});
    }
  });

  it('never touches return or master tracks, which cannot be in a group', () => {
    const set = [
      ...build([g('Kick', [auto()])]),
      { id: 'returnA', name: 'A-Reverb', isFoldable: false, groupId: null },
      { id: 'returnB', name: 'B-Delay', isFoldable: false, groupId: null },
      { id: 'master', name: 'Master', isFoldable: false, groupId: null },
    ];
    assert.deepEqual(settle(set, { mode: 'all' }).names, ['Kick', 'Kick 1', 'A-Reverb', 'B-Delay', 'Master']);
  });
});

describe('scope', () => {
  const scoped = () => build([
    g('Drums', [g('Kick', [auto('Audio', 'k1')], 'kick'), auto('Audio', 'd1')], 'drums'),
    g('Bass', [auto('Audio', 'b1')], 'bass'),
    auto('Audio', 'solo'),
  ]);
  const only = (scopeTrackId) => ({ scope: 'group', scopeTrackId });

  it('"group" with the device on a track covers that track\'s group', () => {
    assert.deepEqual(settle(scoped(), only('k1')).names,
      ['Drums', 'Kick', 'Kick 1', '4-Audio', 'Bass', '6-Audio', '7-Audio']);
  });

  it('"group" with the device on a group track covers it and the groups inside it', () => {
    const expected = ['Drums', 'Kick', 'Kick 1', 'Drums 1', 'Bass', '6-Audio', '7-Audio'];
    assert.deepEqual(settle(scoped(), only('drums')).names, expected);
    assert.deepEqual(settle(scoped(), only('d1')).names, expected);
  });

  it('"group" does nothing when the device is not in a group', () => {
    for (const id of ['solo', 'nope', null, undefined]) {
      assert.deepEqual(plan(scoped(), only(id), null).renames, []);
    }
  });

  it('keeps remembering tracks that are out of scope', () => {
    const everything = settle(scoped(), {});
    assert.deepEqual(everything.names, ['Drums', 'Kick', 'Kick 1', 'Drums 1', 'Bass', 'Bass 1', '7-Audio']);

    const renamed = rename(everything.tracks, 'kick', 'Kik');
    const bassOnly = settle(renamed, only('b1'), everything.state);
    assert.equal(bassOnly.names[2], 'Kick 1');
    assert.deepEqual(bassOnly.state, everything.state);

    assert.equal(settle(bassOnly.tracks, {}, bassOnly.state).names[2], 'Kik 1');
  });
});

describe('robustness', () => {
  it('returns an empty plan for no input', () => {
    const empty = { renames: [], nextState: { version: 1, tracks: {} } };
    assert.deepEqual(plan(), empty);
    assert.deepEqual(plan([], {}, null), empty);
    assert.deepEqual(plan(null, null, null), empty);
    assert.deepEqual(plan('tracks', 'settings', 'state'), empty);
  });

  it('shrugs off a damaged previous state', () => {
    const damaged = ['nope', 42, [], { tracks: 5 }, { tracks: { k1: null } },
      { tracks: { k1: { names: 'Kick 1' } } }, { tracks: { k1: { names: [1, null, {}] } } }];
    for (const state of damaged) {
      assert.deepEqual(settle(kickAndSnare(), {}, state).names,
        ['Kick', 'Kick 1', 'Kick 2', 'Kick 3', 'Snare', 'Snare 1']);
    }
  });

  it('accepts numeric ids, as the Live API hands them out, and returns them unchanged', () => {
    const set = [
      { id: 12, name: 'Kick', isFoldable: true, groupId: null },
      { id: 15, name: '2-Audio', isFoldable: false, groupId: 12 },
      { id: 16, name: '3-Audio', isFoldable: false, groupId: '12' },
    ];
    const result = plan(set, {}, null);
    assert.deepEqual(result.renames, [{ trackId: 15, newName: 'Kick 1' }, { trackId: 16, newName: 'Kick 2' }]);
    assert.deepEqual(Object.keys(result.nextState.tracks), ['15', '16']);
    assert.deepEqual(settle(set, { scope: 'group', scopeTrackId: 16 }).names, ['Kick', 'Kick 1', 'Kick 2']);
  });

  it('treats a track whose group cannot be found as ungrouped', () => {
    const set = [
      { id: 'a', name: '1-Audio', isFoldable: false, groupId: 'ghost' },
      { id: 'b', name: 'B', isFoldable: false, groupId: null },
      { id: 'c', name: '3-Audio', isFoldable: false, groupId: 'b' },   // "parent" is not a group
      { id: 'd', name: 'D', isFoldable: true, groupId: 'd' },          // its own parent
    ];
    assert.deepEqual(plan(set, { mode: 'all', nestedStyle: 'path' }, null).renames, []);
  });

  it('does not hang on groups that contain each other', () => {
    const set = [
      { id: 'a', name: 'A', isFoldable: true, groupId: 'b' },
      { id: 'b', name: 'B', isFoldable: true, groupId: 'a' },
      { id: 'x', name: '3-Audio', isFoldable: false, groupId: 'b' },
    ];
    for (const settings of [{}, { nestedStyle: 'path' }, { scope: 'group', scopeTrackId: 'x' }]) {
      assert.equal(plan(set, settings, null).renames.length, 1);
    }
  });

  it('skips entries that are not tracks', () => {
    assert.deepEqual(plan([null, undefined, {}, { id: 'x' }, 7], { mode: 'all' }, null).renames, []);
  });

  it('gives a track with a missing name a proper one', () => {
    const set = [
      { id: 'g', name: 'Kick', isFoldable: true, groupId: null },
      { id: 'a', name: null, isFoldable: false, groupId: 'g' },
    ];
    assert.deepEqual(plan(set, { mode: 'all' }, null).renames, [{ trackId: 'a', newName: 'Kick 1' }]);
  });
});

describe('large sets', () => {
  const big = () => {
    const outline = [];
    for (let i = 0; i < 40; i++) {
      outline.push(g(`Bus ${i}`, [
        ...Array.from({ length: 12 }, () => auto('Audio')),
        g(`Layer ${i}`, Array.from({ length: 12 }, (_, j) => (j % 4 === 3 ? t(`Take ${j}`) : auto('MIDI')))),
      ]));
    }
    return build(outline);
  };
  const time = (fn) => {
    const started = process.hrtime.bigint();
    const value = fn();
    return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  };

  it('plans 1,040 tracks in well under a frame', (context) => {
    const set = big();
    assert.equal(set.length, 1040);
    for (const settings of [{}, { mode: 'all', nestedStyle: 'path', padding: 'auto' }]) {
      const first = time(() => plan(set, settings, null));
      const after = apply(set, first.value.renames);
      const second = time(() => plan(after, settings, first.value.nextState));
      context.diagnostic(`${JSON.stringify(settings)}: first pass ${first.ms.toFixed(2)} ms ` +
        `(${first.value.renames.length} renames), settled pass ${second.ms.toFixed(2)} ms`);
      assert.deepEqual(second.value.renames, []);
      assert.ok(first.ms < 100, `first pass took ${first.ms} ms`);
      assert.ok(second.ms < 100, `settled pass took ${second.ms} ms`);
    }
  });
});

describe('planner.js source', () => {
  it('sticks to ES5 syntax and methods, so it also loads in the older [js] object', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'planner.js'), 'utf8');
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')        // block comments
      .replace(/\/\/.*$/gm, '')                // line comments
      .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");  // string literals
    const banned = {
      'arrow function': /=>/,
      'template literal': /`/,
      'let/const/class': /\b(let|const|class|async|await|yield|import)\b/,
      'spread or rest': /\.\.\./,
      'ES2015+ method': /\.(includes|startsWith|endsWith|padStart|padEnd|repeat|find|findIndex|fill|flat|flatMap|assign|entries|values|from|of)\(/,
      'double-quoted string (keep one quote style so this check stays reliable)': /"/,
    };
    for (const [what, pattern] of Object.entries(banned)) {
      assert.equal(pattern.test(code), false, `planner.js uses ${what}`);
    }
  });

  it('exposes the editable defaults', () => {
    assert.equal(planner.DEFAULT_SETTINGS.mode, 'smart');
    assert.equal(planner.DEFAULT_SETTINGS.lockMarker, '*');
    assert.equal(planner.DEFAULT_SETTINGS.nestedStyle, 'inner');
    assert.ok(Array.isArray(planner.DEFAULT_NAME_PATTERNS));
    assert.ok(Array.isArray(planner.DEFAULT_GROUP_NAME_PATTERNS));
  });
});
