import crypto from 'node:crypto';

export const RT_CURSOR = 1;
export const RT_ICON = 3;
export const RT_GROUP_CURSOR = 12;
export const RT_GROUP_ICON = 14;
export const RT_VERSION = 16;
export const RT_MANIFEST = 24;
export const LANG_EN_US = 1033;

const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const IMAGE_NT_OPTIONAL_HDR64_MAGIC = 0x020b;
const IMAGE_SCN_CNT_INITIALIZED_DATA = 0x00000040;
const IMAGE_SCN_MEM_READ = 0x40000000;

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function alignUp(value, alignment) {
  if (!Number.isInteger(alignment) || alignment <= 0) throw new Error(`PE_INVALID_ALIGNMENT:${alignment}`);
  return Math.ceil(value / alignment) * alignment;
}

function compareResourceId(a, b) {
  const aIsStr = typeof a === 'string';
  const bIsStr = typeof b === 'string';
  if (aIsStr !== bIsStr) return aIsStr ? -1 : 1;
  if (!aIsStr) return a - b;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

export function parseIcoFile(icoBytes) {
  const buf = Buffer.isBuffer(icoBytes) ? icoBytes : Buffer.from(icoBytes);
  if (buf.length < 6) throw new Error('ICO_HEADER_TOO_SHORT');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count < 1) {
    throw new Error(`ICO_INVALID_HEADER:reserved=${reserved}:type=${type}:count=${count}`);
  }
  const dirEnd = 6 + count * 16;
  if (buf.length < dirEnd) throw new Error('ICO_DIRECTORY_TRUNCATED');
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const widthByte = buf.readUInt8(off);
    const heightByte = buf.readUInt8(off + 1);
    const colorCount = buf.readUInt8(off + 2);
    const entryReserved = buf.readUInt8(off + 3);
    const planes = buf.readUInt16LE(off + 4) || 1;
    const bitCount = buf.readUInt16LE(off + 6) || 32;
    const bytesInRes = buf.readUInt32LE(off + 8);
    const imageOffset = buf.readUInt32LE(off + 12);
    if (bytesInRes === 0 || imageOffset + bytesInRes > buf.length) {
      throw new Error(`ICO_ENTRY_OUT_OF_BOUNDS:${i}`);
    }
    entries.push({
      widthByte,
      heightByte,
      width: widthByte === 0 ? 256 : widthByte,
      height: heightByte === 0 ? 256 : heightByte,
      colorCount,
      reserved: entryReserved,
      planes,
      bitCount,
      bytesInRes,
      data: Buffer.from(buf.subarray(imageOffset, imageOffset + bytesInRes)),
    });
  }
  return { entries };
}

