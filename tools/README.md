# ROM annotation tools

These make the Spectrum +3 v4.1 and Interface 1 files from the notes in `notes`. They need Node and nothing else.

```
node tools/build.mjs                    every ROM
node tools/build.mjs plus3-41-2.json    one ROM
```

They write:

- `Spectrum 128K +3/Spectrum+3_V4-1_ROM0.asm` to `ROM3.asm`, for sjasmplus. If sjasmplus is on the PATH, the build assembles each one and compares the result with the ROM.
- `Spectrum 128K +3/Spectrum+3_V4-1_ROM_BugList.txt`.
- `Spectrum 48K/Interface-1_Edition-2.asm` and `Interface-1_Edition-2_BugList.txt`, for the Interface 1.
- `docs/plus3-41-0.html` to `plus3-41-3.html` and `docs/if1-v2.html`, the viewer. Each is one file and needs no server or network.

To correct something, edit the notes and build again. Changes made to the files above are lost at the next build. After renaming something, build every ROM, because each page also holds the names and callers from the others.

The ROM itself is read from the page built last time, so there are no ROM files here. A `.rom` file in `notes` is used instead if there is one. Either way its checksum has to match.

The folders, file names and notices are in `sets`, at the top of `build.mjs`. To add another ROM, add it there, and put its `.rom` file in `notes` for the first build.

It warns about comments that are not at the start of an instruction, jump targets without a name, and duplicate names.

## The notes file

Addresses are 4-digit hex strings. Code that runs somewhere other than where it is stored uses its run-time address.

| Key | Contents |
| --- | --- |
| `rom` | File name, title, checksums and introduction |
| `romSet` | The ROMs that belong together, for the switcher and for names across ROMs |
| `sections` | Headings. `colour` is the map colour: grey, blue, cyan, green, yellow, magenta or red |
| `routines` | Name, title, `desc` paragraphs, `in` and `out` conditions |
| `labels` | Other names inside routines |
| `comments` | One comment for a line |
| `regions` | Data: `fill`, `bytes`, `words`, `text`, `ztext` (lines end in 0), `msg` (lines end in FFh) or `hitext` (lines end at a character with bit 7 set). `width` sets how many `bytes` go on a line. `literal` keeps `words` as numbers, `width` to a line, for tables that are not addresses. `show: "glyphs"` draws each line of 8 as a character. Everything else is disassembled as code |
| `relocations` | Blocks that run at another address |
| `symbols` | RAM variables and ports |
| `structs` | Record layouts |
| `indexRegs` | Which record IX or IY points to, by address range |
| `operands` | Replacement text for a line's number, such as `FCB_FLAGS` |
| `literalBelow` | 16-bit constants below this stay as numbers instead of becoming names |
| `inlineCalls` | Calls (or restarts) followed by data. With `rom`, a word: an address in that ROM, named from its notes with `prefix` in front. `type: "error"` is an error code from `errorNames`, `type: "calc"` is calculator code |
| `calcAt` | Calculator code that does not directly follow such a restart |
| `rstLinks` | Set when RST instructions always run with this ROM paged in, so they can be links |
| `errors`, `bugs` | Reference tables for the viewer |
| `prior` in a bug | Whether it was known before: `status` is `published`, `partly` or `none`. `by` is a name for the listing, `text` the details, and `sources` the keys in `bugSources`. Leaving `prior` out is the same as `none`. `none` means that no list we checked has it, not that nobody knew |
| `bugSources` | The bug lists we checked, with links |

In descriptions and comments, any known name or address (`0D0Eh`) becomes a link. So does `ROM 3's CHAN_OPEN`, for a name in another ROM of the set.

The `evidence` of a bug often names a test script. Those scripts are not in this repository.
