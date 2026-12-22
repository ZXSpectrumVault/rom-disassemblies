// Turns a ROM image plus its annotation file into a list of rows. Used unchanged by
// tools/build.mjs (to write the .asm) and by the HTML viewer (to draw the page).
import { decode } from './z80.mjs';

export const hex = (n, w = 4) => n.toString(16).toUpperCase().padStart(w, '0');
export const num = (n) => {
  if (n < 10) return String(n);
  const h = hex(n, n > 255 ? 4 : 2);
  return (/^[A-F]/.test(h) ? '0' : '') + h + 'h';
};
const A = (s) => parseInt(s, 16);
const word = (m, o) => m[o] | (m[o + 1] << 8);

// The calculator in ROM 3 is driven by bytes placed after RST 28h. These are its operations.
export const CALC = `JUMP_TRUE EXCHANGE DELETE SUBTRACT MULTIPLY DIVISION TO_POWER OR NO_AND_NO NO_L_EQL NO_GR_EQL NOS_NEQL
  NO_GRTR NO_LESS NOS_EQL ADDITION STR_AND_NO STR_L_EQL STR_GR_EQL STRS_NEQL STR_GRTR STR_LESS STRS_EQL STRS_ADD VAL_S USR_S
  READ_IN NEGATE CODE VAL LEN SIN COS TAN ASN ACS ATN LN EXP INT SQR SGN ABS PEEK IN USR_NO STR_S CHR_S NOT DUPLICATE
  N_MOD_M JUMP STK_DATA DEC_JR_NZ LESS_0 GREATER_0 END_CALC GET_ARGT TRUNCATE FP_CALC_2 E_TO_FP RE_STACK`.trim().split(/\s+/);
const CALC_SETS = { 0x80: ['SERIES', 0x1f], 0xa0: ['STK', 0x1f], 0xc0: ['ST_MEM', 0x1f], 0xe0: ['GET_MEM', 0x1f] };
const CALC_CONST = ['0', '1', '0.5', 'PI/2', '10'];
// A packed number: exponent and length in the first byte, then one to four bytes of mantissa.
export const packedNumber = (rom, o) => {
  const short = rom[o] & 0x3f, head = short ? 1 : 2, exp = (short || rom[o + 1]) + 0x50 & 0xff, n = (rom[o] >> 6) + 1;
  const m = [0, 1, 2, 3].map((i) => (i < n ? rom[o + head + i] : 0));
  const len = head + n;
  if (!exp) return { len, value: m[0] === 0 || m[0] === 0xff ? (m[1] | m[2] << 8) - (m[0] ? 65536 : 0) : 0 };
  const frac = ((m[0] | 0x80) * 2 ** 24 + m[1] * 65536 + m[2] * 256 + m[3]) / 2 ** 32;
  return { len, value: (m[0] & 0x80 ? -1 : 1) * frac * 2 ** (exp - 128) };
};

