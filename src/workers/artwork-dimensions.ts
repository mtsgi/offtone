/** Read encoded dimensions before asking the browser to allocate a decoded image. */
export function artworkDimensions(data: Uint8Array, type: string) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  switch (type) {
    case "image/png":
      if (
        view.byteLength >= 33 &&
        view.getUint32(0) === 0x89504e47 &&
        view.getUint32(4) === 0x0d0a1a0a &&
        view.getUint32(8) === 13 &&
        view.getUint32(12) === 0x49484452
      ) {
        return { width: view.getUint32(16), height: view.getUint32(20) };
      }
      return;
    case "image/jpeg":
      return jpegDimensions(view);
    case "image/webp":
      return webpDimensions(view);
  }
}

function jpegDimensions(view: DataView) {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return;
  let offset = 2;
  while (offset + 3 < view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) return;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 2 >= view.byteLength) return;
    const marker = view.getUint8(offset++);
    // The size must be in a Start of Frame segment before the scan data.
    if (marker === 0xda || marker === 0xd9) return;
    const size = view.getUint16(offset);
    if (size < 2 || offset + size > view.byteLength) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 8) return;
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }
    offset += size;
  }
}

function webpDimensions(view: DataView) {
  // RIFF, WEBP, VP8X, VP8 and VP8L chunk identifiers.
  if (view.byteLength < 20 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250)
    return;
  const end = view.getUint32(4, true) + 8;
  if (end > view.byteLength) return;
  let canvasWidth: number | undefined;
  let canvasHeight: number | undefined;

  for (let offset = 12; offset + 8 <= end;) {
    const chunk = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > end) return;
    if (chunk === 0x56503858) {
      // Extended static images must agree with the bitstream. Animated images
      // keep their existing thumbnail instead of decoding multiple frames here.
      if (size !== 10 || view.getUint8(start) & 0x02) return;
      canvasWidth = 1 + (view.getUint32(start + 3, true) & 0xffffff);
      canvasHeight = 1 + (view.getUint32(start + 6, true) & 0xffffff);
      continue;
    }
    let width: number;
    let height: number;
    if (chunk === 0x56503820) {
      if (
        size < 10 ||
        view.getUint8(start) & 1 ||
        view.getUint8(start + 3) !== 0x9d ||
        view.getUint16(start + 4) !== 0x012a
      )
        return;
      width = view.getUint16(start + 6, true) & 0x3fff;
      height = view.getUint16(start + 8, true) & 0x3fff;
    } else if (chunk === 0x5650384c) {
      if (size < 5 || view.getUint8(start) !== 0x2f) return;
      const bits = view.getUint32(start + 1, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else continue;

    if (canvasWidth !== undefined && (canvasWidth !== width || canvasHeight !== height)) return;
    return { width, height };
  }
}
