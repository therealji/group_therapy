'use strict';

// The Group Therapy device, described here and turned into Max's patcher JSON.
// build.js writes it out as device/GroupTherapy.maxpat (to open in Max) and
// device/GroupTherapy.amxd (to drop into Live).
//
// The script is embedded in the [v8] object (@embed 1), so the device is a
// single file with nothing else to keep beside it.
//
// To change the device: edit the tables below and run `npm run build`. Edits
// made in Max to the generated files are lost at the next build.

const DEVICE_WIDTH = 316;
const DEVICE_HEIGHT = 169;   // fixed by Live

// The controls. `items` are the choices, in the order group_therapy.js expects:
// each control sends the position of the chosen item, counting from 0.
// `at` is [x, y, width, height] in the device view; `label` sits beside it.
const CONTROLS = [
  {
    name: 'mode', kind: 'live.tab', long: 'Mode', items: ['Smart', 'All'], initial: 0,
    at: [6, 26, 148, 18],
    info: 'Smart renames only tracks that still have a Live default name or a name this device gave them. All renames every track inside a group.',
  },
  {
    name: 'auto', kind: 'live.toggle', long: 'Auto Update', initial: 1,
    at: [164, 28, 14, 14], label: ['Auto-update', [182, 26, 66, 18]],
    info: 'Rename by itself whenever tracks or groups change. When off, use Rename now.',
  },
  {
    name: 'clips', kind: 'live.toggle', long: 'Clip Colours', initial: 1,
    at: [252, 28, 14, 14], label: ['Clips', [270, 26, 40, 18]],
    info: 'Give every clip the colour of its track, and keep it that way when the track\'s colour changes.',
  },
  {
    name: 'nested', kind: 'live.menu', long: 'Nested Groups', items: ['Inner', 'Full path'], initial: 0,
    at: [66, 48, 88, 18], label: ['Nested', [6, 48, 58, 18]],
    info: 'For a group inside a group. Inner: Kick 1. Full path: Drums Kick 1.',
  },
  {
    name: 'separator', kind: 'live.menu', long: 'Path Separator', items: ['A B', 'A/B', 'A-B'], initial: 0,
    at: [224, 48, 86, 18], label: ['Separator', [164, 48, 58, 18]],
    info: 'What goes between group names in Full path style.',
  },
  {
    name: 'padding', kind: 'live.menu', long: 'Number Padding', items: ['1 2 3', '01 if 10+', '01 02 03'], initial: 0,
    at: [66, 70, 88, 18], label: ['Numbers', [6, 70, 58, 18]],
    info: 'Plain numbers, two digits once a group has ten tracks, or always two digits.',
  },
  {
    name: 'start', kind: 'live.tab', long: 'First Number', items: ['From 0', 'From 1'], initial: 1,
    at: [224, 70, 86, 18], label: ['Start', [164, 70, 58, 18]],
    info: 'The number given to the first track in each group.',
  },
  {
    name: 'single', kind: 'live.menu', long: 'Lone Track', items: ['Kick 1', 'Kick'], initial: 0,
    at: [66, 92, 88, 18], label: ['Lone track', [6, 92, 58, 18]],
    info: 'The name for a track that is alone in its group: numbered, or just the group name.',
  },
  {
    name: 'lock', kind: 'live.menu', long: 'Lock Marker',
    items: ['Ends in *', 'Ends in !', 'Ends in ~', 'Ends in +', 'No lock'], initial: 0,
    at: [224, 92, 86, 18], label: ['Lock', [164, 92, 58, 18]],
    info: 'A track whose name ends with this character is never renamed. On a group, it protects the tracks directly inside it.',
  },
  {
    name: 'scope', kind: 'live.menu', long: 'Scope', items: ['All groups', 'This group'], initial: 0,
    at: [66, 114, 88, 18], label: ['Scope', [6, 114, 58, 18]],
    info: 'All groups in the set, or only the group that the track holding this device belongs to.',
  },
  {
    name: 'color', kind: 'live.menu', long: 'Track Colours', items: ['Off', 'As group', 'Shades'], initial: 2,
    at: [224, 114, 86, 18], label: ['Colours', [164, 114, 58, 18]],
    info: 'Off leaves track colours alone. As group gives each track its group\'s colour. Shades gives the tracks of a group the other shades of its colour, then the colours that follow it round the colour wheel.',
  },
];