export function parseNumericVersionTuple(versionString) {
  const match = String(versionString || '').match(/^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return [0, 0, 0, 0];
  return [
    Number.parseInt(match[1], 10) & 0xffff,
    Number.parseInt(match[2], 10) & 0xffff,
    Number.parseInt(match[3], 10) & 0xffff,
    (match[4] ? Number.parseInt(match[4], 10) : 0) & 0xffff,
  ];
}

function encodeVersionNode(key, valueBuffer, valueLengthUnits, wType, children = []) {
  const keyBuf = Buffer.from(`${key}\0`, 'utf16le');
  const headerSize = 6 + keyBuf.length;
  const valOffset = alignUp(headerSize, 4);
  let cursor = valOffset + (valueBuffer ? valueBuffer.length : 0);
  const childChunks = [];
  for (const child of children) {
    cursor = alignUp(cursor, 4);
    childChunks.push({ offset: cursor, buf: child });
    cursor += child.length;
  }
  const out = Buffer.alloc(cursor, 0);
  out.writeUInt16LE(cursor, 0);
  out.writeUInt16LE(valueLengthUnits, 2);
  out.writeUInt16LE(wType, 4);
  keyBuf.copy(out, 6);
  if (valueBuffer && valueBuffer.length > 0) valueBuffer.copy(out, valOffset);
  for (const item of childChunks) item.buf.copy(out, item.offset);
  return out;
}

export function buildVersionInfoBuffer(meta = {}) {
  const productName = String(meta.productName || 'Win7 Coding Agent');
  const fileDescription = String(meta.fileDescription || productName);
  const companyName = String(meta.companyName || productName);
  const fileVersion = String(meta.fileVersion || '0.3.0-alpha.9');
  const productVersion = String(meta.productVersion || fileVersion);
  const internalName = String(meta.internalName || 'Win7CodingAgent');
  const originalFilename = String(meta.originalFilename || 'Win7CodingAgent.exe');
  const legalCopyright = String(meta.legalCopyright || 'Copyright (C) Win7 Coding Agent Contributors');
  const [maj, min, pat, bld] = parseNumericVersionTuple(fileVersion);
  const [pmaj, pmin, ppat, pbld] = parseNumericVersionTuple(productVersion);

  const fixed = Buffer.alloc(52, 0);
  fixed.writeUInt32LE(0xfeef04bd, 0);   // dwSignature
  fixed.writeUInt32LE(0x00010000, 4);   // dwStrucVersion
  fixed.writeUInt32LE(((maj << 16) | min) >>> 0, 8);
  fixed.writeUInt32LE(((pat << 16) | bld) >>> 0, 12);
  fixed.writeUInt32LE(((pmaj << 16) | pmin) >>> 0, 16);
  fixed.writeUInt32LE(((ppat << 16) | pbld) >>> 0, 20);
  fixed.writeUInt32LE(0x0000003f, 24);  // dwFileFlagsMask
  fixed.writeUInt32LE(0x00000000, 28);  // dwFileFlags
  fixed.writeUInt32LE(0x00040004, 32);  // dwFileOS = VOS_NT_WINDOWS32
  fixed.writeUInt32LE(0x00000001, 36);  // dwFileType = VFT_APP

  const stringEntries = [
    ['CompanyName', companyName],
    ['FileDescription', fileDescription],
    ['FileVersion', fileVersion],
    ['InternalName', internalName],
    ['LegalCopyright', legalCopyright],
    ['OriginalFilename', originalFilename],
    ['ProductName', productName],
    ['ProductVersion', productVersion],
  ].map(([k, v]) => {
    const valStr = `${v}\0`;
    const valBuf = Buffer.from(valStr, 'utf16le');
    return encodeVersionNode(k, valBuf, valStr.length, 1);
  });

  const stringTable = encodeVersionNode('040904b0', null, 0, 1, stringEntries);
  const stringFileInfo = encodeVersionNode('StringFileInfo', null, 0, 1, [stringTable]);

  const transBuf = Buffer.alloc(4, 0);
  transBuf.writeUInt16LE(0x0409, 0);
  transBuf.writeUInt16LE(0x04b0, 2);
  const varNode = encodeVersionNode('Translation', transBuf, 4, 0);
  const varFileInfo = encodeVersionNode('VarFileInfo', null, 0, 1, [varNode]);

  return encodeVersionNode('VS_VERSION_INFO', fixed, 52, 0, [stringFileInfo, varFileInfo]);
}

export function parseVersionInfoBuffer(buf) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  function readNode(offset) {
    if (offset + 6 > data.length) throw new Error('VERSION_INFO_TRUNCATED');
    const wLength = data.readUInt16LE(offset);
    const wValueLength = data.readUInt16LE(offset + 2);
    const wType = data.readUInt16LE(offset + 4);
    if (wLength < 6 || offset + wLength > data.length) throw new Error('VERSION_INFO_NODE_LENGTH_INVALID');
    let pos = offset + 6;
    while (pos + 2 <= offset + wLength && data.readUInt16LE(pos) !== 0) pos += 2;
    if (pos + 2 > offset + wLength) throw new Error('VERSION_INFO_KEY_UNTERMINATED');
    const key = data.subarray(offset + 6, pos).toString('utf16le');
    pos = alignUp(pos + 2, 4);
    let value = null;
    if (wValueLength > 0) {
      const byteLen = wType === 1 ? wValueLength * 2 : wValueLength;
      if (pos + byteLen > offset + wLength) throw new Error('VERSION_INFO_VALUE_TRUNCATED');
      value = wType === 1
        ? data.subarray(pos, pos + byteLen).toString('utf16le').replace(/\0+$/, '')
        : Buffer.from(data.subarray(pos, pos + byteLen));
      pos = alignUp(pos + byteLen, 4);
    }
    const children = [];
    const nodeEnd = offset + wLength;
    while (pos < nodeEnd) {
      pos = alignUp(pos, 4);
      if (pos >= nodeEnd) break;
      const child = readNode(pos);
      children.push(child);
      pos += child.wLength;
    }
    return { key, wLength, wValueLength, wType, value, children };
  }

  const root = readNode(0);
  if (root.key !== 'VS_VERSION_INFO' || !Buffer.isBuffer(root.value) || root.value.length < 52) {
    throw new Error('VERSION_INFO_INVALID_ROOT');
  }
  const fixedSig = root.value.readUInt32LE(0);
  if (fixedSig !== 0xfeef04bd) throw new Error('VERSION_INFO_INVALID_FIXED_SIGNATURE');
  const fileMs = root.value.readUInt32LE(8);
  const fileLs = root.value.readUInt32LE(12);
  const strings = {};
  const sfi = root.children.find((c) => c.key === 'StringFileInfo');
  if (sfi && sfi.children.length > 0) {
    for (const entry of sfi.children[0].children) {
      if (typeof entry.value === 'string') strings[entry.key] = entry.value;
    }
  }
  const vfi = root.children.find((c) => c.key === 'VarFileInfo');
  const transNode = vfi?.children.find((c) => c.key === 'Translation');
  const translation = Buffer.isBuffer(transNode?.value) && transNode.value.length >= 4
    ? [transNode.value.readUInt16LE(0), transNode.value.readUInt16LE(2)]
    : null;
  return {
    fixed: {
      major: (fileMs >>> 16) & 0xffff,
      minor: fileMs & 0xffff,
      patch: (fileLs >>> 16) & 0xffff,
      build: fileLs & 0xffff,
    },
    strings,
    translation,
  };
}

