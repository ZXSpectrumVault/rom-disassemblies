// Table-free Z80 decoder. decode(mem, pc) -> {len, text, args, flow, target}
//   text  : mnemonic with {0}/{1} placeholders where a number goes
//   args  : [{kind:'word'|'byte'|'addr'|'rel'|'port', value}]
//   flow  : 'next' | 'cond' | 'jump' | 'call' | 'ccall' | 'ret' | 'cret' | 'rst' | 'ind' | 'halt'
const R = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
const RP = ['BC', 'DE', 'HL', 'SP'];
const RP2 = ['BC', 'DE', 'HL', 'AF'];
const CC = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];
const ROT = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SLL', 'SRL'];
const IM = ['0', '0', '1', '2', '0', '0', '1', '2'];
const BLI = {
  a0: 'LDI', a1: 'CPI', a2: 'INI', a3: 'OUTI', a8: 'LDD', a9: 'CPD', aa: 'IND', ab: 'OUTD',
  b0: 'LDIR', b1: 'CPIR', b2: 'INIR', b3: 'OTIR', b8: 'LDDR', b9: 'CPDR', ba: 'INDR', bb: 'OTDR',
};
const s8 = (b) => (b < 128 ? b : b - 256);

export function decode(mem, pc0, runBase = 0) {
  // runBase: added to file address to get the run-time address (relocated code)
  let pc = pc0;
  const rd = () => mem[pc++] ?? 0;
  const args = [];
  let flow = 'next', target = null;
  const lit = (kind, value) => `{${args.push({ kind, value }) - 1}}`;
  const byte = () => lit('byte', rd());
  const word = (kind = 'word') => { const l = rd(); return lit(kind, l | (rd() << 8)); };
  const rel = () => { const d = s8(rd()); target = (pc + runBase + d) & 0xffff; return lit('rel', target); };
  const done = (text) => ({ len: pc - pc0, text, args, flow, target });

  let ix = null, op = rd();
  while (op === 0xdd || op === 0xfd) {
    const n = mem[pc];
    if (n === 0xdd || n === 0xfd || n === 0xed) return done('NONI'); // wasted prefix
    ix = op === 0xdd ? 'IX' : 'IY'; op = rd();
  }
  const disp = () => { const d = s8(rd()); return `(${ix}${d < 0 ? '-' : '+'}${lit('disp', Math.abs(d))})`; };

  if (op === 0xcb) {
    const m = ix ? disp() : null;
    const c = rd(), x = c >> 6, y = (c >> 3) & 7, z = c & 7;
    const r = m ? (z === 6 || x === 1 ? m : `${m},${R[z]}`) : R[z];
    return done(x === 0 ? `${ROT[y]} ${r}` : `${['', 'BIT', 'RES', 'SET'][x]} ${y},${r}`);
  }
  if (op === 0xed) {
    const c = rd(), x = c >> 6, y = (c >> 3) & 7, z = c & 7, p = y >> 1, q = y & 1;
    if (x === 1) {
      if (z === 0) return done(y === 6 ? 'IN F,(C)' : `IN ${R[y]},(C)`);
      if (z === 1) return done(y === 6 ? 'OUT (C),0' : `OUT (C),${R[y]}`);
      if (z === 2) return done(`${q ? 'ADC' : 'SBC'} HL,${RP[p]}`);
      if (z === 3) return done(q ? `LD ${RP[p]},(${word('addr')})` : `LD (${word('addr')}),${RP[p]}`);
      if (z === 4) return done('NEG');
      if (z === 5) { flow = 'ret'; return done(y === 1 ? 'RETI' : 'RETN'); }
      if (z === 6) return done(`IM ${IM[y]}`);
      return done(['LD I,A', 'LD R,A', 'LD A,I', 'LD A,R', 'RRD', 'RLD', 'NOP', 'NOP'][y]);
    }
    const b = BLI[c.toString(16)];
    return done(b ?? 'DB_ED');
  }
  const x = op >> 6, y = (op >> 3) & 7, z = op & 7, p = y >> 1, q = y & 1;
  const usesM = ix && ((x === 0 && y === 6 && z >= 4 && z <= 6) || (x === 1 && op !== 0x76 && (y === 6 || z === 6)) || (x === 2 && z === 6));
  const m = usesM ? disp() : null;
  const r = (i) => (i === 6 ? m ?? '(HL)' : ix && !m && (i === 4 || i === 5) ? `${ix}${i === 4 ? 'H' : 'L'}` : R[i]);
  const rp = (i) => (i === 2 && ix ? ix : RP[i]);
  const H = ix ?? 'HL';
  if (x === 0) {
    switch (z) {
      case 0:
        if (y === 0) return done('NOP');
        if (y === 1) return done("EX AF,AF'");
        if (y === 2) { const t = rel(); flow = 'cond'; return done(`DJNZ ${t}`); }
        if (y === 3) { const t = rel(); flow = 'jump'; return done(`JR ${t}`); }
        { const t = rel(); flow = 'cond'; return done(`JR ${CC[y - 4]},${t}`); }
      case 1: return done(q ? `ADD ${H},${rp(p)}` : `LD ${rp(p)},${word()}`);
      case 2:
        switch (y) {
          case 0: return done('LD (BC),A');
          case 1: return done('LD A,(BC)');
          case 2: return done('LD (DE),A');
          case 3: return done('LD A,(DE)');
          case 4: return done(`LD (${word('addr')}),${H}`);
          case 5: return done(`LD ${H},(${word('addr')})`);
          case 6: return done(`LD (${word('addr')}),A`);
          default: return done(`LD A,(${word('addr')})`);
        }
      case 3: return done(`${q ? 'DEC' : 'INC'} ${rp(p)}`);
      case 4: return done(`INC ${r(y)}`);
      case 5: return done(`DEC ${r(y)}`);
      case 6: return done(`LD ${r(y)},${byte()}`);
      default: return done(['RLCA', 'RRCA', 'RLA', 'RRA', 'DAA', 'CPL', 'SCF', 'CCF'][y]);
    }
  }
  if (x === 1) { if (op === 0x76) { flow = 'halt'; flow = 'next'; return done('HALT'); } return done(`LD ${r(y)},${r(z)}`); }
  if (x === 2) return done(`${ALU[y]}${r(z)}`);
  switch (z) {
    case 0: flow = 'cret'; return done(`RET ${CC[y]}`);
    case 1:
      if (!q) return done(`POP ${p === 2 && ix ? ix : RP2[p]}`);
      if (p === 0) { flow = 'ret'; return done('RET'); }
      if (p === 1) return done('EXX');
      if (p === 2) { flow = 'ind'; return done(`JP (${H})`); }
      return done(`LD SP,${H}`);
    case 2: { const t = word('addr'); target = args[0].value; flow = 'cond'; return done(`JP ${CC[y]},${t}`); }
    case 3:
      if (y === 0) { const t = word('addr'); target = args[0].value; flow = 'jump'; return done(`JP ${t}`); }
      if (y === 2) return done(`OUT (${lit('port', rd())}),A`);
      if (y === 3) return done(`IN A,(${lit('port', rd())})`);
      if (y === 4) return done(`EX (SP),${H}`);
      return done(['', '', '', '', '', 'EX DE,HL', 'DI', 'EI'][y]);
    case 4: { const t = word('addr'); target = args[0].value; flow = 'ccall'; return done(`CALL ${CC[y]},${t}`); }
    case 5:
      if (!q) return done(`PUSH ${p === 2 && ix ? ix : RP2[p]}`);
      { const t = word('addr'); target = args[0].value; flow = 'call'; return done(`CALL ${t}`); }
    case 6: return done(`${ALU[y]}${byte()}`);
    default: flow = 'rst'; target = y * 8; return done(`RST ${lit('rst', y * 8)}`);
  }
}