// The buttons. Each sends its `message` to the script when pressed.
const BUTTONS = [
  {
    name: 'rename', long: 'Rename Now', text: 'Rename now', message: 'rename',
    at: [6, 142, 148, 20],
    info: 'Run one rename pass now, whether Auto-update is on or off.',
  },
  {
    name: 'renameclips', long: 'Rename Clips', text: 'Rename clips', message: 'renameclips',
    at: [162, 142, 148, 20],
    info: 'Give every clip on a track inside a group the name of its track. Only this button renames clips; one undo takes it back.',
  },
];
const BUTTON = BUTTONS[0];
const TITLE = { text: 'Group Therapy', at: [6, 4, 148, 18] };
const STATUS = { name: 'status', text: 'Starting', at: [164, 4, 146, 18] };

function describe(script) {
  const boxes = [];
  const lines = [];
  let count = 0;

  const add = (box) => {
    const id = `obj-${++count}`;
    boxes.push({ box: { id, ...box } });
    return id;
  };
  const wire = (source, outlet, destination, inlet = 0) => {
    lines.push({ patchline: { source: [source, outlet], destination: [destination, inlet] } });
  };
  const widthOf = (text) => Math.max(40, Math.round(text.length * 5.9) + 16);
  const object = (text, x, y, numinlets, outlettype, extra = {}) => add({
    maxclass: 'newobj', text, numinlets, numoutlets: outlettype.length, outlettype,
    patching_rect: [x, y, widthOf(text), 20], ...extra,
  });
  const note = (text, x, y, width = 240, rows = 1) => add({
    maxclass: 'comment', text, numinlets: 1, numoutlets: 0, patching_rect: [x, y, width, 6 + 14 * rows],
  });
  const shown = (rect) => ({ presentation: 1, presentation_rect: rect });
  const parameter = (control, valueof) => ({
    parameter_enable: 1,
    varname: `gt_${control.name}`,
    annotation: control.info,
    annotation_name: control.long,
    saved_attribute_attributes: {
      valueof: {
        parameter_longname: control.long,
        parameter_shortname: control.long,
        parameter_type: 2,          // a list of choices
        parameter_modmode: 0,
        ...valueof,
      },
    },
  });

  // ---- the script and what feeds it ------------------------------------

  const columnX = (i) => 20 + i * 112;
  const scriptY = 300;

  note('Group Therapy. Generated by patch.js: edit that and run `npm run build`; changes made here are lost at the next build.', 20, 12, 620);

  const thisDevice = object('live.thisdevice', 20, 44, 1, ['bang', 'int', 'int']);
  const onLoad = object('t b b', 20, 80, 1, ['bang', 'bang']);
  note('When the device has loaded: first (right) ask the tabs and menus for their current values, then (left) start the script.', 70, 80, 600);
  wire(thisDevice, 0, onLoad, 0);

  const v8 = object('v8 GroupTherapy @embed 1', 20, scriptY, 1, [''], {
    filename: 'GroupTherapy.js',
    saved_object_attributes: { parameter_enable: 0 },
    textfile: { text: script, filename: 'GroupTherapy.js', flags: 1, embed: 1, autowatch: 1 },
  });
  note('The whole script lives inside this object (double-click to read it). It is built from planner.js, colors.js and group_therapy.js.', 200, scriptY, 600);
  wire(onLoad, 0, v8, 0);

  CONTROLS.forEach((control, i) => {
    const x = columnX(i);
    const common = { patching_rect: [x, 160, Math.min(control.at[2], 100), control.at[3]], ...shown(control.at) };
    let box;
    if (control.kind === 'live.toggle') {
      box = add({
        maxclass: 'live.toggle', numinlets: 1, numoutlets: 1, outlettype: [''], ...common,
        ...parameter(control, {
          parameter_enum: ['off', 'on'], parameter_mmax: 1,
          parameter_initial_enable: 1, parameter_initial: [control.initial],
          parameter_invisible: 1,   // saved with the set, not automated
        }),
      });
    } else {
      box = add({
        maxclass: control.kind, numinlets: 1, numoutlets: 3, outlettype: ['', '', 'float'], ...common,
        ...(control.kind === 'live.tab' ? { multiline: 0, num_lines_patching: 1, num_lines_presentation: 1 } : {}),
        ...parameter(control, {
          parameter_enum: control.items, parameter_mmax: control.items.length - 1,
          parameter_initial_enable: 1, parameter_initial: [control.initial],
          parameter_unitstyle: 9,
          parameter_invisible: 1,
        }),
      });
      // A bang makes a tab or menu send its current item. Toggles are left
      // out on purpose: a bang would flip them. The script reads those itself.
      wire(onLoad, 1, box, 0);
    }
    note(control.long, x, 138, 104);
    const prepend = object(`prepend setting ${control.name}`, x, 210, 1, ['']);
    wire(box, 0, prepend, 0);
    wire(prepend, 0, v8, 0);
    if (control.label) {
      add({
        maxclass: 'live.comment', text: control.label[0], numinlets: 1, numoutlets: 0, textjustification: 0,
        patching_rect: [x, 116, 100, 18], ...shown(control.label[1]),
      });
    }
  });

  BUTTONS.forEach((item, i) => {
    const x = columnX(CONTROLS.length + i);
    const button = add({
      maxclass: 'live.text', mode: 0, text: item.text, texton: item.text,
      numinlets: 1, numoutlets: 2, outlettype: ['', ''],
      patching_rect: [x, 160, 100, 20], ...shown(item.at),
      ...parameter(item, {
        parameter_enum: ['off', 'on'], parameter_mmax: 1,
        parameter_invisible: 2,     // a button: neither saved nor automated
      }),
    });
    note(item.long, x, 138, 104);
    const message = object(`t ${item.message}`, x, 210, 1, ['']);
    wire(button, 0, message, 0);
    wire(message, 0, v8, 0);
  });

  const afterButtons = columnX(CONTROLS.length + BUTTONS.length);
  const report = add({
    maxclass: 'message', text: 'report', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [afterButtons, 210, 50, 20],
  });
  note('Click to print what the script is doing to the Max Console.', afterButtons, 160, 110, 3);
  wire(report, 0, v8, 0);

  // ---- what the script sends back --------------------------------------

  const setStatus = object('prepend set', 20, scriptY + 40, 1, ['']);
  const status = add({
    maxclass: 'live.comment', text: STATUS.text, numinlets: 1, numoutlets: 0, textjustification: 2,
    varname: `gt_${STATUS.name}`,
    patching_rect: [20, scriptY + 76, 146, 18], ...shown(STATUS.at),
  });
  wire(v8, 0, setStatus, 0);
  wire(setStatus, 0, status, 0);

  add({
    maxclass: 'live.comment', text: TITLE.text, numinlets: 1, numoutlets: 0, textjustification: 0, fontface: 1,
    patching_rect: [200, scriptY + 76, 148, 18], ...shown(TITLE.at),
  });

  // ---- audio passes straight through -----------------------------------

  const audioX = afterButtons;
  const audioIn = object('plugin~', audioX, 44, 2, ['signal', 'signal']);
  const audioOut = object('plugout~', audioX, 80, 2, ['signal', 'signal']);
  note('Audio in to audio out, untouched.', audioX + 70, 62, 110, 2);
  wire(audioIn, 0, audioOut, 0);
  wire(audioIn, 1, audioOut, 1);

  // Max saves a table of the device's parameters beside the boxes:
  // box id -> [long name, short name, 0].
  const parameters = {};
  for (const { box } of boxes) {
    const saved = box.saved_attribute_attributes && box.saved_attribute_attributes.valueof;
    if (box.parameter_enable === 1 && saved) {
      parameters[box.id] = [saved.parameter_longname, saved.parameter_shortname, 0];
    }
  }

  return { boxes, lines, parameters };
}

