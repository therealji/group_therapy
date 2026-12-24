# Group Therapy

A Max for Live device that names tracks after the group they are in. Tracks in
a group called `Kick` become `Kick 1`, `Kick 2`, `Kick 3`, numbered top to
bottom. It keeps the names up to date as you add, move, delete and regroup
tracks, and it leaves names you chose yourself alone. It also colours the
tracks of each group, and gives every clip the colour of its track. A button
gives clips the name of their track as well.

## Requirements

- Ableton Live 12 with Max for Live. Built and checked with Live 12.4.17
  Suite, which bundles Max 9.1.5.
- The device uses Max's `[v8]` object, which needs Max 9 (Live 12.1 or later).
  The script itself is written in ES5, so it also loads in the older `[js]`
  object if you change that one object in the patch.
- **Live's audio engine has to be on for Auto-update.** When it is off, Live
  shows an orange bar along the bottom of its window, and only the two
  buttons, Rename now and Rename clips, work. Click that bar to choose an
  audio device.
- Node, only if you want to run the tests or rebuild the device. They use
  Node's built-in test runner and were run with Node 23.

## Install

The device is one file: [device/GroupTherapy.amxd](device/GroupTherapy.amxd). The
script is embedded in it.

1. Copy `device/GroupTherapy.amxd` to somewhere permanent, for example the Max
   Audio Effect folder of your User Library:
   - macOS: `~/Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/`
   - Windows: `%USERPROFILE%\Documents\Ableton\User Library\Presets\Audio Effects\Max Audio Effect\`

   These are Live's default locations; if you moved your User Library, Live's
   Library settings show where it is. Live remembers where a device was loaded
   from, so a set that uses it will look for it there.
2. In Live, drag it from the browser onto any track. The master track is a
   good home: it is never renamed and never deleted.
3. One instance per set is enough.

It is an audio effect that passes audio through unchanged. It also loads on an
empty MIDI track.

If you load it straight from `device/` instead, note that `npm run build` and
`npm test` rewrite that file, so every set that loaded it from there gets the
new version the next time it opens.

## Use

Name a group, and the tracks inside it are named after it about a fifth of a
second later. From then on the device follows what you do:

- rename the group, and its tracks follow;
- add, delete, duplicate or reorder tracks, and the numbers close up;
- move a track to another group, and it takes that group's name.

A group that still has Live's own name (`3-Group`) is left alone until you
name it, so nothing is ever called `3-Group 1`.

### Controls

| Control | Choices | What it does |
| --- | --- | --- |
| Mode | **Smart**, All | Smart renames only unnamed tracks and tracks the device named. All renames every track inside a group. |
| Auto-update | **on**, off | Rename by itself when the set changes. When off, nothing changes until you press Rename now. |
| Rename now | button | Runs one pass at once, whether Auto-update is on or off. |
| Rename clips | button | Gives every clip on a track inside a group the name of its track. Nothing else renames clips. See [Clip names](#clip-names). |
| Nested | **Inner**, Full path | For a group inside a group. Inner: `Kick 1`. Full path: `Drums Kick 1`. |
| Separator | **A B**, A/B, A-B | What joins the group names in Full path style. |
| Numbers | **1 2 3**, 01 if 10+, 01 02 03 | Plain numbers, two digits once a group has ten tracks, or always two digits. A padded group that reaches 100 tracks gets three. |
| Start | From 0, **From 1** | The number of the first track in each group. |
| Lone track | **Kick 1**, Kick | The name of a track that is alone in its group. |
| Lock | **Ends in \***, `!`, `~`, `+`, No lock | A track whose name ends with this character is never renamed. |
| Scope | **All groups**, This group | The whole set, or only the group that the device's own track belongs to. |
| Colours | Off, As group, **Shades** | Off leaves track colours alone. As group gives each track its group's colour. Shades gives the tracks of a group different colours, starting from the shades of the group's own. See [Colours](#colours). |
| Clips | **on**, off | Gives every clip the colour of its track, and keeps it that way when the track's colour changes. See [Clip colours](#clip-colours). |

Defaults are in bold. The settings are saved with the set. They are kept out
of Live's automation list on purpose.

The line at the top right of the device shows the last result: `Up to date`,
`Renamed 3`, `Coloured 2`, `Renamed 4 clips`, `Clips up to date`, `Auto off`,
or `Error: see Max Console`.

### What Smart mode renames

A track inside a named group is renamed if its name is one of these:

- **A name Live gave it.** That is `<position>-<anything>`, such as `4-Audio`,
  `7-MIDI`, `3-Operator` or `5-Amen Break`, where the number is the track's
  own position in the set. Also the bare words `Audio` and `MIDI`.
- **A default-track name using Live's `#` numbering.** If your Default Audio
  Track is saved as `# AUDIO`, Live reports new tracks as `5 AUDIO`, and the
  device treats `<position> AUDIO` and `<position> MIDI` as unnamed.
