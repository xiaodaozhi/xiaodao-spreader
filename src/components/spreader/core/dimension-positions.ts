export type DimensionPosition = (index: number) => number | undefined;

/** 位置 = 默认尺寸 × 序号 + 前面所有非默认尺寸的累计差值。 */
export function createDimensionPositions(
  count: number,
  defaultSize: number,
  affected: ReadonlySet<number>,
  getSize: (index: number) => number,
): DimensionPosition {
  const indices: number[] = [];
  const offsets = [0];
  let offset = 0;
  for (const index of [...affected].sort((a, b) => a - b)) {
    if (!Number.isInteger(index) || index < 0 || index >= count) continue;
    const delta = getSize(index) - defaultSize;
    if (delta === 0) continue;
    indices.push(index);
    offset += delta;
    offsets.push(offset);
  }

  return index => {
    if (index < 0 || index > count) return undefined;
    let start = 0;
    let end = indices.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (indices[mid]! < index) start = mid + 1;
      else end = mid;
    }
    return index * defaultSize + offsets[start]!;
  };
}

export function hitDimension(pixel: number, count: number, position: DimensionPosition): number {
  if (!Number.isFinite(pixel) || pixel < 0 || pixel >= position(count)!) return -1;
  let start = 0;
  let end = count - 1;
  while (start < end) {
    const mid = Math.floor((start + end + 1) / 2);
    if (position(mid)! <= pixel) start = mid;
    else end = mid - 1;
  }
  return start;
}
