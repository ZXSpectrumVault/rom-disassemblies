// node tools/build.mjs                    every ROM, and the bug lists
// node tools/build.mjs plus3-41-2.json    one ROM, and the bug lists
// Reads tools/notes/*.json and writes the .asm files, the bug lists and the viewer pages in docs.
// If sjasmplus is on the PATH, assembles each .asm and checks it against the ROM.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildListing, toAsm, hex } from './listing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.dirname(here);
const notes = path.join(here, 'notes'), docs = path.join(root, 'docs');
// Each set of ROMs has a folder, a bug list and a copyright notice. `ids` says which notes belong to it.
const sets = [
  {
    ids: /^plus3-41-/,
    dir: 'Spectrum 128K +3',
    asmName: (id) => `Spectrum+3_V4-1_ROM${id.at(-1)}.asm`,
    notice: 'The Spectrum ROMs are copyright Amstrad, who have kindly given permission to reverse engineer and publish Spectrum ROM disassemblies.',
    bugFile: 'Spectrum+3_V4-1_ROM_BugList.txt',
    bugTitle: 'SPECTRUM +3 ROM V4.1 BUG LIST',
    about: "This list is for version 4.1 of the ROMs, the one in most +2A machines. Spectrum+3_V4-0_ROM_BugList.txt is Ian Collier's list for version 4.0. Addresses differ between the two versions.",
    patches: 'A patch also changes the checksum of the ROM, so its checksum byte needs adjusting.',
    heading: (meta, i) => `ROM ${i} (${meta.rom.subtitle.toUpperCase()})`,
  },
  {
    ids: /^if1-v2$/,
    dir: 'Spectrum 48K',
    asmName: () => 'Interface-1_Edition-2.asm',
    notice: 'The Interface 1 ROM is believed to still be copyright Sinclair Research.',
    bugFile: 'Interface-1_Edition-2_BugList.txt',
    bugTitle: 'INTERFACE 1 ROM EDITION 2 BUG LIST',
    about: 'This list is for the second edition of the ROM, where PRINT PEEK 23729 shows 80 once the interface has been used. Most of the bugs are in the first edition too, at other addresses.',
    patches: 'Some of the patches use the same spare bytes, so they cannot all be fitted at once.',
    heading: () => 'INTERFACE 1',
  },
];
const setOf = (id) => sets.find((s) => s.ids.test(id));
const readNotes = (id) => JSON.parse(fs.readFileSync(path.join(notes, id + '.json'), 'utf8'));

// The ROM comes from a .rom file beside the notes or, if there is none, from the page built last time.
function readRom(meta, id) {
  const file = path.join(notes, meta.rom.file), page = path.join(docs, id + '.html');
  const rom = fs.existsSync(file) ? fs.readFileSync(file)
    : Buffer.from(fs.readFileSync(page, 'utf8').match(/<script id="rom" type="text\/plain">([A-Za-z0-9+/=]+)</)[1], 'base64');
  const sha = crypto.createHash('sha256').update(rom).digest('hex');
  if (sha !== meta.rom.sha256) throw new Error(`${meta.rom.file} is not the ROM these notes describe (sha256 ${sha})`);
  return rom;
}

const all = fs.readdirSync(notes).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
for (const id of all) if (!setOf(id)) { console.error(`tools/notes/${id}.json belongs to no set in tools/build.mjs`); process.exit(2); }
const wanted = process.argv.slice(2).map((a) => path.basename(a, '.json'));
for (const id of wanted) if (!all.includes(id)) { console.error(`no tools/notes/${id}.json. There are: ${all.join(', ')}`); process.exit(2); }
const roms = Object.fromEntries(all.map((id) => { const meta = readNotes(id); return [id, { meta, rom: readRom(meta, id) }]; }));
for (const id of wanted.length ? wanted : all) build(id);
for (const set of sets) bugList(set);