export function parsePe32Plus(peBytes) {
  const buf = Buffer.isBuffer(peBytes) ? peBytes : Buffer.from(peBytes);
  if (buf.length < 0x100 || buf.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('PE_INVALID_DOS_HEADER');
  }
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset + 24 > buf.length || buf.readUInt32LE(peOffset) !== 0x00004550) {
    throw new Error('PE_INVALID_NT_SIGNATURE');
  }
  const machine = buf.readUInt16LE(peOffset + 4);
  const numberOfSections = buf.readUInt16LE(peOffset + 6);
  const sizeOfOptionalHeader = buf.readUInt16LE(peOffset + 20);
  if (machine !== IMAGE_FILE_MACHINE_AMD64) throw new Error(`PE_NOT_AMD64:${machine.toString(16)}`);

  const optOffset = peOffset + 24;
  if (optOffset + sizeOfOptionalHeader > buf.length) throw new Error('PE_OPTIONAL_HEADER_TRUNCATED');
  const magic = buf.readUInt16LE(optOffset);
  if (magic !== IMAGE_NT_OPTIONAL_HDR64_MAGIC) throw new Error(`PE_NOT_PE32PLUS:${magic.toString(16)}`);

  const sizeOfInitializedData = buf.readUInt32LE(optOffset + 8);
  const addressOfEntryPoint = buf.readUInt32LE(optOffset + 16);
  const sectionAlignment = buf.readUInt32LE(optOffset + 32);
  const fileAlignment = buf.readUInt32LE(optOffset + 36);
  const sizeOfImage = buf.readUInt32LE(optOffset + 56);
  const sizeOfHeaders = buf.readUInt32LE(optOffset + 60);
  const numberOfRvaAndSizes = buf.readUInt32LE(optOffset + 108);
  const ddOffset = optOffset + 112;
  if (numberOfRvaAndSizes < 5 || ddOffset + numberOfRvaAndSizes * 8 > optOffset + sizeOfOptionalHeader) {
    throw new Error('PE_DATA_DIRECTORIES_TRUNCATED');
  }

  const dataDirectories = [];
  for (let i = 0; i < numberOfRvaAndSizes; i += 1) {
    dataDirectories.push({
      index: i,
      rva: buf.readUInt32LE(ddOffset + i * 8),
      size: buf.readUInt32LE(ddOffset + i * 8 + 4),
    });
  }
  const rsrcRva = dataDirectories[2].rva;
  const rsrcSize = dataDirectories[2].size;
  const securityRva = dataDirectories[4].rva;
  const securitySize = dataDirectories[4].size;

  const sectionTableOffset = optOffset + sizeOfOptionalHeader;
  const sectionTableEnd = sectionTableOffset + numberOfSections * 40;
  if (sectionTableEnd > buf.length || sizeOfHeaders > buf.length) {
    throw new Error('PE_SECTION_TABLE_TRUNCATED');
  }
  const sections = [];
  for (let i = 0; i < numberOfSections; i += 1) {
    const o = sectionTableOffset + i * 40;
    const rawName = buf.subarray(o, o + 8);
    const name = rawName.toString('ascii').replace(/\0+$/, '');
    const virtualSize = buf.readUInt32LE(o + 8);
    const virtualAddress = buf.readUInt32LE(o + 12);
    const sizeOfRawData = buf.readUInt32LE(o + 16);
    const pointerToRawData = buf.readUInt32LE(o + 20);
    const characteristics = buf.readUInt32LE(o + 36);
    if (pointerToRawData + sizeOfRawData > buf.length) {
      throw new Error(`PE_SECTION_BOUNDS_INVALID:${name}`);
    }
    sections.push({
      index: i,
      headerOffset: o,
      name,
      virtualSize,
      virtualAddress,
      sizeOfRawData,
      pointerToRawData,
      characteristics,
    });
  }

  return {
    peOffset,
    optOffset,
    ddOffset,
    numberOfSections,
    sizeOfOptionalHeader,
    sizeOfInitializedData,
    addressOfEntryPoint,
    sectionAlignment,
    fileAlignment,
    sizeOfImage,
    sizeOfHeaders,
    dataDirectories,
    rsrcRva,
    rsrcSize,
    securityRva,
    securitySize,
    sectionTableOffset,
    sectionTableEnd,
    sections,
  };
}

