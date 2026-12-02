import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePeVersionInfoBuffer, parseVsVersionInfoBuffer } from '../src/shared/binary-metadata-parser.js';

function align4(n) {
  return (n + 3) & ~3;
}

function encodeUtf16LeZ(str) {
  const buf = Buffer.alloc((str.length + 1) * 2);
  for (let i = 0; i < str.length; i++) {
    buf.writeUInt16LE(str.charCodeAt(i), i * 2);
  }
  return buf;
}

function buildVersionNode(key, valueBuf, wValueLength, wType, childrenBufs = []) {
  const keyBuf = encodeUtf16LeZ(key);
  const headerAndKeyLen = 6 + keyBuf.length;
  const valOffset = align4(headerAndKeyLen);
  const afterVal = valOffset + valueBuf.length;
  const childStart = childrenBufs.length > 0 ? align4(afterVal) : afterVal;

  let totalLen = childStart;
  const childOffsets = [];
  for (let i = 0; i < childrenBufs.length; i++) {
    if (i > 0) totalLen = align4(totalLen);
    childOffsets.push(totalLen);
    totalLen += childrenBufs[i].length;
  }

  const out = Buffer.alloc(totalLen);
  out.writeUInt16LE(totalLen, 0);
  out.writeUInt16LE(wValueLength, 2);
  out.writeUInt16LE(wType, 4);
  keyBuf.copy(out, 6);
  valueBuf.copy(out, valOffset);
  for (let i = 0; i < childrenBufs.length; i++) {
    childrenBufs[i].copy(out, childOffsets[i]);
  }
  return out;
}

function buildSyntheticVsVersionInfo(stringsMap) {
  const fixedInfo = Buffer.alloc(52);
  fixedInfo.writeUInt32LE(0xfeef04bd, 0); // VS_FIXEDFILEINFO signature
  fixedInfo.writeUInt32LE((24 << 16) | 8, 8); // FileVersionMS = 24.8
  fixedInfo.writeUInt32LE((0 << 16) | 0, 12); // FileVersionLS = 0.0
  fixedInfo.writeUInt32LE((24 << 16) | 8, 16); // ProductVersionMS = 24.8
  fixedInfo.writeUInt32LE((0 << 16) | 0, 20); // ProductVersionLS = 0.0

  const stringNodes = Object.entries(stringsMap).map(([k, v]) => {
    const valBuf = encodeUtf16LeZ(v);
    return buildVersionNode(k, valBuf, v.length + 1, 1);
  });
  const stringTable = buildVersionNode('040904b0', Buffer.alloc(0), 0, 1, stringNodes);
  const stringFileInfo = buildVersionNode('StringFileInfo', Buffer.alloc(0), 0, 1, [stringTable]);
  return buildVersionNode('VS_VERSION_INFO', fixedInfo, 52, 0, [stringFileInfo]);
}