- **A name the device gave it**, even after the group was renamed or the track
  moved to another group.
- **A name of the generated form for its current group**, `Kick 3` in group
  `Kick`, whoever typed it.

Anything else is a name you chose, and it is kept. Upper and lower case do not
matter when matching Live's names.

The lists of default names are at the top of [planner.js](planner.js)
(`DEFAULT_NAME_PATTERNS` and `DEFAULT_GROUP_NAME_PATTERNS`). Each entry is a
regular expression, and `{n}` stands for the track's own position. Run
`npm test` after changing them; that also rebuilds the device.

### Notes after a dash

Put text of your own after a dash and the device keeps it while it manages
the rest of the name.

- Name a track `Kick 3 - Sub`. The device looks after `Kick 3` and leaves
  ` - Sub` as you typed it.
- The number follows the track's place, so the group stays in order. Move
  that track to the top and it becomes `Kick 1 - Sub`; add a track above it
  and it becomes `Kick 4 - Sub`.
- The note goes where the track goes. Rename the group to `BD` and it becomes
  `BD 3 - Sub`; drag it into `Snare` and it becomes `Snare 2 - Sub`.
- Colours treat it like any other track: its colour goes by its place.
- The dash needs a space on each side and text after it. A hyphen, an en dash
  or an em dash will do. `Kick 3-Sub` and `Kick 3 -Sub` have no note: they are
  names of your own, which Smart mode keeps whole.
- A note is only read off a name the device manages. `Sub - layered` is a name
  you chose, and a Live default such as `4-Amen - Break` still counts as
  unnamed.
- To freeze a name completely, number included, lock it: `Kick 3 - Sub*`.

### Locking

- End a track's name with the lock character (`Kick 2*`) and the device never
  renames it, in either mode. Its number stays taken, so the next track
  becomes `Kick 3`, not a second `Kick 2`.
- End a group's name with it (`Drums*`) and the tracks directly inside that
  group are left alone. Groups inside it are still handled, and in Full path
  style the group appears without the marker: `Drums Kick 1`.
- The lock is about names. A locked track is still coloured by its place
  in the group, like every other track. Only the tracks of a locked group
  (`Drums*`) keep their colours.
- For a marker the menu does not offer, send the script the message
  `setting marker <text>` from inside the patch. That one is not saved with
  the set.

### Colours

The Colours menu starts on Shades. Colouring is part of the same pass as
renaming, so it runs with Auto-update and with Rename now, and again whenever
you change a group's colour. With Auto-update on, that means the tracks inside
your groups are recoloured as soon as you drop the device into a set; one undo
takes it back. Set Colours to Off to keep your own colours.

- **As group:** every track in a group gets the group's colour.
- **Shades:** the tracks of a group get different colours by their place in
  it. The first tracks take the other shades of the group's colour, then come
  the shades of the next colour round the colour wheel, and so on. No track
  takes the group's own colour, so the group always stands out from its
  tracks.

Live's colour chooser has 14 columns of five shades each: reds, oranges,
browns, yellows, limes, greens, teals, cyans, two columns of blues, two of
purples, pinks, and greys. Shades walks those columns from the group's own,
left to right, and goes from the pinks back round to the reds.

| Group colour | Its tracks get, in order |
| --- | --- |
| a red | the other reds, 3 oranges, 4 yellows, 5 limes, 4 greens, and on round |
| an orange | the 2 other oranges, 4 yellows, 5 limes, and on round |
| a blue | the other blues, the purples, the pinks, then the reds, the oranges, and on round |
| a grey | the 4 other greys, over and over |

- **Browns are left out:** the whole brown column, and the two brown shades at
  the bottom of the orange column.
- **Three colours are reserved** and never given to a track: the bright green
  at the top of the green column (`1AFF2F`), the yellow second from the top
  of the yellow column (`FFF034`), and the red second from the top of the red
  column (`FF3636`).
- **That leaves 54 colours** besides the group's own. A group with more tracks
  than that starts again from the first colour.
