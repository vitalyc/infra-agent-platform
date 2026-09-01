/**
 * Read PE FileVersion / ProductVersion without PowerShell.
 * Parses the RT_VERSION resource (VS_VERSIONINFO / StringFileInfo).
 */
const fs = require("fs");

const RT_VERSION = 16;
const VS_FFI_SIGNATURE = 0xfeef04bd;

function align4(n) {
  return (n + 3) & ~3;
}

function readUtf16z(buf, offset, end) {
  let i = offset;
  while (i + 1 < end) {
    if (buf.readUInt16LE(i) === 0) {
      return { text: buf.toString("utf16le", offset, i), next: i + 2 };
    }
    i += 2;
  }
  return { text: buf.toString("utf16le", offset, end), next: end };
}

function parseVersionBlock(buf, offset, end) {
  if (offset + 6 > end) return null;
  const wLength = buf.readUInt16LE(offset);
  const wValueLength = buf.readUInt16LE(offset + 2);
  const wType = buf.readUInt16LE(offset + 4);
  const blockEnd = Math.min(end, offset + wLength);
  if (wLength < 6 || blockEnd > buf.length) return null;

  const key = readUtf16z(buf, offset + 6, blockEnd);
  let pos = align4(key.next);
  const block = { key: key.text, wType, value: null, children: [] };

  if (wValueLength > 0) {
    if (wType === 0) {
      const valueEnd = Math.min(blockEnd, pos + wValueLength);
      block.value = buf.subarray(pos, valueEnd);
      pos = align4(valueEnd);
    } else {
      const str = readUtf16z(buf, pos, blockEnd);
      block.value = str.text;
      pos = align4(str.next);
    }
  }

  while (pos + 6 <= blockEnd) {
    const childLen = buf.readUInt16LE(pos);
    if (childLen < 6) break;
    const child = parseVersionBlock(buf, pos, Math.min(blockEnd, pos + childLen));
    if (!child) break;
    block.children.push(child);
    pos = align4(pos + childLen);
  }
  return block;
}

function formatDwordPair(ms, ls) {
  return `${(ms >>> 16) & 0xffff}.${ms & 0xffff}.${(ls >>> 16) & 0xffff}.${ls & 0xffff}`;
}

function collectStringMap(block, out) {
  if (!block) return;
  if (typeof block.value === "string" && block.key && block.key !== "StringFileInfo" && !/^[0-9A-Fa-f]{8}$/.test(block.key)) {
    if (block.key !== "VarFileInfo" && block.key !== "Translation" && block.key !== "VS_VERSION_INFO") {
      out[block.key] = block.value;
    }
  }
  for (const child of block.children) collectStringMap(child, out);
}

function parseVsVersionInfo(buf) {
  const root = parseVersionBlock(buf, 0, buf.length);
  if (!root) return null;
  const strings = {};
  collectStringMap(root, strings);

  let fileVersionFixed = null;
  let productVersionFixed = null;
  if (root.key === "VS_VERSION_INFO" && Buffer.isBuffer(root.value) && root.value.length >= 20) {
    const ffi = root.value;
    if (ffi.readUInt32LE(0) === VS_FFI_SIGNATURE) {
      fileVersionFixed = formatDwordPair(ffi.readUInt32LE(8), ffi.readUInt32LE(12));
      productVersionFixed = formatDwordPair(ffi.readUInt32LE(16), ffi.readUInt32LE(20));
    }
  }

  return {
    fileVersion: strings.FileVersion || fileVersionFixed || null,
    productVersion: strings.ProductVersion || productVersionFixed || fileVersionFixed || null,
    strings,
  };
}

function rvaToOffset(sections, rva) {
  for (const s of sections) {
    if (rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.sizeOfRawData)) {
      return s.pointerToRawData + (rva - s.virtualAddress);
    }
  }
  return null;
}