// The patcher settings Live's own blank "Max Audio Effect" is saved with,
// plus: open in presentation mode, which is the device view.
function patcher(script) {
  const { boxes, lines, parameters } = describe(script);
  return {
    fileversion: 1,
    appversion: { major: 9, minor: 0, revision: 0, architecture: 'x64', modernui: 1 },
    classnamespace: 'box',
    rect: [60.0, 100.0, 1400.0, 480.0],
    openrect: [0.0, 0.0, 0.0, DEVICE_HEIGHT],
    bglocked: 0,
    openinpresentation: 1,
    default_fontsize: 10.0,
    default_fontface: 0,
    default_fontname: 'Arial Bold',
    gridonopen: 1,
    gridsize: [8.0, 8.0],
    gridsnaponopen: 1,
    objectsnaponopen: 1,
    statusbarvisible: 2,
    toolbarvisible: 1,
    lefttoolbarpinned: 0,
    toptoolbarpinned: 0,
    righttoolbarpinned: 0,
    bottomtoolbarpinned: 0,
    toolbars_unpinned_last_save: 0,
    tallnewobj: 0,
    boxanimatetime: 500,
    enablehscroll: 1,
    enablevscroll: 1,
    devicewidth: DEVICE_WIDTH,
    description: 'Names tracks after the group they are in.',
    digest: '',
    tags: '',
    style: '',
    subpatcher_template: '',
    boxes,
    lines,
    parameters,
    dependency_cache: [],
  };
}