- **A group may still have a colour that is left out.** Its tracks start at
  the next colour that is allowed: the yellows for a brown group, the other
  reds for a group in the reserved red.
- **Colour goes by place.** Adding, deleting or moving a track shifts the
  colours of the tracks after it, and a colour you give a track by hand is
  replaced at the next pass. That holds for every track in the group,
  whatever its name: locked, with a note, or a name of your own.
- **Group tracks are never recoloured.** A group inside a group keeps the
  colour you gave it, and its tracks follow that colour.
- **Mode and the lock do not apply to colours.** Every track inside a group
  is coloured, including tracks that Smart mode does not rename and tracks
  whose names are locked. Scope applies as it does to names, and the tracks
  directly inside a locked group (`Drums*`) are left alone.

To leave out other colours, or bring any of these back, edit `OMITTED_COLORS` at
the top of [colors.js](colors.js) and run `npm test`, which also rebuilds the
device. The chooser's 70 colours are listed in the same file.

### Clip colours

With Clips on, every clip has the colour of its track. That goes for Session
clips and Arrangement clips, on tracks inside groups and on tracks outside
them.

- **When the device loads**, and whenever you press Rename now, every clip is
  brought in line with its track.
- **When a track's colour changes**, its clips follow. A colour you pick by
  hand is followed about a fifth of a second later. A colour the Colours menu
  gives a track is followed in the same pass.
- **When a clip arrives on a track** in another colour, it takes the track's
  colour. In the Arrangement, Live tells the device about the new clip. In
  the Session, the device goes by the clip Live shows in Clip View, which is
  the clip you just dropped, pasted or clicked.
- **A clip you colour by hand** goes back to its track's colour the next time
  the device looks at it: when you click it again, when its track changes
  colour, or on Rename now. Switch Clips off to colour clips yourself.
- **Locked tracks:** a locked name keeps the track's name only. Its clips
  follow the track's colour like any others.
- **Scope applies:** on This group, only the clips of that group's tracks
  follow.
- **Colours can be Off.** Clips then follow whatever colours you give your
  tracks.
- **Not covered:** clips in take lanes.

### Clip names

Press **Rename clips** and every clip on a track inside a group takes the
name of its track: the clips on `Kick 1` are all called `Kick 1`. That goes
for Session clips and Arrangement clips.

- **Only the button does it.** Clip names never change by themselves: not
  when the device loads, not with Auto-update, not with Rename now. Rename a
  track afterwards and its clips keep the old name until you press the button
  again.
- **The name is the track's name as it stands**, whatever kind it is: a name
  the device gave, a name of your own, a locked name (`Thump*`, asterisk
  included), or one with a note (`Kick 3 - Sub`).
- **Tracks outside groups are left alone.** The device does not name them, so
  it does not name their clips either.
- **Scope applies:** on This group, only the clips of that group's tracks are
  renamed.
- **It renames no track and changes no colour**, and it does not depend on
  the Clips switch or on Auto-update. With Auto-update off, the clips take
  the track names you see, without a rename pass first.
- **One undo takes it back**, however many clips it renamed.
- **Not covered:** clips in take lanes.

### Undo

One Cmd+Z (Ctrl+Z on Windows) takes back a whole pass, however many tracks it
renamed. Live lists it as "Undo Change". The device does not redo a pass you
undo; it waits until something else in the set changes.

The pass is its own step, after yours. Rename a group and you get two steps:
your rename, then the device's renames. So undoing the group rename takes two
presses.

Clip colours changed in a pass are part of that pass's step. When clips follow
a colour you gave a track by hand, that is a step of its own after yours, so
that also takes two presses.

Rename clips is one step for all the clips it renames, and the device never
redoes it.

One case differs. If clips did not have their track's colour before a pass,
and you undo that pass, the clips of the tracks whose colour went back are
given that colour a moment later, as one more step. The names and track
colours stay undone.

## Edge cases