function build(self) {
  const { meta, rom } = roms[self], { dir, asmName, bugFile, notice } = setOf(self);
  // names in the other ROMs of the set, and which of their routines call this one
  const ext = {}, callers = {};
  for (const o of meta.romSet ?? []) {
    if (o.id === self || !roms[o.id]) continue;
    const m = roms[o.id].meta;
    ext[o.id] = Object.fromEntries(Object.entries(m.labels ?? {}).map(([a, n]) => [a, [n, '']]));
    for (const r of m.regions ?? []) if (r.name) ext[o.id][r.start] = [r.name, r.title ?? ''];
    for (const [a, r] of Object.entries(m.routines)) ext[o.id][a] = [r.name, r.title];
    const other = buildListing(roms[o.id].rom, m);
    const heads = other.rows.filter((r) => r.routine);
    for (const r of other.extRefs.filter((x) => x.rom === self)) {
      const off = other.toOff(r.from), h = heads.findLast((x) => x.off <= off);
      (callers[hex(r.addr)] ??= []).push([o.id, hex(r.from), h?.label ?? '']);
    }
  }
  const listing = buildListing(rom, meta, ext);
  for (const w of listing.warnings) console.log('warning', w);

  const asm = path.join(root, dir, asmName(self));
  const head = [notice, '', `Bugs are marked "Bug", and are described in ${bugFile}.`].flatMap((p) => wrap(p, 86)).map((l) => ('; ' + l).trimEnd()).join('\n');
  fs.writeFileSync(asm, `${head}\n\n` + toAsm(rom, meta, listing).replace(`from ${self}.json`, `from tools/notes/${self}.json`)
    .replace(/^(; Assemble with: sjasmplus --raw=out\.rom) .*$/m, `$1 "${asmName(self)}"`));

  // --- viewer: one file, no network, works from file://
  const strip = (f) => fs.readFileSync(path.join(here, f), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const shown = { ...meta, rom: { ...meta.rom, desc: [...(meta.rom.desc ?? []), notice] } };
  const fill = {
    TITLE: meta.rom.title,
    ROM: rom.toString('base64'),
    META: JSON.stringify(shown).replace(/</g, '\\u003c'),
    EXT: JSON.stringify({ names: ext, callers }).replace(/</g, '\\u003c'),
    LISTING_JS: strip('z80.mjs') + '\n' + strip('listing.mjs'),
  };
  const html = fs.readFileSync(path.join(here, 'viewer.html'), 'utf8');
  fs.writeFileSync(path.join(docs, self + '.html'), html.replace(/\/\*\{(\w+)\}\*\/|\{\{(\w+)\}\}/g, (m, a, b) => fill[a ?? b] ?? m));

  // --- round trip
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'romasm-')), out = path.join(tmp, 'out.rom');
  const r = spawnSync('sjasmplus', ['--nologo', `--raw=${out}`, asm], { encoding: 'utf8', cwd: tmp });
  if (r.error) console.log(`${asmName(self)}: written. sjasmplus not found, so it was not checked`);
  else {
    const built = fs.existsSync(out) ? fs.readFileSync(out) : Buffer.alloc(0);
    const same = r.status === 0 && built.equals(rom);
    if (!same) { console.log((r.stdout + r.stderr).split('\n').slice(0, 25).join('\n')); process.exitCode = 1; }
    console.log(`${asmName(self)}: ${same ? 'assembles to an identical ROM' : 'MISMATCH'}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

function wrap(text, width) {
  const lines = []; let cur = '';
  for (const w of text.split(/\s+/)) { if (cur && (cur + ' ' + w).length > width) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; }
  return [...lines, cur];
}

// --- the bug list, in the style of the others here
function bugList({ ids, dir, bugFile, bugTitle, about, patches, heading }) {
  const out = [], metas = all.filter((id) => ids.test(id)).map((id) => roms[id].meta), bugs = metas.flatMap((m) => m.bugs);
  const para = (t) => out.push(...wrap(t, 108), '');
  const field = (name, t) => wrap(t, 95).forEach((l, i) => out.push((i ? ' '.repeat(13) : `${name}:`.padEnd(13)) + l));
  const status = (b) => b.prior?.status ?? 'none';
  const n = (s) => bugs.filter((b) => status(b) === s).length;
  const title = `*** ${bugTitle} ***`;
  out.push('*'.repeat(title.length), title, '*'.repeat(title.length));
  para(about);
  para('It is made by tools/build.mjs from the notes in tools/notes. Edit those, not this file.');
  para(`Of the ${bugs.length} bugs, ${n('published')} had been published before, ${n('partly')} were partly known, and no earlier report was found of ${n('none')}. "No earlier report found" means only that the sources at the end do not have it. Somebody may still have known of it. If you know of an earlier report, please open an issue.`);
  para(`${bugs.filter((b) => b.tested).length} of the bugs were reproduced by running the ROMs in an emulator. Any marked "Tested: No" come only from reading the code. None has been checked on a real machine. ${patches}`);
  metas.forEach((m, i) => {
    const h = heading(m, i);
    out.push('', '-'.repeat(h.length), h, '-'.repeat(h.length), '');
    const sev = { high: 0, medium: 1, low: 2 };
    for (const b of [...m.bugs].sort((x, y) => sev[x.severity] - sev[y.severity])) {
      field('Symptom', b.title + '.');
      field('Location', b.at.map((a) => '$' + a).join(', '));
      field('Severity', { high: 'High', medium: 'Medium', low: 'Low' }[b.severity]);
      field('Reported by', status(b) === 'none' ? 'No earlier report found' : b.prior.by + (b.prior.status === 'partly' ? ' (in part)' : ''));
      if (b.prior?.text) field('Notes', b.prior.text);
      field('Description', b.problem);
      field('Effect', b.effect);
      if (b.fix) field('Fix', b.fix);
      if (b.patch) field('Patch', b.patch.map((p) => `$${p.addr}: ${p.bytes}`).join('; ') + '.');
      field('Tested', b.tested ? 'In an emulator' : 'No');
      out.push('');
    }
  });
  out.push('', '-------', 'SOURCES', '-------', '');
  for (const s of Object.values(metas[0].bugSources)) out.push(s.title, ...(s.url ? ['  ' + s.url] : []));
  fs.writeFileSync(path.join(root, dir, bugFile), out.join('\n') + '\n');
  console.log(`${bugFile}: ${bugs.length} bugs`);
}