function computeSizeOfInitializedData(sections) {
  let total = 0;
  for (const s of sections) {
    if ((s.characteristics & IMAGE_SCN_CNT_INITIALIZED_DATA) !== 0) {
      total = (total + s.sizeOfRawData) >>> 0;
    }
  }
  return total;
}

function canPatchResourceSectionInPlace(peInfo, orig, origRsrcSec, probeLength, alignedRawSize) {
  if (!origRsrcSec) return false;
  if (origRsrcSec.name !== '.rsrc') return false;
  if (origRsrcSec.virtualAddress !== peInfo.rsrcRva) return false;
  const disallowedChars = 0x00000020 | 0x20000000 | 0x80000000; // CNT_CODE | MEM_EXECUTE | MEM_WRITE
  if ((origRsrcSec.characteristics & disallowedChars) !== 0) return false;
  if (origRsrcSec.pointerToRawData === 0 || origRsrcSec.pointerToRawData + origRsrcSec.sizeOfRawData > orig.length) {
    return false;
  }
  if (peInfo.rsrcSize > 0 && origRsrcSec.virtualSize > alignUp(peInfo.rsrcSize, peInfo.fileAlignment)) {
    return false;
  }
  if (alignedRawSize > origRsrcSec.sizeOfRawData) return false;
  const origVirtualEnd = origRsrcSec.virtualAddress + alignUp(Math.max(origRsrcSec.virtualSize, origRsrcSec.sizeOfRawData), peInfo.sectionAlignment);
  if (peInfo.addressOfEntryPoint > 0 &&
      peInfo.addressOfEntryPoint >= origRsrcSec.virtualAddress &&
      peInfo.addressOfEntryPoint < origVirtualEnd) {
    return false;
  }
  const sharesDataDirectory = peInfo.dataDirectories.some((dd) => (
    dd.index !== 2 && dd.index !== 4 && dd.rva > 0 && dd.size > 0 &&
    dd.rva >= origRsrcSec.virtualAddress && dd.rva < origVirtualEnd
  ));
  if (sharesDataDirectory) return false;
  let nextSectionRva = null;
  for (const s of peInfo.sections) {
    if (s.virtualAddress > origRsrcSec.virtualAddress && (nextSectionRva === null || s.virtualAddress < nextSectionRva)) {
      nextSectionRva = s.virtualAddress;
    }
  }
  const virtualSlotEnd = nextSectionRva !== null ? nextSectionRva : peInfo.sizeOfImage;
  const requiredVirtualEnd = origRsrcSec.virtualAddress + alignUp(probeLength, peInfo.sectionAlignment);
  return requiredVirtualEnd <= virtualSlotEnd;
}

function rvaToRawOffset(sections, rva) {
  for (const s of sections) {
    const span = Math.max(s.virtualSize, s.sizeOfRawData);
    if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
      return s.pointerToRawData + (rva - s.virtualAddress);
    }
  }
  throw new Error(`PE_RVA_UNMAPPED:0x${rva.toString(16)}`);
}