| Case | What happens |
| --- | --- |
| Empty group | Nothing to rename. |
| Group that only holds another group | The outer group names nothing. The inner group's tracks are `Kick 1` (Inner) or `Drums Kick 1` (Full path). |
| Group with an empty or blank name | Its tracks are left alone. |
| Group name ending in a number, `808 2` | Its tracks are `808 2 1`, `808 2 2`. A track called `808 2` in group `808` is track 2 of `808` and is never taken for part of group `808 2`: matching uses the exact group name. |
| Two groups with the same name | Each numbers its own tracks from the start. |
| Track moved to another group | It takes the new group's name and number, and the old group closes the gap. |
| Track moved out of all groups | It keeps its name, and the device forgets it. Dragged back into `Kick`, `Kick 2` is picked up again; dragged into `Snare` instead, it counts as a name you chose. |
| Generated name changed by hand | From then on it is your name and is kept, also when the group is renamed. All mode overwrites it. |
| Return and master tracks | Never touched. The device only ever writes to ordinary tracks inside a group, never to a group track or a loose track. |
| Quotes, unicode, spaces | Kept as they are. Spaces around a group name are trimmed; spaces inside it are kept. |
| Large sets | Planning 1,040 tracks takes a few milliseconds. See Limitations for what was measured in Live. |
| Saving and reopening | See below. |

### Saving and reopening

The device does not store what it named. When a set opens, it reads the track
names and works out which ones are its own from their form.

Why: a saved list of "tracks I named" would have to be matched back to the
tracks by their Live ids, and Max's documentation does not agree with itself
on whether those survive a reload. The Live API overview says ids are not
stored and must be looked up again after loading; the `live.object` reference
says they have persisted between launches since Live 8.2.2. This was not
tested, and the device relies on neither. Reading the names needs no storage,
and it cannot go stale if tracks were renamed while the device was switched
off or missing.

The cost: a change made while the device was not running is only followed for
names that still fit their group. If a group was renamed, or a track moved to
another group, while the device was absent, Smart mode sees `Kick 1` inside
`BD` as a name you chose. Switch Mode to All for one pass to bring those back.

## Limitations

- **Auto-update needs Live's audio engine on.** With the engine off, Live
  still reports changes but Max's timers stand still, so no pass runs. Rename
  now does not use a timer and should still work; that was not checked.
- **A track dragged into or out of a group can take a moment.** Live does not
  report this to devices unless the track order changes too, so the device
  checks group membership itself, 24 tracks every quarter second. In a
  200-track set that is up to about two seconds.
- **`<position>-<anything>` always counts as unnamed.** If you name the third
  track `3-Bass` yourself, Smart mode treats it as a Live default while it
  stays in third place. Name it `3 Bass` or `Bass 3`, or lock it.
- **`Kick 7` typed by hand in group `Kick` is renumbered.** A name of the
  generated form belongs to the device. Lock it to keep it.
