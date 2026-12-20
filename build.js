'use strict';

// Builds everything in device/ from the sources:
//
//   GroupTherapy.js      planner.js, colors.js and group_therapy.js joined into
//                        one script
//   GroupTherapy.maxpat  the patch, with that script embedded in its [v8] object
//   GroupTherapy.amxd    the same patch as a Max Audio Effect, ready for Live
//
//   node build.js      (or: npm run build)
//
// The tests fail if the files in device/ are older than their sources.
//
// For looking into what the device does inside Live there is a trace build:
//
//   node build.js --trace /absolute/path/to/trace.jsonl
//
// It builds the same three files, but the script also appends one line of
// JSON to that file for everything Live tells it, every pass it makes and
// every change of a track name. Run the normal build again afterwards.

const fs = require('node:fs');
const path = require('node:path');
const patch = require('./patch.js');

const DEVICE_DIR = path.join(__dirname, 'device');
const OUTPUT = path.join(DEVICE_DIR, 'GroupTherapy.js');

/** The extra script of the trace build: GT_TRACE appends a line to `file`. */
function tracer(file) {
  return [
    '// ===== trace build: writes what the device does to a file =====',
    `var GT_TRACE_FILE = ${JSON.stringify(file)};`,
    'function GT_TRACE(event) {',
    '    var f;',
    '    event.t = new Date().getTime();',
    '    try {',
    "        f = new File(GT_TRACE_FILE, 'write', 'TEXT');",
    "        if (!f.isopen) { post('Group Therapy: cannot open ' + GT_TRACE_FILE + '\\n'); return; }",
    '        f.position = f.eof;',
    '        f.writeline(JSON.stringify(event));',
    '        f.close();',
    '    } catch (e) {',
    "        post('Group Therapy: trace failed: ' + e + '\\n');",
    '    }',
    '}',
    '',
  ];
}

function bundle({ trace = null } = {}) {
  const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8').trimEnd();
  return [
    '// Group Therapy: the script for the [v8] object in GroupTherapy.amxd.',
    '// Built by build.js from planner.js, colors.js and group_therapy.js. Do not',
    '// edit this file: change those and run `npm run build`.',
    '',
    ...(trace ? tracer(trace) : []),
    '// ===== planner.js =====',
    read('planner.js'),
    '',
    '// ===== colors.js =====',
    read('colors.js'),
    '',
    '// ===== group_therapy.js =====',
    read('group_therapy.js'),
    '',
  ].join('\n');
}

/** Every built file: { 'GroupTherapy.js': contents, ... }. */
function outputs(options) {
  const script = bundle(options);
  return {
    'GroupTherapy.js': Buffer.from(script, 'utf8'),
    'GroupTherapy.maxpat': Buffer.from(patch.maxpat(script), 'utf8'),
    'GroupTherapy.amxd': patch.amxd(script),
  };
}

if (require.main === module) {
  const at = process.argv.indexOf('--trace');
  const trace = at === -1 ? null : process.argv[at + 1];
  if (at !== -1 && !(trace && path.isAbsolute(trace))) {
    console.error('usage: node build.js --trace /absolute/path/to/trace.jsonl');
    process.exit(1);
  }
  fs.mkdirSync(DEVICE_DIR, { recursive: true });
  for (const [name, contents] of Object.entries(outputs({ trace }))) {
    fs.writeFileSync(path.join(DEVICE_DIR, name), contents);
    console.log(`wrote device/${name} (${contents.length} bytes)`);
  }
  if (trace) console.log(`TRACE BUILD: the device will write to ${trace}. Run the normal build when done.`);
}

module.exports = { bundle, outputs, OUTPUT, DEVICE_DIR };
