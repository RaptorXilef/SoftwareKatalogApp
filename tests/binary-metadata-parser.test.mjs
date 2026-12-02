import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractExeFingerprint, isFingerprintCacheValid } from '../src/scanner/binary-metadata-reader.mjs';
import {
  locatePeVersionInfoInRsrcSection,
  parsePeResourceTableLocation,
  parsePeVersionInfoBuffer,
  parseVsVersionInfoBuffer,
} from '../src/shared/binary-metadata-parser.js';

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
    assert.equal(parsePeResourceTableLocation(Buffer.alloc(100, 0x41)), null);

    // PE ohne .rsrc-Section (DataDirectory[2] = 0)
    const noRsrc = Buffer.alloc(512);
    noRsrc.writeUInt16LE(0x5a4d, 0);
    noRsrc.writeUInt32LE(0x80, 0x3c);
    noRsrc.writeUInt32LE(0x00004550, 0x80);
    noRsrc.writeUInt16LE(0, 0x86);
    noRsrc.writeUInt16LE(240, 0x94);
    noRsrc.writeUInt16LE(0x20b, 0x98);
    noRsrc.writeUInt32LE(16, 0x98 + 108);
    assert.equal(parsePeVersionInfoBuffer(noRsrc), null);
  });

  it('dekodiert UTF-16LE Umlaute und Sonderzeichen fehlerfrei', () => {
    const vsBuf = buildSyntheticVsVersionInfo({
      ProductName: 'Büro-Übungstool für Österreich',
      CompanyName: 'Müller & Söhne GmbH',
      FileDescription: 'Größer & Schneller',
      OriginalFilename: 'buero_setup.exe',
      ProductVersion: '3.2.1',
    });
    const peBuf = buildSyntheticPeWithVersion(vsBuf);
    const parsed = parsePeVersionInfoBuffer(peBuf);
    assert.ok(parsed);
    assert.equal(parsed.productName, 'Büro-Übungstool für Österreich');
    assert.equal(parsed.companyName, 'Müller & Söhne GmbH');
    assert.equal(parsed.fileDescription, 'Größer & Schneller');
  });

  it('liest bei grossen Installern (> 500 MB) nur gezielt wenige KB statt die ganze Datei in den RAM', async () => {
    const vsBuf = buildSyntheticVsVersionInfo({
      ProductName: 'Large Studio Suite',
      CompanyName: 'BigVendor Inc.',
      OriginalFilename: 'suite.exe',
      ProductVersion: '12.0.1',
    });

    // Virtuelle 600 MB Datei mit .rsrc ab 1 MB und VS_VERSIONINFO 120 KB tief in .rsrc (jenseits des 64 KB Probes)
    const VIRTUAL_FILE_SIZE = 600 * 1024 * 1024;
    const rsrcRva = 0x10000;
    const rsrcFileOffset = 1024 * 1024;
    const rsrcSize = 200 * 1024;
    const versionDataRelOffset = 120 * 1024;

    const headerBuf = Buffer.alloc(1024);
    headerBuf.writeUInt16LE(0x5a4d, 0);
    const peOff = 0x80;
    headerBuf.writeUInt32LE(peOff, 0x3c);
    headerBuf.writeUInt32LE(0x00004550, peOff);
    headerBuf.writeUInt16LE(1, peOff + 6);
    headerBuf.writeUInt16LE(240, peOff + 20);
    const optOff = peOff + 24;
    headerBuf.writeUInt16LE(0x20b, optOff);
    headerBuf.writeUInt32LE(16, optOff + 108);
    headerBuf.writeUInt32LE(rsrcRva, optOff + 128);
    headerBuf.writeUInt32LE(rsrcSize, optOff + 132);
    const secOff = optOff + 240;
    headerBuf.write('.rsrc', secOff, 'ascii');
    headerBuf.writeUInt32LE(rsrcSize, secOff + 8);
    headerBuf.writeUInt32LE(rsrcRva, secOff + 12);
    headerBuf.writeUInt32LE(rsrcSize, secOff + 16);
    headerBuf.writeUInt32LE(rsrcFileOffset, secOff + 20);

    const rsrcDirBuf = Buffer.alloc(128);
    rsrcDirBuf.writeUInt16LE(1, 14);
    rsrcDirBuf.writeUInt32LE(16, 16);
    rsrcDirBuf.writeUInt32LE((0x80000000 | 24) >>> 0, 20);
    rsrcDirBuf.writeUInt16LE(1, 24 + 14);
    rsrcDirBuf.writeUInt32LE(1, 24 + 16);
    rsrcDirBuf.writeUInt32LE((0x80000000 | 48) >>> 0, 24 + 20);
    rsrcDirBuf.writeUInt16LE(1, 48 + 14);
    rsrcDirBuf.writeUInt32LE(0x0409, 48 + 16);
    rsrcDirBuf.writeUInt32LE(72, 48 + 20);
    rsrcDirBuf.writeUInt32LE(rsrcRva + versionDataRelOffset, 72);
    rsrcDirBuf.writeUInt32LE(vsBuf.length, 76);

    const located = locatePeVersionInfoInRsrcSection(rsrcDirBuf, rsrcRva);
    assert.deepEqual(located, { relDataOffset: versionDataRelOffset, dataSize: vsBuf.length });

    let totalBytesRead = 0;
    let readCalls = 0;
    const mockOpenFn = async () => ({
      async read(targetBuf, offset, length, position) {
        readCalls++;
        totalBytesRead += length;
        targetBuf.fill(0, offset, offset + length);
        if (position === 0) {
          headerBuf.copy(targetBuf, offset, 0, Math.min(headerBuf.length, length));
        } else if (position === rsrcFileOffset) {
          rsrcDirBuf.copy(targetBuf, offset, 0, Math.min(rsrcDirBuf.length, length));
        } else if (position === rsrcFileOffset + versionDataRelOffset) {
          vsBuf.copy(targetBuf, offset, 0, Math.min(vsBuf.length, length));
        }
        return { bytesRead: length, buffer: targetBuf };
      },
      async close() {},
    });

    const fp = await extractExeFingerprint(
      'Z:\\Archiv\\LargeSuite\\LargeSuite_12.0.1.exe',
      { fileName: 'LargeSuite_12.0.1.exe', fileSize: VIRTUAL_FILE_SIZE, fileMtimeMs: 1700000000123 },
      { openFn: /** @type {any} */ (mockOpenFn) }
    );

    assert.ok(fp);
    assert.equal(fp.productName, 'Large Studio Suite');
    assert.equal(fp.companyName, 'BigVendor Inc.');
    assert.equal(fp.productVersion, '12.0.1');
    assert.equal(readCalls, 3);
    assert.ok(totalBytesRead < 100 * 1024, `Erwartete < 100 KB gelesen, tatsaechlich: ${totalBytesRead} Bytes`);
  });

  it('prueft isFingerprintCacheValid fuer Cache-Hit und Invalidierung bei neuer Version/Groesse/mtime', () => {
    const existing = { fileName: '7z2408-x64.exe', fileSize: 1600000, fileMtimeMs: 1700000000 };
    assert.equal(
      isFingerprintCacheValid(existing, { fileName: '7z2408-x64.exe', fileSize: 1600000, fileMtimeMs: 1700000000.9 }),
      true
    );
    assert.equal(
      isFingerprintCacheValid(existing, { fileName: '7z2409-x64.exe', fileSize: 1600000, fileMtimeMs: 1700000000 }),
      false
    );
    assert.equal(
      isFingerprintCacheValid(existing, { fileName: '7z2408-x64.exe', fileSize: 1600512, fileMtimeMs: 1700000000 }),
      false
    );
    assert.equal(
      isFingerprintCacheValid(existing, { fileName: '7z2408-x64.exe', fileSize: 1600000, fileMtimeMs: 1700005000 }),
      false
    );
    assert.equal(isFingerprintCacheValid(null, { fileName: 'a.exe', fileSize: 100, fileMtimeMs: 1 }), false);
  });
});
