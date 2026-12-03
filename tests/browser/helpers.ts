/**
 * Test helpers: build images with a canvas, read them back pixel by pixel.
 */

export type Rgba = readonly [number, number, number, number]

/** A working canvas for the tests. */
export function testSurface(width: number, height: number): {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
} {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2d context in test')
  return { canvas, ctx }
}

/** Draws an image and returns the encoded Blob. */
export async function drawToBlob(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  type = 'image/png',
  quality = 0.92,
): Promise<Blob> {
  const { canvas, ctx } = testSurface(width, height)
  draw(ctx)
  return await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed in test'))), type, quality)
  })
}

/** The four quadrants, each in a plain colour. */
export function drawQuadrants(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const halfWidth = width / 2
  const halfHeight = height / 2
  ctx.fillStyle = '#ff0000'
  ctx.fillRect(0, 0, halfWidth, halfHeight)
  ctx.fillStyle = '#0000ff'
  ctx.fillRect(halfWidth, 0, halfWidth, halfHeight)
  ctx.fillStyle = '#00ff00'
  ctx.fillRect(0, halfHeight, halfWidth, halfHeight)
  ctx.fillStyle = '#ffff00'
  ctx.fillRect(halfWidth, halfHeight, halfWidth, halfHeight)
}

/** The pixels of an image Blob, read back through a neutral canvas. */
export class Pixels {
  readonly width: number
  readonly height: number
  readonly data: Uint8ClampedArray

  private constructor(width: number, height: number, data: Uint8ClampedArray) {
    this.width = width
    this.height = height
    this.data = data
  }

  static async from(blob: Blob): Promise<Pixels> {
    const bitmap = await createImageBitmap(blob)
    const { ctx } = testSurface(bitmap.width, bitmap.height)
    ctx.drawImage(bitmap, 0, 0)
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
    bitmap.close()
    return new Pixels(image.width, image.height, image.data)
  }

  at(x: number, y: number): Rgba {
    const index = (y * this.width + x) * 4
    return [
      this.data[index] ?? 0,
      this.data[index + 1] ?? 0,
      this.data[index + 2] ?? 0,
      this.data[index + 3] ?? 0,
    ]
  }

  /** The average colour of an area, alpha included. */
  average(x: number, y: number, width: number, height: number): Rgba {
    let red = 0
    let green = 0
    let blue = 0
    let alpha = 0
    for (let row = y; row < y + height; row += 1) {
      for (let column = x; column < x + width; column += 1) {
        const pixel = this.at(column, row)
        red += pixel[0]
        green += pixel[1]
        blue += pixel[2]
        alpha += pixel[3]
      }
    }
    const count = width * height
    return [red / count, green / count, blue / count, alpha / count]
  }
}

/** Maximum gap between two colours, channel by channel. */
export function colorDistance(left: Rgba, right: Rgba): number {
  let worst = 0
  for (let channel = 0; channel < 4; channel += 1) {
    worst = Math.max(worst, Math.abs((left[channel] ?? 0) - (right[channel] ?? 0)))
  }
  return worst
}

/**
 * Inserts an EXIF APP1 segment carrying an orientation into a JPEG, right
 * after the start marker. The bytes are built by hand: big-endian TIFF
 * header, a single entry, the Orientation field (0x0112).
 */
export function withExifOrientation(
  jpeg: Uint8Array,
  orientation: number,
): Uint8Array<ArrayBuffer> {
  const segment = new Uint8Array(36)
  const view = new DataView(segment.buffer)
  view.setUint16(0, 0xffe1) // APP1 marker
  view.setUint16(2, 34) // segment length, length field included
  segment.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4) // "Exif\0\0"
  view.setUint16(10, 0x4d4d) // "MM": big-endian
  view.setUint16(12, 0x002a) // TIFF magic number
  view.setUint32(14, 8) // offset of the IFD0
  view.setUint16(18, 1) // one entry
  view.setUint16(20, 0x0112) // Orientation
  view.setUint16(22, 3) // type SHORT
  view.setUint32(24, 1) // one element
  view.setUint16(28, orientation)
  view.setUint16(30, 0) // padding
  view.setUint32(32, 0) // no next IFD

  const out = new Uint8Array(jpeg.length + segment.length)
  out.set(jpeg.subarray(0, 2), 0)
  out.set(segment, 2)
  out.set(jpeg.subarray(2), 2 + segment.length)
  return out
}

/** A drawn JPEG then tagged with an EXIF orientation. */
export async function jpegWithOrientation(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  orientation: number,
): Promise<Blob> {
  const plain = await drawToBlob(width, height, draw, 'image/jpeg', 0.95)
  const bytes = new Uint8Array(await plain.arrayBuffer())
  return new Blob([withExifOrientation(bytes, orientation)], { type: 'image/jpeg' })
}