export function parseResourceTree(peBytes, peInfo) {
  if (!peInfo.rsrcRva) return [];
  const rsrcSection = peInfo.sections.find(
    (s) => peInfo.rsrcRva >= s.virtualAddress && peInfo.rsrcRva < s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData)
  );
  if (!rsrcSection) throw new Error('PE_RSRC_SECTION_NOT_FOUND');
  const rsrcBaseRaw = rvaToRawOffset(peInfo.sections, peInfo.rsrcRva);
  const leaves = [];

  function walk(relOffset, pathIds) {
    const dirOff = rsrcBaseRaw + relOffset;
    if (dirOff + 16 > peBytes.length) throw new Error('PE_RSRC_DIR_TRUNCATED');
    const namedCount = peBytes.readUInt16LE(dirOff + 12);
    const idCount = peBytes.readUInt16LE(dirOff + 14);
    const total = namedCount + idCount;
    for (let i = 0; i < total; i += 1) {
      const eOff = dirOff + 16 + i * 8;
      if (eOff + 8 > peBytes.length) throw new Error('PE_RSRC_ENTRY_TRUNCATED');
      const rawNameOrId = peBytes.readUInt32LE(eOff);
      const rawOffsetToData = peBytes.readUInt32LE(eOff + 4);
      let label;
      if (rawNameOrId & 0x80000000) {
        const strOff = rsrcBaseRaw + (rawNameOrId & 0x7fffffff);
        if (strOff + 2 > peBytes.length) throw new Error('PE_RSRC_STRING_TRUNCATED');
        const charLen = peBytes.readUInt16LE(strOff);
        if (strOff + 2 + charLen * 2 > peBytes.length) throw new Error('PE_RSRC_STRING_BODY_TRUNCATED');
        label = peBytes.subarray(strOff + 2, strOff + 2 + charLen * 2).toString('utf16le');
      } else {
        label = rawNameOrId;
      }
      if (rawOffsetToData & 0x80000000) {
        if (pathIds.length >= 2) throw new Error('PE_RSRC_DEPTH_EXCEEDED');
        walk(rawOffsetToData & 0x7fffffff, [...pathIds, label]);
      } else {
        if (pathIds.length !== 2) throw new Error('PE_RSRC_LEAF_DEPTH_INVALID');
        const leafOff = rsrcBaseRaw + rawOffsetToData;
        if (leafOff + 16 > peBytes.length) throw new Error('PE_RSRC_LEAF_TRUNCATED');
        const dataRva = peBytes.readUInt32LE(leafOff);
        const size = peBytes.readUInt32LE(leafOff + 4);
        const codePage = peBytes.readUInt32LE(leafOff + 8);
        const rawDataOff = rvaToRawOffset(peInfo.sections, dataRva);
        if (rawDataOff + size > peBytes.length) throw new Error('PE_RSRC_LEAF_DATA_TRUNCATED');
        leaves.push({
          type: pathIds[0],
          name: pathIds[1],
          lang: label,
          codePage,
          data: Buffer.from(peBytes.subarray(rawDataOff, rawDataOff + size)),
        });
      }
    }
  }

  walk(0, []);
  return leaves;
}

export function serializeResourceSection(leaves, sectionBaseRva) {
  // Build nested sorted map: type -> name -> lang -> leaf
  const typeMap = new Map();
  for (const leaf of leaves) {
    if (!typeMap.has(leaf.type)) typeMap.set(leaf.type, new Map());
    const nameMap = typeMap.get(leaf.type);
    if (!nameMap.has(leaf.name)) nameMap.set(leaf.name, new Map());
    nameMap.get(leaf.name).set(leaf.lang, leaf);
  }

  const dirs = [];
  const namedStrings = new Map();
  const dataEntries = [];

  function registerString(s) {
    if (!namedStrings.has(s)) namedStrings.set(s, null);
  }

  function buildDirNode(map, depth) {
    const keys = [...map.keys()].sort(compareResourceId);
    const namedCount = keys.filter((k) => typeof k === 'string').length;
    const idCount = keys.length - namedCount;
    const dir = { offset: 0, namedCount, idCount, entries: [] };
    dirs.push(dir);
    for (const k of keys) {
      if (typeof k === 'string') registerString(k);
      const val = map.get(k);
      if (depth < 2) {
        const childDir = buildDirNode(val, depth + 1);
        dir.entries.push({ key: k, isDir: true, target: childDir });
      } else {
        const entry = { offset: 0, leaf: val, payloadOffset: 0 };
        dataEntries.push(entry);
        dir.entries.push({ key: k, isDir: false, target: entry });
      }
    }
    return dir;
  }

  buildDirNode(typeMap, 0);

  let cursor = 0;
  for (const dir of dirs) {
    dir.offset = cursor;
    cursor += 16 + (dir.namedCount + dir.idCount) * 8;
  }
  const stringChunks = [];
  for (const s of [...namedStrings.keys()].sort(compareResourceId)) {
    namedStrings.set(s, cursor);
    const utf16 = Buffer.from(s, 'utf16le');
    const chunk = Buffer.alloc(2 + utf16.length, 0);
    chunk.writeUInt16LE(s.length, 0);
    utf16.copy(chunk, 2);
    stringChunks.push({ offset: cursor, buf: chunk });
    cursor += chunk.length;
  }
  cursor = alignUp(cursor, 4);

  for (const de of dataEntries) {
    de.offset = cursor;
    cursor += 16;
  }
  for (const de of dataEntries) {
    cursor = alignUp(cursor, 4);
    de.payloadOffset = cursor;
    cursor += de.leaf.data.length;
  }
  const totalSize = alignUp(cursor, 4);
  const out = Buffer.alloc(totalSize, 0);

  for (const dir of dirs) {
    out.writeUInt16LE(dir.namedCount, dir.offset + 12);
    out.writeUInt16LE(dir.idCount, dir.offset + 14);
    dir.entries.forEach((entry, idx) => {
      const eOff = dir.offset + 16 + idx * 8;
      const nameVal = typeof entry.key === 'string'
        ? ((0x80000000 | namedStrings.get(entry.key)) >>> 0)
        : (entry.key >>> 0);
      const offVal = entry.isDir
        ? ((0x80000000 | entry.target.offset) >>> 0)
        : (entry.target.offset >>> 0);
      out.writeUInt32LE(nameVal, eOff);
      out.writeUInt32LE(offVal, eOff + 4);
    });
  }
  for (const item of stringChunks) {
    item.buf.copy(out, item.offset);
  }
  for (const de of dataEntries) {
    out.writeUInt32LE((sectionBaseRva + de.payloadOffset) >>> 0, de.offset);
    out.writeUInt32LE(de.leaf.data.length >>> 0, de.offset + 4);
    out.writeUInt32LE((de.leaf.codePage || 0) >>> 0, de.offset + 8);
    out.writeUInt32LE(0, de.offset + 12);
    de.leaf.data.copy(out, de.payloadOffset);
  }
  return out;
}

