/**
 * Reiner PE-Resource- & VS_VERSIONINFO-Parser (ohne node:*-Imports, voll Renderer- & Test-kompatibel).
 * Extrahiert ProductName, CompanyName, FileDescription, OriginalFilename, FileVersion und ProductVersion
 * aus Windows-PE-Dateien (.exe/.dll) anhand der RT_VERSION-Ressource (Typ 16).
 */

export type BinaryInput = Uint8Array | ArrayBuffer;

export interface VsVersionInfo {
  productName: string;
  companyName: string;
  fileDescription: string;
  originalFilename: string;
  internalName: string;
  fileVersion: string;
  productVersion: string;
}

interface PeSectionHeader {
  virtualSize: number;
  virtualAddress: number;
  sizeOfRawData: number;
  pointerToRawData: number;
}

export interface PeResourceTableLocation {
  rsrcRva: number;
  rsrcSize: number;
  rsrcFileOffset: number;
  sections: PeSectionHeader[];
}

export interface PeVersionInfoLocation {
  relDataOffset: number;
  dataSize: number;
}

interface Utf16ReadResult {
  text: string;
  nextOffset: number;
}

interface VersionNodeHeader {
  wLength: number;
  wValueLength: number;
  wType: number;
  key: string;
  valueOffset: number;
  nodeEnd: number;
}

interface ResourceDirEntry {
  isNamed: boolean;
  id: number;
  isSubdir: boolean;
  offset: number;
}

const RT_VERSION = 16;
const VS_FIXEDFILEINFO_SIGNATURE = 0xfeef04bd;
const MAX_VERSION_INFO_BYTES = 256 * 1024;

function toUint8Array(rawInput: unknown): Uint8Array {
  if (rawInput instanceof Uint8Array) return rawInput;
  if (rawInput instanceof ArrayBuffer) return new Uint8Array(rawInput);
  return new Uint8Array(0);
}

function align4(offset: number): number {
  return (offset + 3) & ~3;
}

function readUtf16LeZ(bytes: Uint8Array, start: number, end: number): Utf16ReadResult {
  const limit = Math.min(bytes.length, end);
  const chars: number[] = [];
  let pos = start;
  while (pos + 1 < limit) {
    const code = bytes[pos] | (bytes[pos + 1] << 8);
    pos += 2;
    if (code === 0) break;
    chars.push(code);
  }
  return {
    text: String.fromCharCode(...chars),
    nextOffset: pos,
  };
}

function readUtf16LeFixed(bytes: Uint8Array, start: number, charCount: number, end: number): string {
  const limit = Math.min(bytes.length, end, start + charCount * 2);
  const chars: number[] = [];
  for (let pos = start; pos + 1 < limit; pos += 2) {
    const code = bytes[pos] | (bytes[pos + 1] << 8);
    if (code === 0) break;
    chars.push(code);
  }
  return String.fromCharCode(...chars);
}