/** The text of device/GroupTherapy.maxpat. */
function maxpat(script) {
  return `${JSON.stringify({ patcher: { ...patcher(script), autosave: 0 } }, null, '\t')}\n`;
}

/**
 * The bytes of device/GroupTherapy.amxd: the same patcher inside the container
 * Live uses for an unfrozen Max Audio Effect (checked against the blank device
 * that ships with Live): "ampf", 4, "aaaa", "meta", 4, 0, "ptch", length,
 * then the patcher JSON and a closing zero byte.
 */
function amxd(script) {
  const AUDIO_EFFECT = 'aaaa';
  const document = {
    patcher: {
      ...patcher(script),
      latency: 0,
      project: {
        version: 1,
        creationdate: 3590052493,
        modificationdate: 3590052493,
        viewrect: [0.0, 0.0, 300.0, 500.0],
        autoorganize: 1,
        hideprojectwindow: 1,
        showdependencies: 1,
        autolocalize: 0,
        contents: { patchers: {} },
        layout: {},
        searchpath: {},
        detailsvisible: 0,
        amxdtype: Buffer.from(AUDIO_EFFECT).readUInt32BE(0),
        readonly: 0,
        devpathtype: 0,
        devpath: '.',
        sortmode: 0,
        viewmode: 0,
      },
      autosave: 0,
    },
  };
  const body = Buffer.concat([Buffer.from(`${JSON.stringify(document, null, '\t')}\n`, 'utf8'), Buffer.from([0])]);
  const u32 = (value) => {
    const out = Buffer.alloc(4);
    out.writeUInt32LE(value, 0);
    return out;
  };
  return Buffer.concat([
    Buffer.from('ampf'), u32(4), Buffer.from(AUDIO_EFFECT),
    Buffer.from('meta'), u32(4), u32(0),
    Buffer.from('ptch'), u32(body.length), body,
  ]);
}

module.exports = { maxpat, amxd, patcher, CONTROLS, BUTTONS, BUTTON, STATUS, TITLE, DEVICE_WIDTH, DEVICE_HEIGHT };