// `ext` holds the names in the other ROMs of the set: { 'plus3-41-3': { '0D6E': ['CLS_LOWER', 'title'] } }
export function buildListing(rom, meta, ext = {}) {
  const warnings = [];
  const warn = (addr, msg) => warnings.push(`${hex(addr)}: ${msg}`);

  // --- relocated blocks: everything is keyed by run-time address, bytes by ROM offset
  const relocs = (meta.relocations ?? []).map((r) => ({ from: A(r.start), to: A(r.end), org: A(r.org) }));
  const relocAt = (off) => relocs.find((r) => off >= r.from && off <= r.to);
  const toRun = (off) => { const r = relocAt(off); return r ? off - r.from + r.org : off; };
  const toOff = (run) => {
    for (const r of relocs) if (run >= r.org && run <= r.org + r.to - r.from) return run - r.org + r.from;
    return run < rom.length ? run : null;
  };

  // --- names
  const names = new Map();   // address -> {name, kind}
  const byName = new Map();
  const addName = (addr, name, kind) => {
    if (!name) return;
    if (byName.has(name)) warn(addr, `duplicate name ${name}`);
    if (names.has(addr)) warn(addr, `two names, ${names.get(addr).name} and ${name}`);
    names.set(addr, { name, kind }); byName.set(name, addr);
  };
  const regions = (meta.regions ?? []).map((r) => ({ ...r, start: A(r.start), end: A(r.end) }));
  for (const [a, r] of Object.entries(meta.routines)) addName(A(a), r.name, 'routine');
  for (const [a, n] of Object.entries(meta.labels ?? {})) addName(A(a), n, 'label');
  for (const r of regions) addName(r.start, r.name, 'data');

  const symbols = Object.entries(meta.symbols ?? {})
    .map(([a, s]) => ({ addr: A(a), size: 1, ...s })).sort((x, y) => x.addr - y.addr);
  for (const s of symbols) { if (byName.has(s.name)) warn(s.addr, `duplicate name ${s.name}`); byName.set(s.name, s.addr); }
  const symbolAt = (a) => {
    let best = null;
    for (const s of symbols) if (a >= s.addr && a < s.addr + s.size && (!best || s.size <= best.size)) best = s;
    return best;
  };

  const structs = meta.structs ?? {};
  const fields = {};
  for (const [name, st] of Object.entries(structs)) {
    fields[name] = Object.entries(st.fields).map(([o, f]) => ({ off: A(o), size: 1, ...f }))
      .sort((x, y) => x.off - y.off); // JS puts keys like "10" before "00"
  }
  const fieldAt = (name, off) => fields[name]?.find((f) => off >= f.off && off < f.off + f.size);
  const indexRules = (meta.indexRegs ?? []).map((r) => ({ ...r, start: A(r.start), end: A(r.end) }));

  const operands = meta.operands ?? {};
  const errorNames = meta.errorNames ?? {};
  const calcStarts = new Set((meta.calcAt ?? []).map(A));
  const extUsed = new Map(); // name -> {addr, title, space}, for the EQUs in the .asm
  const extRefs = [];        // {rom, addr, from}: calls into other ROMs
  const inline = Object.fromEntries(Object.entries(meta.inlineCalls ?? {}).map(([k, v]) => [A(k), v]));
  const literalBelow = A(meta.literalBelow ?? '0');

  // --- operand formatting: returns tokens {s} or {s, ref, kind}
  const xrefs = new Map();   // target -> [{from, type}]
  const addRef = (target, from, type) => {
    if (!xrefs.has(target)) xrefs.set(target, []);
    const l = xrefs.get(target);
    if (!l.some((x) => x.from === from && x.type === type)) l.push({ from, type });
  };
  const nameFor = (v, code) => {
    const n = names.get(v);
    if (n) return { s: n.name, ref: v, kind: n.kind };
    if (toOff(v) !== null) {
      const reg = regions.find((r) => r.name && v > r.start && v <= r.end);
      if (reg && !code) return { s: `${reg.name}+${num(v - reg.start)}`, ref: reg.start, kind: 'data' };
    }
    const s = symbolAt(v);
    if (s) return { s: s.addr === v ? s.name : `${s.name}+${num(v - s.addr)}`, ref: s.addr, kind: s.kind === 'port' ? 'port' : 'ram' };
    return null;
  };
  const operand = (a, addr, last) => {
    const over = last ? operands[hex(addr)] : null;
    if (over && a.kind !== 'disp') {
      const base = over.match(/[A-Z_][A-Z0-9_]*/)?.[0];
      const t = byName.get(base);
      if (!base) return { s: over };
      return { s: over, ref: t, kind: t === undefined ? 'field' : (names.get(t)?.kind ?? 'ram') };
    }
    if (a.kind === 'addr' || a.kind === 'rel') return nameFor(a.value, a.kind === 'rel') ?? { s: num(a.value) };
    if (a.kind === 'word') return (a.value >= literalBelow && nameFor(a.value)) || { s: num(a.value) };
    return { s: num(a.value) };
  };

  // --- walk the image
  const rows = [];
  // Some byte sequences are odd encodings that an assembler would write differently
  // (usually data that is not marked as such yet). Those are shown as plain bytes.
  const ED_ODD = new Set([0x4c, 0x54, 0x5c, 0x64, 0x6c, 0x74, 0x7c, 0x55, 0x5d, 0x65, 0x6d, 0x75, 0x7d, 0x4e, 0x66, 0x6e, 0x76, 0x7e, 0x77, 0x7f, 0x63, 0x6b]);
  const odd = (off, d) => {
    const [a, b, , c] = rom.subarray(off, off + 4);
    if (d.text === 'NONI' || d.text === 'DB_ED' || off + d.len > rom.length) return true;
    if (a === 0xed) return ED_ODD.has(b);
    if (a !== 0xdd && a !== 0xfd) return false;
    return b === 0xcb ? (c & 7) !== 6 : !/I[XY]/.test(d.text);
  };
  const decodeAt = (off) => {
    const run = toRun(off), d = decode(rom, off, run - off);
    if (!odd(off, d)) return { run, d };
    const len = Math.min(d.len, rom.length - off);
    return { run, d: { len, flow: 'next', target: null, args: [], text: 'DB ' + [...rom.subarray(off, off + len)].map(num).join(',') } };
  };
  const regionByOff = new Map(regions.map((r) => [toOff(r.start), { ...r, offEnd: toOff(r.end) }]));

  const dataRows = (r, off0) => {
    const base = r.start;
    const push = (off, len, toks, extra) => rows.push({
      addr: base + (off - off0), off, len, kind: 'data', type: r.type, toks, ...extra });
    const total = r.end - r.start + 1;
    const slice = (o, n) => rom.subarray(o, o + n);
    if (r.type === 'fill') {
      const v = rom[off0];
      if (!slice(off0, total).every((b) => b === v)) warn(base, 'fill region is not uniform');
      push(off0, total, [{ s: 'DS ' }, { s: `${num(total)},${num(v)}` }], { fill: true });
      return;
    }
    if (r.type === 'words') {
      if (r.literal) { // numbers, not addresses
        for (let i = 0, n = 2 * (r.width ?? 1); i < total; i += n) push(off0 + i, n, [{ s: 'DW ' }, { s: Array.from({ length: n / 2 }, (_, k) => num(word(rom, off0 + i + 2 * k))).join(',') }]);
        return;
      }
      for (let i = 0; i < total; i += 2) {
        const v = word(rom, off0 + i), n = nameFor(v);
        if (n?.ref !== undefined) addRef(n.ref, base + i, 'data');
        push(off0 + i, 2, [{ s: 'DW ' }, n ?? { s: num(v) }]);
      }
      return;
    }
    // text: runs of ASCII in quotes, everything else as numbers.
    // ztext ends a line after 0; msg after FFh; hitext after a character with bit 7 set;
    // text and bytes wrap by length.
    const endOf = { ztext: 0, msg: 0xff }[r.type];
    let i = 0;
    while (i < total) {
      let n = 0;
      if (r.type === 'hitext') {
        while (i + n < total && rom[off0 + i + n] < 0x80) n++;
        n = Math.min(n + 1, total - i);
      } else if (endOf !== undefined) {
        while (i + n < total && rom[off0 + i + n] !== endOf) n++;
        n = Math.min(n + 1, total - i);
      } else n = Math.min(r.type === 'text' ? 32 : r.width ?? 8, total - i);
      const toks = [{ s: 'DB ' }];
      let run = '';
      const flush = () => { if (run) { toks.push({ s: (toks.length > 1 ? ',' : '') + `"${run}"`, kind: 'str' }); run = ''; } };
      for (const b of slice(off0 + i, n)) {
        const low = b - 0x80;
        if (r.type === 'hitext' && low >= 32 && low < 127 && low !== 34 && low !== 92) { flush(); toks.push({ s: (toks.length > 1 ? ',' : '') + `"${String.fromCharCode(low)}"+80h`, kind: 'str' }); }
        else if (r.type !== 'bytes' && b >= 32 && b < 127 && b !== 34 && b !== 92) run += String.fromCharCode(b);
        else { flush(); toks.push({ s: (toks.length > 1 ? ',' : '') + num(b) }); }
      }
      flush();
      push(off0 + i, n, toks, r.show ? { show: r.show } : undefined);
      i += n;
    }
  };

  // the address after a call into another ROM; addresses in RAM use this file's own symbols
  const extName = (inl, v, run) => {
    if (v >= 0x4000) { const n = nameFor(v); if (n) { addRef(n.ref, run, 'call'); return n; } }
    if (inl.rom) extRefs.push({ rom: inl.rom, addr: v, from: run });
    const own = inl.names?.[hex(v)], far = ext[inl.rom]?.[hex(v)];
    const name = own?.name ?? (far && `${inl.prefix ?? ''}${far[0]}`);
    if (!name) { warn(run, `no name for ${inl.space} routine ${hex(v)}`); return { s: num(v), kind: 'ext', far: inl.rom && `${inl.rom}.html#${hex(v)}`, title: `${inl.space} ${hex(v)}h` }; }
    extUsed.set(name, { addr: v, title: own?.desc ?? far[1] ?? '', space: inl.space });
    return { s: name, kind: 'ext', far: far && `${inl.rom}.html#${hex(v)}`, title: `${inl.space} ${hex(v)}h: ${own?.desc ?? far[1] ?? ''}` };
  };

  // calculator bytes, one operation to a line, up to and including END_CALC
  const calcRows = (o) => {
    for (;;) {
      const b = rom[o], run = toRun(o), set = CALC_SETS[b & 0xe0], push = (len, toks, x) => { rows.push({ addr: toRun(o), off: o, len, kind: 'calc', toks, ...x }); o += len; };
      if (set && b >= 0x80) {
        const n = b & set[1];
        push(1, [{ s: 'DB ' }, { s: `CALC_${set[0]}+${num(n)}`, kind: 'calc' }], { auto: set[0] === 'STK' ? `push ${CALC_CONST[n]}` : set[0] === 'SERIES' ? `${n} terms follow` : null });
        if (set[0] === 'SERIES') for (let i = 0; i < n; i++) { const p = packedNumber(rom, o); push(p.len, [{ s: 'DB ' + [...rom.subarray(o, o + p.len)].map(num).join(',') }], { auto: String(+p.value.toPrecision(10)) }); }
      } else if (b === 0x34) {
        const p = packedNumber(rom, o + 1);
        push(p.len + 1, [{ s: 'DB ' }, { s: 'CALC_STK_DATA', kind: 'calc' }, { s: ',' + [...rom.subarray(o + 1, o + 1 + p.len)].map(num).join(',') }], { auto: `push ${+p.value.toPrecision(10)}` });
      } else if (b === 0 || b === 0x33 || b === 0x35) {
        const t = run + 1 + (rom[o + 1] << 24 >> 24), n = nameFor(t, true);
        addRef(t, run, 'jump');
        push(2, [{ s: 'DB ' }, { s: `CALC_${CALC[b]}`, kind: 'calc' }, { s: ',' }, n ?? { s: num(t) }, { s: '-$-1' }], { target: t });
        if (b === 0x33) return o; // nothing falls through an unconditional jump
      } else {
        if (!CALC[b]) warn(run, `unknown calculator operation ${hex(b, 2)}`);
        push(1, [{ s: 'DB ' }, CALC[b] ? { s: `CALC_${CALC[b]}`, kind: 'calc' } : { s: num(b) }]);
        if (b === 0x38 || !CALC[b]) return o;
      }
    }
  };

  let off = 0;
  while (off < rom.length) {
    const reg = regionByOff.get(off);
    if (reg) { dataRows(reg, off); off = reg.offEnd + 1; continue; }
    if (calcStarts.has(toRun(off))) { off = calcRows(off); continue; }
    const { run, d } = decodeAt(off);
    const row = { addr: run, off, len: d.len, kind: 'code', flow: d.flow, toks: [] };
    const immediates = d.args.filter((a) => a.kind !== 'disp').length;
    let seen = 0;
    for (const part of d.text.split(/(\{\d\})/)) {
      const m = part.match(/^\{(\d)\}$/);
      if (!m) { if (part) row.toks.push({ s: part }); continue; }
      const a = d.args[+m[1]];
      if (a.kind === 'disp') {
        const rule = indexRules.find((r) => run >= r.start && run <= r.end && d.text.includes(r.reg));
        const f = rule && fieldAt(rule.struct, a.value);
        if (f && !d.text.includes('-{')) {
          row.toks.push({ s: `${rule.struct}_${f.name}${a.value > f.off ? '+' + (a.value - f.off) : ''}`, kind: 'field', struct: rule.struct });
        } else row.toks.push({ s: num(a.value) });
        continue;
      }
      // an RST lands in whichever ROM is paged in at the time, so it is never a link
      // unless the notes say this code only runs with its own ROM in place
      const t = d.flow === 'rst' ? { s: num(a.value), ...(meta.rstLinks && names.has(a.value) ? { ref: a.value, kind: 'routine' } : {}) } : operand(a, run, ++seen === immediates);
      if (t.kind === 'field') t.struct = t.s.split('_')[0];
      row.toks.push(t);
      if (t.ref !== undefined) {
        const type = d.target !== null && a.value === d.target
          ? (d.flow === 'call' || d.flow === 'ccall' ? 'call' : 'jump')
          : a.kind === 'addr' ? (/^LD \(/.test(d.text) ? 'write' : 'read') : 'address';
        addRef(t.ref, run, type);
      }
    }
    if (d.target !== null && d.flow !== 'rst') row.target = d.target;
    rows.push(row);
    off += d.len;
    const inl = (d.flow === 'call' || d.flow === 'rst') && inline[d.target];
    if (inl?.type === 'calc') { off = calcRows(off); continue; }
    if (inl?.type === 'error') {
      const v = rom[off], n = errorNames[hex(v, 2)];
      if (!n) warn(run, `no name for error code ${hex(v, 2)}`);
      rows.push({ addr: run + d.len, off, len: 1, kind: 'inline', toks: [{ s: 'DB ' }, n ? { s: n.name, kind: 'str', title: n.text } : { s: num(v) }], comment: n?.text });
      off += 1;
    } else if (inl) {
      const v = word(rom, off);
      rows.push({ addr: run + d.len, off, len: 2, kind: 'inline', toks: [{ s: 'DW ' }, extName(inl, v, run)] });
      off += 2;
    }
  }

  // --- attach annotations
  const at = new Map(rows.map((r) => [r.addr, r]));
  const need = (a, what) => { const r = at.get(a); if (!r) warn(a, `${what} is not on a line start`); return r; };
  for (const [a, n] of names) { const r = need(a, `label ${n.name}`); if (r) r.label = n.name; }
  for (const [a, c] of Object.entries(meta.comments ?? {})) { const r = need(A(a), 'comment'); if (r) r.comment = c; }
  for (const [a, x] of Object.entries(meta.routines)) { const r = need(A(a), 'routine'); if (r) { r.routine = x; if (x.api) r.comment ??= x.title; } }
  for (const r0 of regions) { const r = at.get(r0.start); if (r) r.region = r0; }
  for (const s of meta.sections ?? []) { const r = need(A(s.addr), 'section'); if (r) r.section = s; }
  for (const b of meta.bugs ?? []) {
    for (const a of b.at ?? []) { const r = need(A(a), `bug ${b.id}`); if (r) (r.bugs ??= []).push(b.id); }
  }
  for (const a of Object.keys(operands)) need(A(a), 'operand override');
  for (const r of rows) {
    if (r.kind === 'code' && r.target !== undefined && !at.has(r.target) && toOff(r.target) !== null) warn(r.addr, `jumps into the middle of ${hex(r.target)}`);
    if ((r.kind === 'code' || r.kind === 'calc') && r.target !== undefined && ['code', 'calc'].includes(at.get(r.target)?.kind) && !names.has(r.target)) warn(r.addr, `target ${hex(r.target)} has no label`);
  }
  return { rows, at, names, byName, symbols, fields, xrefs, extUsed, extRefs, warnings, toOff, toRun };
}

// --- assembler source -------------------------------------------------------
export function toAsm(rom, meta, listing) {
  const out = [];
  const line = (s = '') => out.push(s);
  const wrap = (text, width = 90) => {
    const lines = []; let cur = '';
    for (const w of text.split(/\s+/)) { if ((cur + ' ' + w).length > width) { lines.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w; }
    if (cur) lines.push(cur);
    return lines;
  };
  const note = (text, prefix = '; ') => wrap(text).forEach((l) => line(prefix + l));
  const brief = (d) => { const s = d.replace(/\s+/g, ' '); return s.length <= 110 ? s : s.slice(0, 108).replace(/[\s,;:(]*\S*$/, '') + ' ...'; };
  const equ = (n, v, d) => line(`${n.padEnd(20)} EQU ${num(v).padEnd(8)}${d ? '; ' + brief(d) : ''}`.trimEnd());

  note(`${meta.rom.title}. Generated by tools/build.mjs from ${meta.rom.meta}; edit that file, not this one.`);
  line('; Assemble with: sjasmplus --raw=out.rom ' + meta.rom.meta.replace('.json', '.asm'));
  line();
  line('; Structures');
  for (const [name, st] of Object.entries(meta.structs ?? {})) {
    if (!st.equates) continue;
    line(`; ${st.title}`);
    for (const f of listing.fields[name]) equ(`${name}_${f.name}`, f.off, f.desc);
    line();
  }
  line('; RAM and ports');
  for (const s of listing.symbols) equ(s.name, s.addr, s.desc);
  line();
  for (const space of new Set([...listing.extUsed.values()].map((x) => x.space))) {
    line(`; Routines in ${space}`);
    for (const [n, x] of [...listing.extUsed].filter(([, x]) => x.space === space).sort((a, b) => a[1].addr - b[1].addr)) equ(n, x.addr, x.title);
    line();
  }
  if (meta.errorNames) { line('; Error codes'); for (const [a, n] of Object.entries(meta.errorNames)) equ(n.name, A(a), n.text); line(); }
  if (listing.rows.some((r) => r.kind === 'calc')) {
    line('; Calculator operations');
    CALC.forEach((n, i) => equ(`CALC_${n}`, i));
    for (const [v, [n]] of Object.entries(CALC_SETS)) equ(`CALC_${n}`, +v);
    line();
  }
  line('        ORG 0');
  const relocs = (meta.relocations ?? []).map((r) => ({ from: A(r.start), to: A(r.end), org: A(r.org) }));
  const bugs = Object.fromEntries((meta.bugs ?? []).map((b) => [b.id, b]));
  for (const r of listing.rows) {
    const re = relocs.find((x) => x.from === r.off);
    if (re) { line(); line(`        DISP ${num(re.org)}`); }
    if (r.section) { line(); line('; ' + '='.repeat(88)); line('; ' + r.section.title); if (r.section.desc) note(r.section.desc); line('; ' + '='.repeat(88)); }
    const head = r.routine ?? (r.region?.title ? r.region : null);
    if (head && !head.api) {
      line(); line('; ' + head.title);
      for (const p of head.desc ?? []) note(p);
      for (const p of head.in ?? []) note('In:  ' + p);
      for (const p of head.out ?? []) note('Out: ' + p);
    }
    for (const id of r.bugs ?? []) {
      const p = bugs[id].prior;
      line(`; Bug ${id}: ${bugs[id].title}`);
      if (p) line(`;   ${p.status === 'none' ? 'No earlier report found' : `${p.status === 'partly' ? 'Partly reported' : 'Reported'} earlier by ${p.by}`}`);
    }
    if (r.label) line(`${r.label}:`);
    const text = r.toks.map((t) => t.s).join('');
    const comment = r.comment ?? r.auto;
    line(('        ' + text + (comment ? ' '.repeat(Math.max(1, 34 - text.length)) + '; ' + comment : '')).trimEnd());
    if (relocs.some((x) => x.to === r.off + r.len - 1)) line('        ENT');
  }
  return out.join('\n') + '\n';
}
