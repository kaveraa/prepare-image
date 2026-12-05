import { mimeOf, sniff } from './detect'
import { PrepareImageError } from './errors'
import { readMetadata } from './exif'
import { browserImaging } from './imaging'
import {
  asFormat,
  chooseFormat,
  clampQuality,
  fitWithin,
  mimeOfFormat,
  qualitySteps,
  renameTo,
} from './plan'
import { stripMetadata } from './strip'
import type { Change, DecodedImage, Format, PrepareOptions, PreparedImage } from './types'

const DEFAULT_MAX_SIZE = 2000
const DEFAULT_QUALITY = 0.82
const DEFAULT_BACKGROUND = '#ffffff'
const MAX_SHRINKS = 4

/**
 * Takes the file someone just picked and returns an image ready to upload:
 * readable everywhere, upright, the right size, and free of metadata.
 */
export async function prepareImage(input: Blob, options: PrepareOptions = {}): Promise<PreparedImage> {
  const imaging = options.imaging ?? browserImaging

  stopIfAsked(options.signal)

  let blob: Blob = input
  let bytes = new Uint8Array(await blob.arrayBuffer())
  let kind = sniff(bytes)

  if (kind === 'unknown') {
    throw PrepareImageError.notAnImage(input.type)
  }

  let meta = readMetadata(bytes, kind)
  const changed: Change[] = []

  // Try the browser alone first: Safari reads HEIC without help, and this
  // avoids loading a decoder for nothing.
  let image: DecodedImage

  try {
    image = await imaging.decode(blob, meta.orientation)
  } catch (error) {
    if (options.decodeHeic === undefined) {
      throw kind === 'heic' || kind === 'avif'
        ? PrepareImageError.needsDecoder()
        : PrepareImageError.cannotDecode(error)
    }

    blob = await options.decodeHeic(blob)
    bytes = new Uint8Array(await blob.arrayBuffer())
    kind = sniff(bytes)
    meta = readMetadata(bytes, kind)
    changed.push('decoded-heic')

    stopIfAsked(options.signal)

    try {
      image = await imaging.decode(blob, meta.orientation)
    } catch (second) {
      throw PrepareImageError.cannotDecode(second)
    }
  }

  try {
    const target = fitWithin(image.width, image.height, options.maxSize ?? DEFAULT_MAX_SIZE)
    const format = chooseFormat(options.format ?? 'auto', kind, await imaging.supports('webp'))

    const resized = target.width !== image.width || target.height !== image.height
    const converted = asFormat(kind) !== format
    const rotated = meta.orientation !== 1

    const source = {
      type: mimeOf(kind) ?? input.type,
      bytes: input.size,
      width: image.width,
      height: image.height,
      orientation: meta.orientation,
    }

    // Nothing to change on the pixels: we only remove the metadata,
    // without re-encoding, so without any loss of quality.
    if (options.alwaysReencode !== true && !resized && !converted && !rotated) {
      const cleaned = meta.hasMetadata ? stripMetadata(bytes, kind) : bytes

      if (cleaned !== null && (options.maxBytes === undefined || cleaned.byteLength <= options.maxBytes)) {
        if (meta.hasMetadata) {
          changed.push('metadata-removed')
        }

        const type = mimeOf(kind) ?? input.type

        return {
          file: toFile(new Blob([toBuffer(cleaned)], { type }), input, format),
          format,
          width: image.width,
          height: image.height,
          bytes: cleaned.byteLength,
          source,
          changed,
        }
      }
    }

    if (!(await imaging.supports(format))) {
      throw PrepareImageError.cannotEncode(format)
    }

    const quality = clampQuality(options.quality ?? DEFAULT_QUALITY)
    const background = options.background ?? DEFAULT_BACKGROUND

    // PNG has no quality setting: no point in trying lower.
    let ladder =
      options.maxBytes !== undefined && format !== 'png' ? qualitySteps(quality) : [quality]

    let out: Blob | undefined
    let size = target

    for (let shrink = 0; ; shrink++) {
      for (const step of ladder) {
        stopIfAsked(options.signal)

        try {
          out = await imaging.encode(image, { ...size, format, quality: step, background })
        } catch (error) {
          // Every error of the package carries a code: the canvas ones too.
          throw error instanceof PrepareImageError ? error : PrepareImageError.cannotEncode(format, error)
        }

        if (options.maxBytes === undefined || out.size <= options.maxBytes) {
          break
        }
      }

      if (out === undefined) {
        throw PrepareImageError.cannotEncode(format)
      }

      if (options.maxBytes === undefined || out.size <= options.maxBytes || shrink === MAX_SHRINKS) {
        break
      }

      // The lowest quality is not enough: shrink the dimensions too.
      size = fitWithin(image.width, image.height, Math.round(Math.max(size.width, size.height) * 0.75))
      ladder = ladder.slice(-1)
    }

    const shrunk = size !== target

    if (rotated) {
      changed.push('rotated')
    }

    if (resized || shrunk) {
      changed.push('resized')
    }

    if (converted) {
      changed.push('converted')
    } else if (!resized && !shrunk && !rotated) {
      changed.push('recompressed')
    }

    if (meta.hasMetadata) {
      changed.push('metadata-removed')
    }

    return {
      file: toFile(out, input, format),
      format,
      width: size.width,
      height: size.height,
      bytes: out.size,
      source,
      changed,
    }
  } finally {
    image.close()
  }
}

/**
 * Is this file a HEIC photo? Reads the first bytes only, so a decoder is
 * loaded only when it is really needed.
 */
export async function looksLikeHeic(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer())

  return sniff(head) === 'heic'
}

function toFile(blob: Blob, input: Blob, format: Format): File {
  const name = renameTo(input instanceof File ? input.name : undefined, format)
  const type = blob.type === '' ? mimeOfFormat(format) : blob.type

  return new File([blob], name, { type, lastModified: Date.now() })
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function stopIfAsked(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw PrepareImageError.aborted()
  }
}

export { PrepareImageError } from './errors'
export type { PrepareImageErrorCode } from './errors'
export { sniff } from './detect'
export type { ImageKind } from './detect'
export type {
  Change,
  DecodedImage,
  EncodeOptions,
  Format,
  HeicDecoder,
  Imaging,
  Orientation,
  PrepareOptions,
  PreparedImage,
} from './types'