- **A locked track's number does not move.** `Kick 3*` stays `Kick 3*` when
  you add a track above it or move it, and the other tracks are numbered
  round it. For text of your own on a name that stays in order, use a
  [note after a dash](#notes-after-a-dash).
- **All mode drops a note it does not recognise.** `Sub - layered` becomes
  `Kick 2` there, as any other name does. Only a note on a name the device
  manages, such as `Kick 2 - layered`, is kept.
- **Tracks in an unnamed group are skipped** until you name the group.
- **Scope "This group" does nothing** when the device sits on a return track,
  the master, or a track outside any group.
- **Two instances set to All groups both rename the same tracks.** With
  different settings, the names depend on which one ran last. Use one
  instance, or several set to This group on different groups.
- **The lock character is one of four.** Any other needs the message
  described under Locking.
- **Changing a setting with Auto-update off does nothing** until you press
  Rename now.
- **Colours overwrite colours you pick by hand** for every track inside a
  group, locked names included, and Colours starts on Shades. To keep colours
  of your own, lock the group (`Drums*`), set Scope to another group, or turn
  Colours off. Turning Colours off leaves the colours as they are; it does
  not bring the old ones back.
- **Clips overwrites clip colours you pick by hand**, on every track in the
  set, and it starts on. Switching it off leaves the clips as they are; it
  does not bring the old colours back.
- **A Session clip moved to another track is only noticed when Live shows it
  in Clip View.** If one is missed, Rename now brings it in line.
- **Loading and Rename now look at every clip slot** while Clips is on: 1,000
  lookups for 50 tracks and 20 scenes. How long that takes in a large set was
  not measured.
- **Rename clips overwrites every clip name** on the tracks inside your
  groups, including names you typed and the sample names Live gives audio
  clips. There is no lock for a single clip; undo brings the old names back.
- **Rename clips looks at every clip slot of the tracks inside groups:**
  1,000 lookups for 50 tracks and 20 scenes. How long that takes in a large
  set was not measured.
- **The pass is a separate undo step** from the change that caused it, as
  described under Undo. Max for Live has no way to join the two.

### Checked in Live 12.4.17

Confirmed in the running app:

- the generated `.amxd` loads and its panel fits;
- naming a group renames its tracks, about 0.2 s later;
- tracks added to a group are named, and deleting one renumbers the rest;
- a name the device does not recognise is kept;
- one undo takes back a whole pass, and the device does not redo it;
- a pass that changes nothing adds no undo step;
- passes took 5 to 14 ms in a set of 4 to 9 tracks.

Not checked in the app, only against the simulated Live in the tests:

- dragging a track into or out of a group without changing the track order;
- locked names, notes after a dash, Scope, and the number and nesting
  settings;
- the Colours menu: that Live keeps exactly the colours the device asks for,
  and that the colours and names of one pass undo as one step;
- Clips: everything about clip colours, including whether Live reports a
  Session clip dragged to another track as the clip shown in Clip View;
- Rename now, with the audio engine on or off;
- Rename clips: that Live takes the names, that one undo takes them all back,
  and the look of the two buttons and the status line beside the title;
- names containing quote characters;
- speed in a large set.

## Development

```
planner.js        naming rules: a pure function, no Live API
colors.js         Live's colour palette and the order of the Shades colours
group_therapy.js  Live API layer: reads the set, calls the planner, applies
                  the result, watches Live
patch.js          describes the Max patch and the controls
build.js          writes the three files in device/
device/           GroupTherapy.amxd, GroupTherapy.maxpat, GroupTherapy.js (generated)
test/             Node tests, with a simulated Live and a small stand-in for Max
```

```bash
npm test
```

runs everything: the planner, the Live layer against a simulated Live, and the
patch itself wired up in a stand-in for Max. It rebuilds `device/` first.

```bash
npm run build
```

rebuilds `device/` only. Edit the sources, never the files in `device/`.

The planner's contract:

```
plan(tracks, settings, previousState) -> { renames: [{ trackId, newName }], nextState }
```

`tracks` is a flat list in Live's order, `{ id, name, isFoldable, groupId }`.
Running it twice changes nothing the second time, and it returns only the
tracks whose names really change.

### What the device watches in Live

| Object | Property | Why |
| --- | --- | --- |
| `live_set` | `tracks` | A track was added, deleted or moved, or a group was made or dissolved. |
| each group track | `name` | The group was renamed. |
| each track | `group_track` | Asked for once. Live 12.4 does not allow it, so membership is polled instead. |
| each group track | `color` | Only while Colours is not Off. The group was recoloured. |
| each ordinary track | `color` | Only while Clips is on. The track's clips take the new colour. |
| each ordinary track | `arrangement_clips` | Only while Clips is on. A clip was added to the track in the Arrangement, or moved onto it. |
| `live_set view` | `detail_clip` | Only while Clips is on. The clip shown in Clip View changed: the one just selected, dropped or pasted. |

It never watches the names of ordinary tracks. Those are the only names it
writes, so its own renames cannot set off another pass. The three Clips rows
never start a pass either: they only have clips checked against the colour
their track already has. Clip names are not watched at all, and nothing but
the Rename clips button changes them.

### Seeing what it does inside Live

- Click the `report` message box in the patch to print the device's state to
  the Max Console: track and observer counts, whether membership is observed
  or polled, and how long the last pass took.
- `node build.js --trace /absolute/path/trace.jsonl` builds a device that
  appends one JSON line per event to that file: every notification from Live,
  every pass with its renames, and every change of a track name. Create the
  file empty first, and run `npm run build` afterwards to get the normal
  device back.

### Building the device by hand in Max

`build.js` writes the `.amxd` directly. If a future Live refuses that file,
make it in Max from `device/GroupTherapy.maxpat`:

1. In Live, drag a blank **Max Audio Effect** onto a track and click the Edit
   button in its title bar.
2. In Max, choose File → Open and pick `device/GroupTherapy.maxpat`.
3. In that window, leave Presentation Mode, unlock with Cmd+E, then Cmd+A and
   Cmd+C.
4. Switch to the blank device's window. Unlock it, press Cmd+A, Delete, then
   Cmd+V.
5. Double-click the `v8 GroupTherapy @embed 1` object. A window with the script
   should open. If the Max Console says it cannot find `GroupTherapy`, copy
   `device/GroupTherapy.js` next to where you save the device.
6. Choose View → Patcher Inspector and tick **Open in Presentation**.
7. Choose File → Save As, name it `GroupTherapy`, and save it in the Max Audio
   Effect folder Max offers.