function readResourceDir(buf, rootOff, dirOff, entriesWanted) {
  if (dirOff + 16 > buf.length) return [];
  const named = buf.readUInt16LE(dirOff + 12);
  const ids = buf.readUInt16LE(dirOff + 14);
  const count = named + ids;
  const out = [];
  for (let i = 0; i < count; i++) {
    const ent = dirOff + 16 + i * 8;
    if (ent + 8 > buf.length) break;
    const nameOrId = buf.readUInt32LE(ent);
    const offsetField = buf.readUInt32LE(ent + 4);
    const id = nameOrId & 0x80000000 ? null : nameOrId;
    const isDir = Boolean(offsetField & 0x80000000);
    const childOff = rootOff + (offsetField & 0x7fffffff);
    if (entriesWanted && entriesWanted.id != null && id !== entriesWanted.id && id != null) continue;
    out.push({ id, isDir, childOff });
  }
  return out;
}

function findVersionResource(buf, resourceOff, resourceRva, resourceSize) {
  const rootOff = resourceOff;
  const end = Math.min(buf.length, resourceOff + resourceSize);
  const types = readResourceDir(buf, rootOff, resourceOff, { id: RT_VERSION });
  const typeEntries = types.filter((e) => e.id === RT_VERSION);
  for (const typeEnt of typeEntries) {
    if (!typeEnt.isDir) continue;
    const names = readResourceDir(buf, rootOff, typeEnt.childOff, null);
    for (const nameEnt of names) {
      if (!nameEnt.isDir) continue;
      const langs = readResourceDir(buf, rootOff, nameEnt.childOff, null);
      for (const langEnt of langs) {
        if (langEnt.isDir) continue;
        if (langEnt.childOff + 16 > end) continue;
        const dataRva = buf.readUInt32LE(langEnt.childOff);
        const dataSize = buf.readUInt32LE(langEnt.childOff + 4);
        const dataOff = resourceOff + (dataRva - resourceRva);
        if (dataOff < 0 || dataOff + dataSize > buf.length) continue;
        return buf.subarray(dataOff, dataOff + dataSize);
      }
    }
  }
  return null;
}

function extractVersionResource(buf) {
  if (!buf || buf.length < 64) return null;
  if (buf.toString("ascii", 0, 2) !== "MZ") return null;
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length) return null;
  if (buf.toString("ascii", peOff, peOff + 4) !== "PE\0\0") return null;
  const numSections = buf.readUInt16LE(peOff + 6);
  const optSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  if (optOff + optSize > buf.length) return null;
  const magic = buf.readUInt16LE(optOff);
  const isPe32Plus = magic === 0x20b;
  if (magic !== 0x10b && !isPe32Plus) return null;
  const ddOff = optOff + (isPe32Plus ? 112 : 96);
  if (ddOff + 24 > buf.length) return null;
  const resourceRva = buf.readUInt32LE(ddOff + 16);
  const resourceSize = buf.readUInt32LE(ddOff + 20);
  if (!resourceRva || !resourceSize) return null;

  const secOff = optOff + optSize;
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const o = secOff + i * 40;
    if (o + 40 > buf.length) break;
    sections.push({
      virtualSize: buf.readUInt32LE(o + 8),
      virtualAddress: buf.readUInt32LE(o + 12),
      sizeOfRawData: buf.readUInt32LE(o + 16),
      pointerToRawData: buf.readUInt32LE(o + 20),
    });
  }
  const resourceOff = rvaToOffset(sections, resourceRva);
  if (resourceOff == null) return null;
  return findVersionResource(buf, resourceOff, resourceRva, resourceSize);
}

function readFileVersionInfo(filePath) {
  const buf = fs.readFileSync(filePath);
  const resource = extractVersionResource(buf);
  if (!resource) return null;
  return parseVsVersionInfo(resource);
}

function fileVersionInfo(filePath, field) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const info = readFileVersionInfo(filePath);
    if (!info) return null;
    const prop = field === "ProductVersion" ? info.productVersion : info.fileVersion;
    const text = prop != null ? String(prop).trim() : "";
    return text || null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  fileVersionInfo,
  parseVsVersionInfo,
  extractVersionResource,
  readFileVersionInfo,
};