function cleanMetaValue(val: unknown): string {
  return String(val || '')
    .split('\0')
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function readNodeHeader(view: DataView, bytes: Uint8Array, offset: number, limit: number): VersionNodeHeader | null {
  if (offset + 6 > limit || offset + 6 > bytes.length) return null;
  const wLength = view.getUint16(offset, true);
  const wValueLength = view.getUint16(offset + 2, true);
  const wType = view.getUint16(offset + 4, true);
  if (wLength < 6) return null;
  const nodeEnd = Math.min(limit, bytes.length, offset + wLength);
  const keyInfo = readUtf16LeZ(bytes, offset + 6, nodeEnd);
  const valueOffset = align4(keyInfo.nextOffset);
  return {
    wLength,
    wValueLength,
    wType,
    key: keyInfo.text,
    valueOffset,
    nodeEnd,
  };
}

function parseStringTable(
  view: DataView,
  bytes: Uint8Array,
  tableOffset: number,
  tableEnd: number,
  outStrings: Record<string, string>
): void {
  let cursor = tableOffset;
  while (cursor + 6 <= tableEnd) {
    const entry = readNodeHeader(view, bytes, cursor, tableEnd);
    if (!entry) break;
    if (entry.key) {
      let value = '';
      if (entry.wValueLength > 0 && entry.valueOffset < entry.nodeEnd) {
        value =
          entry.wType === 1
            ? readUtf16LeFixed(bytes, entry.valueOffset, entry.wValueLength, entry.nodeEnd)
            : readUtf16LeZ(bytes, entry.valueOffset, entry.nodeEnd).text;
      }
      const cleanVal = cleanMetaValue(value);
      if (cleanVal && !outStrings[entry.key]) {
        outStrings[entry.key] = cleanVal;
      }
    }
    const next = align4(entry.nodeEnd);
    if (next <= cursor) break;
    cursor = next;
  }
}

function parseStringFileInfo(
  view: DataView,
  bytes: Uint8Array,
  sfiStart: number,
  sfiEnd: number,
  outStrings: Record<string, string>
): void {
  let cursor = sfiStart;
  while (cursor + 6 <= sfiEnd) {
    const table = readNodeHeader(view, bytes, cursor, sfiEnd);
    if (!table) break;
    parseStringTable(view, bytes, table.valueOffset, table.nodeEnd, outStrings);
    const next = align4(table.nodeEnd);
    if (next <= cursor) break;
    cursor = next;
  }
}

/**
 * Parst einen isolierten VS_VERSIONINFO-Resource-Buffer.
 */
export function parseVsVersionInfoBuffer(rawInput: BinaryInput | null | undefined): VsVersionInfo | null {
  const bytes = toUint8Array(rawInput);
  if (bytes.length < 40) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const root = readNodeHeader(view, bytes, 0, bytes.length);
  if (root?.key !== 'VS_VERSION_INFO') return null;

  let fixedFileVersion = '';
  let fixedProductVersion = '';
  let childrenCursor = root.valueOffset;

  if (root.wValueLength >= 52 && root.valueOffset + 52 <= root.nodeEnd) {
    const sig = view.getUint32(root.valueOffset, true);
    if (sig === VS_FIXEDFILEINFO_SIGNATURE) {
      const fMs = view.getUint32(root.valueOffset + 8, true);
      const fLs = view.getUint32(root.valueOffset + 12, true);
      const pMs = view.getUint32(root.valueOffset + 16, true);
      const pLs = view.getUint32(root.valueOffset + 20, true);
      const fVer = `${(fMs >>> 16) & 0xffff}.${fMs & 0xffff}.${(fLs >>> 16) & 0xffff}.${fLs & 0xffff}`;
      const pVer = `${(pMs >>> 16) & 0xffff}.${pMs & 0xffff}.${(pLs >>> 16) & 0xffff}.${pLs & 0xffff}`;
      if (fVer !== '0.0.0.0') fixedFileVersion = fVer;
      if (pVer !== '0.0.0.0') fixedProductVersion = pVer;
    }
    childrenCursor = align4(root.valueOffset + root.wValueLength);
  }

  const strings: Record<string, string> = {};
  while (childrenCursor + 6 <= root.nodeEnd) {
    const child = readNodeHeader(view, bytes, childrenCursor, root.nodeEnd);
    if (!child) break;
    if (child.key === 'StringFileInfo') {
      parseStringFileInfo(view, bytes, child.valueOffset, child.nodeEnd, strings);
    }
    const next = align4(child.nodeEnd);
    if (next <= childrenCursor) break;
    childrenCursor = next;
  }

  const productName = cleanMetaValue(strings.ProductName || '');
  const companyName = cleanMetaValue(strings.CompanyName || '');
  const fileDescription = cleanMetaValue(strings.FileDescription || '');
  const originalFilename = cleanMetaValue(strings.OriginalFilename || '');
  const internalName = cleanMetaValue(strings.InternalName || '');
  const fileVersion = cleanMetaValue(strings.FileVersion || fixedFileVersion);
  const productVersion = cleanMetaValue(strings.ProductVersion || fixedProductVersion);

  if (!productName && !companyName && !fileDescription && !originalFilename && !fileVersion && !productVersion) {
    return null;
  }

  return {
    productName,
    companyName,
    fileDescription,
    originalFilename,
    internalName,
    fileVersion,
    productVersion,
  };
}

/**
 * Parst die PE-Kopfdaten (DOS + COFF + Optional Header + Section Headers) aus einem Anfangs-Buffer
 * und liefert Location/Groesse der .rsrc-Ressourcen-Tabelle fuer effizientes selektives Nachlesen.
 */
export function parsePeResourceTableLocation(
  rawHeaderBytes: BinaryInput | null | undefined
): PeResourceTableLocation | null {
  const bytes = toUint8Array(rawHeaderBytes);
  if (bytes.length < 0x40) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // MZ header
  if (view.getUint16(0, true) !== 0x5a4d) return null;
  const peOffset = view.getUint32(0x3c, true);
  if (peOffset < 0x40 || peOffset + 24 > bytes.length) return null;

  // PE\0\0 signature
  if (view.getUint32(peOffset, true) !== 0x00004550) return null;

  const numberOfSections = view.getUint16(peOffset + 6, true);
  const sizeOfOptionalHeader = view.getUint16(peOffset + 20, true);
  const optOffset = peOffset + 24;
  if (sizeOfOptionalHeader < 96 || optOffset + sizeOfOptionalHeader > bytes.length) return null;

  const magic = view.getUint16(optOffset, true);
  let dataDirOffset = 0;
  let numberOfRvaAndSizes = 0;
  if (magic === 0x10b) {
    // PE32
    numberOfRvaAndSizes = view.getUint32(optOffset + 92, true);
    dataDirOffset = optOffset + 96;
  } else if (magic === 0x20b) {
    // PE32+
    numberOfRvaAndSizes = view.getUint32(optOffset + 108, true);
    dataDirOffset = optOffset + 112;
  } else {
    return null;
  }

  if (numberOfRvaAndSizes < 3 || dataDirOffset + 24 > bytes.length) return null;
  // DataDirectory[2] = Resource Table
  const rsrcRva = view.getUint32(dataDirOffset + 16, true);
  const rsrcSize = view.getUint32(dataDirOffset + 20, true);
  if (!rsrcRva || !rsrcSize) return null;

  const sectionTableOffset = optOffset + sizeOfOptionalHeader;
  const sections: PeSectionHeader[] = [];
  for (let i = 0; i < numberOfSections; i++) {
    const sOff = sectionTableOffset + i * 40;
    if (sOff + 40 > bytes.length) break;
    const virtualSize = view.getUint32(sOff + 8, true);
    const virtualAddress = view.getUint32(sOff + 12, true);
    const sizeOfRawData = view.getUint32(sOff + 16, true);
    const pointerToRawData = view.getUint32(sOff + 20, true);
    sections.push({ virtualSize, virtualAddress, sizeOfRawData, pointerToRawData });
  }

  const rsrcSection = sections.find((sec) => {
    const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
    return (
      sec.pointerToRawData > 0 &&
      sec.sizeOfRawData > 0 &&
      rsrcRva >= sec.virtualAddress &&
      rsrcRva < sec.virtualAddress + span
    );
  });
  if (!rsrcSection) return null;

  const rsrcFileOffset = rsrcSection.pointerToRawData + (rsrcRva - rsrcSection.virtualAddress);
  if (rsrcFileOffset < 0) return null;
  return {
    rsrcRva,
    rsrcSize,
    rsrcFileOffset,
    sections,
  };
}

function readResourceDirEntries(
  view: DataView,
  baseOffset: number,
  dirRelOffset: number,
  limit: number
): ResourceDirEntry[] {
  const absDir = baseOffset + dirRelOffset;
  if (absDir + 16 > limit) return [];
  const numNamed = view.getUint16(absDir + 12, true);
  const numId = view.getUint16(absDir + 14, true);
  const total = Math.min(numNamed + numId, 256);
  const entries: ResourceDirEntry[] = [];
  for (let i = 0; i < total; i++) {
    const eOff = absDir + 16 + i * 8;
    if (eOff + 8 > limit) break;
    const nameOrId = view.getUint32(eOff, true);
    const offsetToData = view.getUint32(eOff + 4, true);
    entries.push({
      isNamed: Boolean(nameOrId & 0x80000000),
      id: nameOrId & 0x7fffffff,
      isSubdir: Boolean(offsetToData & 0x80000000),
      offset: offsetToData & 0x7fffffff,
    });
  }
  return entries;
}

/**
 * Lokalisierung der RT_VERSION-Blattdaten innerhalb eines (auch nur teilweise eingelesenen)
 * .rsrc-Section-Headers, damit bei sehr grossen Installern (> 500 MB) nur gezielt wenige KB gelesen werden.
 */
export function locatePeVersionInfoInRsrcSection(
  rawRsrcBytes: BinaryInput | null | undefined,
  rsrcRva: number
): PeVersionInfoLocation | null {
  const bytes = toUint8Array(rawRsrcBytes);
  if (bytes.length < 32) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Level 1: Type directory -> RT_VERSION (16)
  const level1 = readResourceDirEntries(view, 0, 0, bytes.length);
  const versionType = level1.find((e) => !e.isNamed && e.id === RT_VERSION && e.isSubdir);
  if (!versionType) return null;

  // Level 2: Name/ID directory -> first entry
  const level2 = readResourceDirEntries(view, 0, versionType.offset, bytes.length);
  const versionName = level2.find((e) => e.isSubdir);
  if (!versionName) return null;

  // Level 3: Language directory -> prefer English (0x0409), else first leaf
  const level3 = readResourceDirEntries(view, 0, versionName.offset, bytes.length);
  const leaf = level3.find((e) => !e.isSubdir && e.id === 0x0409) || level3.find((e) => !e.isSubdir) || null;
  if (!leaf || leaf.offset + 16 > bytes.length) return null;

  const dataRva = view.getUint32(leaf.offset, true);
  const dataSize = view.getUint32(leaf.offset + 4, true);
  if (!dataSize || dataSize > MAX_VERSION_INFO_BYTES || dataRva < rsrcRva) return null;

  const relDataOffset = dataRva - rsrcRva;
  if (relDataOffset < 0) return null;
  return { relDataOffset, dataSize };
}

/**
 * Extrahiert VS_VERSIONINFO aus einem isolierten .rsrc-Section-Buffer.
 */
function parsePeVersionInfoFromRsrcSection(
  rawRsrcBytes: BinaryInput | null | undefined,
  rsrcRva: number
): VsVersionInfo | null {
  const bytes = toUint8Array(rawRsrcBytes);
  const loc = locatePeVersionInfoInRsrcSection(bytes, rsrcRva);
  if (!loc) return null;
  if (loc.relDataOffset + loc.dataSize > bytes.length) return null;
  return parseVsVersionInfoBuffer(bytes.subarray(loc.relDataOffset, loc.relDataOffset + loc.dataSize));
}

/**
 * Extrahiert PE-VersionInfo direkt aus einem vollstaendigen PE-Buffer (z. B. in Unit-Tests).
 */
export function parsePeVersionInfoBuffer(rawPeBytes: BinaryInput | null | undefined): VsVersionInfo | null {
  const bytes = toUint8Array(rawPeBytes);
  const loc = parsePeResourceTableLocation(bytes);
  if (!loc) return null;
  if (loc.rsrcFileOffset >= bytes.length) return null;
  const sliceEnd = Math.min(bytes.length, loc.rsrcFileOffset + loc.rsrcSize);
  return parsePeVersionInfoFromRsrcSection(bytes.subarray(loc.rsrcFileOffset, sliceEnd), loc.rsrcRva);
}
