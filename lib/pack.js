import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { basename } from "node:path";

const HEADER = 65536,
  ENTRY = 128,
  ALIGN = 2097152;
export class ContinuationPart extends Error {}

// The first file owns the section directory. Offsets are relative to the
// section's file, so checking overlaps across different parts is incorrect.
export async function inspectSections(path, first, header, size) {
  const version = header.readUInt32LE(8);
  if (version !== 2 && version !== 3)
    throw new Error("Basalt requires model format v2 or v3");
  const count = header.readUInt32LE(12),
    extra = header[25];
  if (header[24] && version === 3)
    throw new ContinuationPart("Select part 1 (-01.basalt)");
  if (
    header[24] ||
    (version === 2 && extra) ||
    extra > 98 ||
    !count ||
    count > 511 ||
    64 + count * ENTRY + extra * 40 > HEADER
  )
    throw new Error("Invalid Basalt section count or part index");
  if (header.readBigUInt64LE(16) !== BigInt(size))
    throw new Error("Truncated Basalt model file");
  if (extra && !path.endsWith("-01.basalt"))
    throw new Error("First Basalt part must end in -01.basalt");
  const id = header.subarray(32, 64);
  const parts = [{ path, size }],
    sections = new Map(),
    table = createHash("sha256");
  for (let i = 1; i <= extra; i++) {
    const at = 64 + count * ENTRY + 40 * (i - 1);
    const sibling =
      path.slice(0, -10) + "-" + String(i + 1).padStart(2, "0") + ".basalt";
    const handle = await open(sibling, "r");
    try {
      const h = Buffer.alloc(64),
        st = await handle.stat();
      if (
        !st.isFile() ||
        st.size < HEADER ||
        (await handle.read(h, 0, h.length, 0)).bytesRead !== h.length ||
        h.toString("ascii", 0, 8) !== "BASALTMF" ||
        h.readUInt32LE(8) !== 3 ||
        h[24] !== i ||
        h[25] !== extra ||
        !h.subarray(32).equals(id) ||
        !id.equals(header.subarray(at + 8, at + 40)) ||
        h.readBigUInt64LE(16) !== BigInt(st.size) ||
        header.readBigUInt64LE(at) !== BigInt(st.size)
      )
        throw new Error(
          "Truncated or mismatched Basalt part " + basename(sibling),
        );
      parts.push({ path: sibling, size: st.size });
    } finally {
      await handle.close();
    }
  }
  for (let i = 0; i < count; i++) {
    const at = 64 + i * ENTRY;
    const name = header
      .subarray(at, at + 64)
      .toString()
      .replace(/\0.*$/s, "");
    const offset = header.readBigUInt64LE(at + 64),
      bytes = header.readBigUInt64LE(at + 72),
      part = header[at + 112];
    if (
      !name ||
      sections.has(name) ||
      !parts[part] ||
      offset < BigInt(HEADER) ||
      offset % BigInt(ALIGN) ||
      offset + bytes > BigInt(parts[part].size)
    )
      throw new Error("Invalid Basalt section table");
    table
      .update(name)
      .update(Buffer.from([0, part]))
      .update(header.subarray(at + 64, at + 112));
    sections.set(name, {
      part,
      offset: Number(offset),
      bytes: Number(bytes),
      hash: header.subarray(at + 80, at + 112),
    });
  }
  if (extra && !table.digest().equals(id))
    throw new Error("Basalt split pack identity mismatch");
  const sorted = [...sections.values()].sort(
    (a, b) => a.part - b.part || a.offset - b.offset,
  );
  for (let i = 1; i < sorted.length; i++)
    if (
      sorted[i].part === sorted[i - 1].part &&
      sorted[i].offset < sorted[i - 1].offset + sorted[i - 1].bytes
    )
      throw new Error("Overlapping Basalt sections");
  const entry = sections.get("meta");
  if (!entry || !entry.bytes || entry.bytes > 64 * 1024 * 1024)
    throw new Error("Missing or oversized Basalt metadata");
  const data = Buffer.alloc(entry.bytes);
  const source = entry.part ? await open(parts[entry.part].path, "r") : first;
  try {
    if (
      (await source.read(data, 0, data.length, entry.offset)).bytesRead !==
      data.length
    )
      throw new Error("Truncated metadata");
  } finally {
    if (source !== first) await source.close();
  }
  if (!createHash("sha256").update(data).digest().equals(entry.hash))
    throw new Error("Basalt metadata checksum mismatch");
  const meta = JSON.parse(data.toString());
  const info =
    version === 3
      ? {
          formatVersion: version,
          ...(extra ? { packId: id.toString("hex"), parts } : {}),
        }
      : {};
  return {
    sections,
    meta,
    info,
    packSize: parts.reduce((n, p) => n + p.size, 0),
  };
}