export function buildGroupIconBuffer(icoEntries, startingIconId = 1) {
  const out = Buffer.alloc(6 + icoEntries.length * 14, 0);
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2);
  out.writeUInt16LE(icoEntries.length, 4);
  icoEntries.forEach((entry, index) => {
    const off = 6 + index * 14;
    out.writeUInt8(entry.widthByte, off);
    out.writeUInt8(entry.heightByte, off + 1);
    out.writeUInt8(entry.colorCount, off + 2);
    out.writeUInt8(entry.reserved, off + 3);
    out.writeUInt16LE(entry.planes, off + 4);
    out.writeUInt16LE(entry.bitCount, off + 6);
    out.writeUInt32LE(entry.bytesInRes, off + 8);
    out.writeUInt16LE(startingIconId + index, off + 12);
  });
  return out;
}

export function patchExecutableResources(peBytes, { icoBytes, versionInfo } = {}) {
  const orig = Buffer.isBuffer(peBytes) ? peBytes : Buffer.from(peBytes);
  const peInfo = parsePe32Plus(orig);
  if (peInfo.securityRva !== 0 || peInfo.securitySize !== 0) {
    throw new Error('PE_SIGNED_BINARY_UNSUPPORTED');
  }
  if (!icoBytes) throw new Error('PE_PATCH_ICO_REQUIRED');

  const parsedIco = parseIcoFile(icoBytes);
  const existingLeaves = parseResourceTree(orig, peInfo);
  const preservedLeaves = existingLeaves.filter(
    (leaf) => leaf.type !== RT_ICON && leaf.type !== RT_GROUP_ICON && leaf.type !== RT_VERSION
  );

  const iconLeaves = parsedIco.entries.map((entry, idx) => ({
    type: RT_ICON,
    name: idx + 1,
    lang: LANG_EN_US,
    codePage: 0,
    data: entry.data,
  }));
  const groupIconLeaf = {
    type: RT_GROUP_ICON,
    name: 1,
    lang: LANG_EN_US,
    codePage: 0,
    data: buildGroupIconBuffer(parsedIco.entries, 1),
  };
  const verBuf = buildVersionInfoBuffer(versionInfo);
  const versionLeaf = {
    type: RT_VERSION,
    name: 1,
    lang: LANG_EN_US,
    codePage: 0,
    data: verBuf,
  };

  const allLeaves = [...preservedLeaves, ...iconLeaves, groupIconLeaf, versionLeaf];
  const origRsrcSec = peInfo.rsrcRva
    ? peInfo.sections.find(
        (s) => peInfo.rsrcRva >= s.virtualAddress && peInfo.rsrcRva < s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData)
      )
    : null;

  // Measure size at candidate RVA first (serialized size is RVA-independent)
  const probeRsrc = serializeResourceSection(allLeaves, origRsrcSec ? origRsrcSec.virtualAddress : 0x1000);
  const alignedRawSize = alignUp(probeRsrc.length, peInfo.fileAlignment);

  if (canPatchResourceSectionInPlace(peInfo, orig, origRsrcSec, probeRsrc.length, alignedRawSize)) {
    const out = Buffer.from(orig);
    const rsrcData = serializeResourceSection(allLeaves, origRsrcSec.virtualAddress);
    out.fill(0, origRsrcSec.pointerToRawData, origRsrcSec.pointerToRawData + origRsrcSec.sizeOfRawData);
    rsrcData.copy(out, origRsrcSec.pointerToRawData);
    out.writeUInt32LE(rsrcData.length >>> 0, origRsrcSec.headerOffset + 8);
    out.writeUInt32LE(computeSizeOfInitializedData(peInfo.sections) >>> 0, peInfo.optOffset + 8);
    out.writeUInt32LE(origRsrcSec.virtualAddress >>> 0, peInfo.ddOffset + 2 * 8);
    out.writeUInt32LE(rsrcData.length >>> 0, peInfo.ddOffset + 2 * 8 + 4);
    out.writeUInt32LE(0, peInfo.optOffset + 64); // CheckSum = 0
    return {
      bytes: out,
      summary: {
        mode: 'in_place',
        rsrcRva: origRsrcSec.virtualAddress,
        rsrcSize: rsrcData.length,
        iconCount: iconLeaves.length,
        preservedCount: preservedLeaves.length,
      },
    };
  }

  // Append a new .rsrc section cleanly without shifting any existing section offsets or RVAs
  let minSectionRawPtr = null;
  for (const s of peInfo.sections) {
    if (s.pointerToRawData > 0 && s.sizeOfRawData > 0) {
      if (minSectionRawPtr === null || s.pointerToRawData < minSectionRawPtr) {
        minSectionRawPtr = s.pointerToRawData;
      }
    }
  }
  if (peInfo.sectionTableEnd + 40 > peInfo.sizeOfHeaders ||
      (minSectionRawPtr !== null && peInfo.sectionTableEnd + 40 > minSectionRawPtr)) {
    throw new Error('PE_NO_HEADER_SLACK_FOR_SECTION');
  }
  const slack = orig.subarray(peInfo.sectionTableEnd, peInfo.sectionTableEnd + 40);
  if (slack.some((b) => b !== 0)) {
    throw new Error('PE_HEADER_SLACK_NONZERO');
  }

  let maxEndRva = 0;
  let maxEndRaw = orig.length;
  for (const s of peInfo.sections) {
    maxEndRva = Math.max(maxEndRva, s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData));
    maxEndRaw = Math.max(maxEndRaw, s.pointerToRawData + s.sizeOfRawData);
  }
  const newRva = alignUp(maxEndRva, peInfo.sectionAlignment);
  const newRawPtr = alignUp(maxEndRaw, peInfo.fileAlignment);
  const rsrcData = serializeResourceSection(allLeaves, newRva);
  const newRawSize = alignUp(rsrcData.length, peInfo.fileAlignment);
  const newTotalBytes = newRawPtr + newRawSize;
  const newSizeOfImage = alignUp(newRva + rsrcData.length, peInfo.sectionAlignment);
  const newSectionChars = (IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ) >>> 0;
  const newSizeOfInitializedData = computeSizeOfInitializedData([
    ...peInfo.sections,
    { sizeOfRawData: newRawSize, characteristics: newSectionChars },
  ]);

  const out = Buffer.alloc(newTotalBytes, 0);
  orig.copy(out, 0);

  if (origRsrcSec) {
    Buffer.from('.rsrc_o\0', 'ascii').copy(out, origRsrcSec.headerOffset);
  }

  const hdrOff = peInfo.sectionTableEnd;
  Buffer.from('.rsrc\0\0\0', 'ascii').copy(out, hdrOff);
  out.writeUInt32LE(rsrcData.length >>> 0, hdrOff + 8);
  out.writeUInt32LE(newRva >>> 0, hdrOff + 12);
  out.writeUInt32LE(newRawSize >>> 0, hdrOff + 16);
  out.writeUInt32LE(newRawPtr >>> 0, hdrOff + 20);
  out.writeUInt32LE(newSectionChars, hdrOff + 36);

  out.writeUInt16LE(peInfo.numberOfSections + 1, peInfo.peOffset + 6);
  out.writeUInt32LE(newSizeOfInitializedData >>> 0, peInfo.optOffset + 8);
  out.writeUInt32LE(newSizeOfImage >>> 0, peInfo.optOffset + 56);
  out.writeUInt32LE(0, peInfo.optOffset + 64); // CheckSum = 0
  out.writeUInt32LE(newRva >>> 0, peInfo.ddOffset + 2 * 8);
  out.writeUInt32LE(rsrcData.length >>> 0, peInfo.ddOffset + 2 * 8 + 4);

  rsrcData.copy(out, newRawPtr);

  return {
    bytes: out,
    summary: {
      mode: 'append_section',
      rsrcRva: newRva,
      rsrcSize: rsrcData.length,
      iconCount: iconLeaves.length,
      preservedCount: preservedLeaves.length,
    },
  };
}