function buildSyntheticPeWithVersion(vsVersionBuf) {
  const rsrcRva = 0x2000;
  const rsrcFileOffset = 0x400;

  // Build .rsrc section: 3 directory levels (24 bytes each = 72 bytes) + 16-byte DataEntry = 88 bytes + data
  const dirLevel1Off = 0;
  const dirLevel2Off = 24;
  const dirLevel3Off = 48;
  const dataEntryOff = 72;
  const versionDataOff = 96;

  const rsrcBuf = Buffer.alloc(versionDataOff + vsVersionBuf.length);
  // Level 1: 1 ID entry (RT_VERSION = 16 -> subdir level 2)
  rsrcBuf.writeUInt16LE(1, dirLevel1Off + 14);
  rsrcBuf.writeUInt32LE(16, dirLevel1Off + 16);
  rsrcBuf.writeUInt32LE((0x80000000 | dirLevel2Off) >>> 0, dirLevel1Off + 20);

  // Level 2: 1 ID entry (ID = 1 -> subdir level 3)
  rsrcBuf.writeUInt16LE(1, dirLevel2Off + 14);
  rsrcBuf.writeUInt32LE(1, dirLevel2Off + 16);
  rsrcBuf.writeUInt32LE((0x80000000 | dirLevel3Off) >>> 0, dirLevel2Off + 20);

  // Level 3: 1 ID entry (Language 0x0409 -> DataEntry)
  rsrcBuf.writeUInt16LE(1, dirLevel3Off + 14);
  rsrcBuf.writeUInt32LE(0x0409, dirLevel3Off + 16);
  rsrcBuf.writeUInt32LE(dataEntryOff, dirLevel3Off + 20);

  // DataEntry
  rsrcBuf.writeUInt32LE(rsrcRva + versionDataOff, dataEntryOff);
  rsrcBuf.writeUInt32LE(vsVersionBuf.length, dataEntryOff + 4);
  vsVersionBuf.copy(rsrcBuf, versionDataOff);

  const peBuf = Buffer.alloc(rsrcFileOffset + rsrcBuf.length);
  peBuf.writeUInt16LE(0x5a4d, 0); // MZ
  const peOff = 0x80;
  peBuf.writeUInt32LE(peOff, 0x3c);
  peBuf.writeUInt32LE(0x00004550, peOff); // PE\0\0
  peBuf.writeUInt16LE(1, peOff + 6); // NumberOfSections = 1
  const optSize = 240; // PE32+
  peBuf.writeUInt16LE(optSize, peOff + 20);

  const optOff = peOff + 24;
  peBuf.writeUInt16LE(0x20b, optOff); // PE32+ magic
  peBuf.writeUInt32LE(16, optOff + 108); // NumberOfRvaAndSizes
  // DataDirectory[2] = Resource Table at optOff + 112 + 16
  peBuf.writeUInt32LE(rsrcRva, optOff + 128);
  peBuf.writeUInt32LE(rsrcBuf.length, optOff + 132);

  // Section header ".rsrc"
  const secOff = optOff + optSize;
  peBuf.write('.rsrc', secOff, 'ascii');
  peBuf.writeUInt32LE(rsrcBuf.length, secOff + 8); // VirtualSize
  peBuf.writeUInt32LE(rsrcRva, secOff + 12); // VirtualAddress
  peBuf.writeUInt32LE(rsrcBuf.length, secOff + 16); // SizeOfRawData
  peBuf.writeUInt32LE(rsrcFileOffset, secOff + 20); // PointerToRawData

  rsrcBuf.copy(peBuf, rsrcFileOffset);
  return peBuf;
}

describe('binary-metadata-parser: PE & VS_VERSIONINFO', () => {
  it('extrahiert ProductName, CompanyName, FileDescription, OriginalFilename und Version aus PE32+', () => {
    const vsBuf = buildSyntheticVsVersionInfo({
      ProductName: '7-Zip',
      CompanyName: 'Igor Pavlov',
      FileDescription: '7-Zip Setup',
      OriginalFilename: '7z.exe',
      FileVersion: '24.08.0.0',
      ProductVersion: '24.08',
    });

    const direct = parseVsVersionInfoBuffer(vsBuf);
    assert.ok(direct);
    assert.equal(direct.productName, '7-Zip');
    assert.equal(direct.companyName, 'Igor Pavlov');
    assert.equal(direct.fileDescription, '7-Zip Setup');
    assert.equal(direct.originalFilename, '7z.exe');
    assert.equal(direct.fileVersion, '24.08.0.0');
    assert.equal(direct.productVersion, '24.08');

    const peBuf = buildSyntheticPeWithVersion(vsBuf);
    const fromPe = parsePeVersionInfoBuffer(peBuf);
    assert.ok(fromPe);
    assert.equal(fromPe.productName, '7-Zip');
    assert.equal(fromPe.companyName, 'Igor Pavlov');
    assert.equal(fromPe.originalFilename, '7z.exe');
    assert.equal(fromPe.productVersion, '24.08');
  });

  it('behandelt ungueltige oder beschaedigte Buffer sicher ohne Exception', () => {
    assert.equal(parsePeVersionInfoBuffer(new Uint8Array(0)), null);
    assert.equal(parsePeVersionInfoBuffer(Buffer.from('NOT_A_PE_FILE')), null);
    assert.equal(parseVsVersionInfoBuffer(new Uint8Array(12)), null);
  });
});
