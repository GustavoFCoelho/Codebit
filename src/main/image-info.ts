// Size and transparency, read from the PNG header and chunks.
export function pngInfo(bytes: Buffer) {
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  let alpha = colorType === 4 || colorType === 6;
  for (let at = 8; !alpha && at + 8 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "tRNS") alpha = true;
    if (type === "IDAT" || type === "IEND") break;
    at += 12 + length;
  }
  return { width, height, alpha };
}

// Parse GIF blocks rather than searching for marker bytes inside compressed data.
export function imageInfo(bytes: Buffer) {
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return {
      ...pngInfo(bytes),
      format: "png" as const,
      frames: 1,
      durationMs: 0,
    };
  const invalid = () =>
    new Error(
      "O provedor retornou uma imagem inválida ou um formato incompatível (use PNG ou GIF).",
    );
  if (bytes.length < 14 || !/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6)))
    throw invalid();
  const width = bytes.readUInt16LE(6),
    height = bytes.readUInt16LE(8);
  let at = 13 + (bytes[10] & 128 ? 3 * 2 ** ((bytes[10] & 7) + 1) : 0);
  let frames = 0,
    durationMs = 0,
    delay = 0,
    alpha = false;
  const skip = () => {
    while (at < bytes.length) {
      const size = bytes[at++];
      if (size === 0) return;
      at += size;
    }
    throw invalid();
  };
  while (at < bytes.length) {
    const marker = bytes[at++];
    if (marker === 0x3b) {
      if (!frames || !width || !height) throw invalid();
      return {
        width,
        height,
        alpha,
        format: "gif" as const,
        frames,
        durationMs,
      };
    }
    if (marker === 0x21) {
      const label = bytes[at++];
      if (label === 0xf9) {
        if (at + 6 > bytes.length || bytes[at] !== 4 || bytes[at + 5] !== 0)
          throw invalid();
        alpha ||= !!(bytes[at + 1] & 1);
        delay = bytes.readUInt16LE(at + 2) * 10;
      }
      skip();
    } else if (marker === 0x2c) {
      if (at + 9 > bytes.length) throw invalid();
      const packed = bytes[at + 8];
      at += 9 + (packed & 128 ? 3 * 2 ** ((packed & 7) + 1) : 0);
      at++; // LZW minimum code size
      skip();
      frames++;
      durationMs += delay;
      delay = 0;
    } else throw invalid();
  }
  throw invalid();
}