export function verifyPatchedExecutable(peBytes, expected = {}) {
  const buf = Buffer.isBuffer(peBytes) ? peBytes : Buffer.from(peBytes);
  const peInfo = parsePe32Plus(buf);
  const expectedInitializedData = computeSizeOfInitializedData(peInfo.sections);
  if (peInfo.sizeOfInitializedData !== expectedInitializedData) {
    throw new Error(`VERIFY_PE_SIZE_OF_INITIALIZED_DATA_MISMATCH:${peInfo.sizeOfInitializedData}!=${expectedInitializedData}`);
  }
  const leaves = parseResourceTree(buf, peInfo);

  const grpLeaf = leaves.find((l) => l.type === RT_GROUP_ICON && l.name === 1);
  if (!grpLeaf || grpLeaf.data.length < 6) throw new Error('VERIFY_PE_GROUP_ICON_MISSING');
  const icoCount = grpLeaf.data.readUInt16LE(4);
  if (grpLeaf.data.readUInt16LE(0) !== 0 || grpLeaf.data.readUInt16LE(2) !== 1) {
    throw new Error('VERIFY_PE_GROUP_ICON_HEADER_INVALID');
  }
  if (grpLeaf.data.length !== 6 + icoCount * 14) {
    throw new Error('VERIFY_PE_GROUP_ICON_SIZE_MISMATCH');
  }

  const parsedIco = expected.icoBytes ? parseIcoFile(expected.icoBytes) : null;
  if (parsedIco && icoCount !== parsedIco.entries.length) {
    throw new Error(`VERIFY_PE_ICON_COUNT_MISMATCH:${icoCount}!=${parsedIco.entries.length}`);
  }

  const frameSizes = [];
  for (let i = 0; i < icoCount; i += 1) {
    const off = 6 + i * 14;
    const widthByte = grpLeaf.data.readUInt8(off);
    const heightByte = grpLeaf.data.readUInt8(off + 1);
    const bytesInRes = grpLeaf.data.readUInt32LE(off + 8);
    const iconId = grpLeaf.data.readUInt16LE(off + 12);
    const iconLeaf = leaves.find((l) => l.type === RT_ICON && l.name === iconId);
    if (!iconLeaf || iconLeaf.data.length !== bytesInRes) {
      throw new Error(`VERIFY_PE_ICON_FRAME_INVALID:${iconId}`);
    }
    if (parsedIco) {
      const expEntry = parsedIco.entries[i];
      if (widthByte !== expEntry.widthByte || heightByte !== expEntry.heightByte ||
          sha256(iconLeaf.data) !== sha256(expEntry.data)) {
        throw new Error(`VERIFY_PE_ICON_FRAME_HASH_MISMATCH:${i}`);
      }
    }
    frameSizes.push(widthByte === 0 ? 256 : widthByte);
  }

  const verLeaf = leaves.find((l) => l.type === RT_VERSION && l.name === 1);
  if (!verLeaf) throw new Error('VERIFY_PE_VERSION_MISSING');
  const parsedVersion = parseVersionInfoBuffer(verLeaf.data);
  if (expected.versionInfo) {
    for (const [field, key] of [
      ['productName', 'ProductName'],
      ['fileDescription', 'FileDescription'],
      ['companyName', 'CompanyName'],
      ['internalName', 'InternalName'],
      ['originalFilename', 'OriginalFilename'],
      ['fileVersion', 'FileVersion'],
      ['productVersion', 'ProductVersion'],
    ]) {
      if (expected.versionInfo[field] !== undefined && parsedVersion.strings[key] !== expected.versionInfo[field]) {
        throw new Error(`VERIFY_PE_VERSION_MISMATCH:${key}`);
      }
    }
  }

  const manifestLeaf = leaves.find((l) => l.type === RT_MANIFEST && l.name === 1);
  if (expected.manifestSha256 && (!manifestLeaf || sha256(manifestLeaf.data) !== expected.manifestSha256)) {
    throw new Error('VERIFY_PE_MANIFEST_MISMATCH');
  }
  if (expected.originalPeBytes) {
    const origInfo = parsePe32Plus(expected.originalPeBytes);
    const origLeaves = parseResourceTree(expected.originalPeBytes, origInfo)
      .filter((l) => l.type !== RT_ICON && l.type !== RT_GROUP_ICON && l.type !== RT_VERSION);
    const curPreserved = leaves
      .filter((l) => l.type !== RT_ICON && l.type !== RT_GROUP_ICON && l.type !== RT_VERSION);
    if (origLeaves.length !== curPreserved.length) {
      throw new Error('VERIFY_PE_PRESERVED_COUNT_MISMATCH');
    }
    for (const ol of origLeaves) {
      const match = curPreserved.find((cl) => cl.type === ol.type && cl.name === ol.name && cl.lang === ol.lang);
      if (!match || sha256(match.data) !== sha256(ol.data)) {
        throw new Error(`VERIFY_PE_PRESERVED_MISMATCH:${ol.type}:${ol.name}`);
      }
    }
  }

  return {
    ok: true,
    sha256: sha256(buf),
    bytes: buf.length,
    frameSizes,
    version: parsedVersion,
    manifestSha256: manifestLeaf ? sha256(manifestLeaf.data) : null,
  };
}
