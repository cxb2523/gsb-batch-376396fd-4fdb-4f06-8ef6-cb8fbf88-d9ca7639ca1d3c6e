'use strict'

// eDesktop application icon generator.
//
// One design is rendered at every Windows icon tier (16..256):
//   * 16/20/24/32 use a pixel-hinted integer grid derived from the same 256-unit
//     design. Tile slots are snapped to whole pixels with guaranteed separator
//     columns/rows, so the four blocks stay distinct at taskbar/tray/Explorer
//     sizes instead of being a shrunken blur.
//   * 40..256 render the full layered artwork (gradients, sheets, shadows,
//     gloss) from the shared 256-unit geometry with supersampling.
//
// The renderer accumulates premultiplied samples and unpremultiplies the final
// pixel. Averaging straight RGBA samples (the previous implementation) mixed
// transparent black samples into edge pixels and produced the gray/dirty halo
// visible around the 16px icon.
//
// Outputs are written atomically (temp file + rename) and stale tier files /
// temp leftovers are pruned, so repeated runs stay byte-stable and an
// interruption can never leave a half-written tier behind.
//
// The module is side-effect free on require; `node scripts/generate-app-icon.cjs`
// runs the CLI. The exported generateIconSet() lets an in-process harness build
// several independent sets without sharing intermediate pixel state.

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const DEFAULT_OUTPUT_DIRECTORY = path.join(__dirname, '..', 'assets')
const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
// DPI representations wired in electron/main.cjs (1x/1.25x/1.5x/2x).
const TRAY_SIZES = [16, 20, 24, 32]
const MASTER_SIZE = 256
// At or below this size the pixel-hinted layout is used; above it the full
// 256-unit artwork is scaled with supersampling. This matches the Windows
// shell/taskbar/Explorer tier range (16..64 physical at 100-200% DPI).
const HINTED_MAX_SIZE = 64

const ASSET_PREFIX = 'app-icon'
const TIER_FILE_PATTERN = /^app-icon-(\d+)\.png$/
const TEMP_PREFIX = '.app-icon-gen-'
const TEMP_SUFFIX = '.tmp'

// Shared 256-unit design. Every renderer (rich master and pixel-hinted small
// tiers) derives its geometry from these anchors so corner radii, sheet
// positions and the 2x2 tile arrangement stay proportional across sizes.
const DESIGN = {
  base: { bounds: [18, 18, 238, 238], radius: 52 },
  backPane: { bounds: [91, 56, 208, 179], radius: 28 },
  frontPane: { bounds: [49, 79, 190, 220], radius: 31 },
  header: { bounds: [72, 101, 136, 114], radius: 6.5 },
  // Master tiles are 39x31 (slightly landscape rounded blocks) with a 10-unit
  // gap on both axes: block spans 72..160 x 129..201.
  tileGap: 10,
  tiles: [
    { bounds: [72, 129, 111, 160], radius: 8, start: [104, 201, 255], end: [47, 119, 224] },
    { bounds: [121, 129, 160, 160], radius: 8, start: [238, 249, 255], end: [178, 219, 249] },
    { bounds: [72, 170, 111, 201], radius: 8, start: [218, 241, 255], end: [139, 199, 242] },
    { bounds: [121, 170, 160, 201], radius: 8, start: [70, 148, 236], end: [37, 91, 193] },
  ],
}

// ---------------------------------------------------------------------------
// PNG / CRC / ICO encoding (deterministic, dependency free)
// ---------------------------------------------------------------------------

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
  }
  return value >>> 0
})

const crc32 = (buffer) => {
  let value = 0xffffffff
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

const pngChunk = (type, data = Buffer.alloc(0)) => {
  const typeBuffer = Buffer.from(type, 'ascii')
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])))
  return Buffer.concat([size, typeBuffer, data, checksum])
}

const encodePng = (width, height, pixels) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // color type RGBA
  const rows = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width * 4 + 1)
    rows[rowOffset] = 0 // filter: none
    pixels.copy(rows, rowOffset + 1, y * width * 4, (y + 1) * width * 4)
  }
  // Fixed compression settings + no timestamps => byte-identical output on
  // every run for the same pixels.
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    pngChunk('IEND'),
  ])
}

const encodeIco = (entries) => {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(entries.length, 4)
  const directory = Buffer.alloc(entries.length * 16)
  let offset = header.length + directory.length
  entries.forEach(({ size, png }, index) => {
    const entryOffset = index * 16
    directory[entryOffset] = size >= 256 ? 0 : size // 0 means 256
    directory[entryOffset + 1] = size >= 256 ? 0 : size
    directory.writeUInt16LE(1, entryOffset + 4) // color planes
    directory.writeUInt16LE(32, entryOffset + 6) // bits per pixel
    directory.writeUInt32LE(png.length, entryOffset + 8)
    directory.writeUInt32LE(offset, entryOffset + 12)
    offset += png.length
  })
  return Buffer.concat([header, directory, ...entries.map(({ png }) => png)])
}

// ---------------------------------------------------------------------------
// Color / shape primitives (straight RGBA, source-over compositing)
// ---------------------------------------------------------------------------

const clampByte = (value) => Math.max(0, Math.min(255, Math.round(value)))
const clamp01 = (value) => Math.max(0, Math.min(1, value))
const mix = (start, end, amount) => Math.round(start + (end - start) * clamp01(amount))

const mixColor = (start, end, amount, alpha = 255) => [
  mix(start[0], end[0], amount),
  mix(start[1], end[1], amount),
  mix(start[2], end[2], amount),
  alpha,
]

// Source-over blend of `overlay` onto `base`; returns straight RGBA.
const blend = (base, overlay) => {
  const alpha = overlay[3] / 255
  const baseAlpha = base[3] / 255
  const outputAlpha = alpha + baseAlpha * (1 - alpha)
  if (!outputAlpha) return [0, 0, 0, 0]
  return [
    Math.round((overlay[0] * alpha + base[0] * baseAlpha * (1 - alpha)) / outputAlpha),
    Math.round((overlay[1] * alpha + base[1] * baseAlpha * (1 - alpha)) / outputAlpha),
    Math.round((overlay[2] * alpha + base[2] * baseAlpha * (1 - alpha)) / outputAlpha),
    Math.round(outputAlpha * 255),
  ]
}

// Signed distance to a rounded rectangle [left, top, right, bottom] with radius.
// Negative inside; 0 on the edge.
const roundedRectDistance = (x, y, left, top, right, bottom, radius) => {
  const centerX = (left + right) / 2
  const centerY = (top + bottom) / 2
  const halfWidth = (right - left) / 2
  const halfHeight = (bottom - top) / 2
  const offsetX = Math.abs(x - centerX) - (halfWidth - radius)
  const offsetY = Math.abs(y - centerY) - (halfHeight - radius)
  return Math.hypot(Math.max(offsetX, 0), Math.max(offsetY, 0))
    + Math.min(Math.max(offsetX, offsetY), 0)
    - radius
}

const paintRoundedRect = (color, x, y, bounds, fill, border = null, borderWidth = 1.5) => {
  const [left, top, right, bottom, radius] = bounds
  const distance = roundedRectDistance(x, y, left, top, right, bottom, radius)
  if (distance <= 0) {
    color = blend(color, typeof fill === 'function' ? fill(x, y) : fill)
  }
  // The stroke is the inner ring of the shape (same convention as the master
  // artwork); coverage still comes from supersampling at pixel boundaries.
  if (border && distance <= 0 && distance >= -borderWidth) {
    color = blend(color, border)
  }
  return color
}

const paintShadow = (color, x, y, bounds, offsetY, spread, shadowColor) => {
  const [left, top, right, bottom, radius] = bounds
  const distance = roundedRectDistance(x, y - offsetY, left, top, right, bottom, radius)
  if (distance <= 0 || distance > spread) return color
  const strength = (1 - distance / spread) ** 2
  return blend(color, [...shadowColor.slice(0, 3), Math.round(shadowColor[3] * strength)])
}

const verticalGradient = (bounds, top, bottom, alpha = 255) => (_sampleX, sampleY) => {
  const [, topEdge, , bottomEdge] = bounds
  return mixColor(top, bottom, (sampleY - topEdge) / (bottomEdge - topEdge), alpha)
}

const horizontalGradient = (bounds, start, end, alpha = 255) => (sampleX, _sampleY) => {
  const [leftEdge, , rightEdge] = bounds
  return mixColor(start, end, (sampleX - leftEdge) / (rightEdge - leftEdge), alpha)
}

// ---------------------------------------------------------------------------
// Master artwork — the existing 256-unit layered design, preserved in full:
// gradient brand tile, gloss, two stacked panes with shadows, header bar and
// the four gradient tiles. Used directly at 256 and scaled for 40..128.
// ---------------------------------------------------------------------------

const paintMasterIcon = (x, y) => {
  let color = [0, 0, 0, 0]
  const base = DESIGN.base.bounds
  const backPane = DESIGN.backPane.bounds
  const frontPane = DESIGN.frontPane.bounds
  const header = DESIGN.header.bounds

  color = paintShadow(color, x, y, [...base, DESIGN.base.radius], 7, 13, [20, 54, 112, 68])
  color = paintRoundedRect(
    color,
    x,
    y,
    [...base, DESIGN.base.radius],
    (sampleX, sampleY) => {
      const amount = ((sampleX - 18) * 0.42 + (sampleY - 18) * 0.58) / 220
      return mixColor([105, 203, 255], [39, 89, 201], amount)
    },
    [255, 255, 255, 130],
  )

  const shine = ((x - 70) / 148) ** 2 + ((y - 18) / 78) ** 2
  if (shine <= 1 && roundedRectDistance(x, y, ...base, DESIGN.base.radius) <= 0) {
    color = blend(color, [255, 255, 255, Math.round((1 - shine) * 56)])
  }

  color = paintShadow(color, x, y, [...backPane, DESIGN.backPane.radius], 6, 10, [17, 47, 112, 82])
  color = paintRoundedRect(
    color,
    x,
    y,
    [...backPane, DESIGN.backPane.radius],
    (_sampleX, sampleY) => mixColor([56, 125, 225], [25, 66, 164], (sampleY - 56) / 123, 236),
    [255, 255, 255, 82],
  )

  color = paintShadow(color, x, y, [...frontPane, DESIGN.frontPane.radius], 7, 11, [12, 42, 103, 92])
  color = paintRoundedRect(
    color,
    x,
    y,
    [...frontPane, DESIGN.frontPane.radius],
    (_sampleX, sampleY) => mixColor([252, 254, 255], [210, 235, 253], (sampleY - 79) / 141, 248),
    [255, 255, 255, 230],
  )

  color = paintRoundedRect(
    color,
    x,
    y,
    [...header, DESIGN.header.radius],
    (sampleX) => mixColor([43, 105, 208], [100, 189, 248], (sampleX - 72) / 64),
    [255, 255, 255, 80],
  )

  for (const tile of DESIGN.tiles) {
    const [left, top, right, bottom] = tile.bounds
    color = paintShadow(color, x, y, [left, top, right, bottom, tile.radius], 2, 4, [34, 82, 151, 34])
    color = paintRoundedRect(
      color,
      x,
      y,
      [left, top, right, bottom, tile.radius],
      (_sampleX, sampleY) => mixColor(tile.start, tile.end, (sampleY - top) / (bottom - top), 250),
      [255, 255, 255, 125],
    )
  }

  return color
}

// ---------------------------------------------------------------------------
// Pixel-hinted small-tier layout (16..32).
//
// Rectangles are snapped to integer pixel boundaries and the tile grid is
// fitted inside the white card with at least one full pixel of separator on
// every axis. Straight edges therefore land exactly on pixel boundaries and
// the cross between the four blocks is a guaranteed card-colored gap rather
// than an anti-aliased mush. The anchors still come from DESIGN, so the small
// tiers are the same composition as the large artwork.
// ---------------------------------------------------------------------------

const clampNumber = (value, low, high) => Math.max(low, Math.min(high, value))

const HINTED_TILE_PALETTE = [
  { top: [58, 134, 228], bottom: [27, 80, 188] }, // TL deep blue (master BR family)
  { top: [126, 207, 251], bottom: [72, 166, 239] }, // TR bright cyan (master TL highlight)
  { top: [136, 212, 251], bottom: [84, 178, 243] }, // BL bright cyan
  { top: [52, 122, 214], bottom: [24, 72, 176] }, // BR deep blue
]

const buildHintedPlan = (size) => {
  const k = size / MASTER_SIZE
  const snap = (value) => Math.round(value * k)

  // Outer blue brand tile. The outermost pixel ring stays fully transparent at
  // every hinted size (margin >= 1), giving Windows a clean transparent margin
  // and a strict empty border for edge checks.
  const margin = size === 16 ? 1 : Math.max(1, snap(DESIGN.base.bounds[0]))
  const baseBounds = [margin, margin, size - margin, size - margin, Math.max(2, snap(DESIGN.base.radius))]
  const base = {
    bounds: baseBounds,
    fill: verticalGradient(baseBounds, [98, 188, 250], [33, 87, 201], 255),
    border: [216, 240, 255, size <= 20 ? 148 : 168],
    borderWidth: size === 16 ? 0.6 : size === 20 ? 0.75 : size === 24 ? 0.9 : 1,
  }

  const backSource = DESIGN.backPane.bounds
  const backBounds = [
    snap(backSource[0]),
    Math.max(2, snap(backSource[1])),
    snap(backSource[2]),
    snap(backSource[3]),
    Math.max(1.2, snap(DESIGN.backPane.radius)),
  ]
  const back = {
    bounds: backBounds,
    fill: verticalGradient(backBounds, [58, 128, 226], [26, 68, 168], 255),
    // Restrained rim: the old strong light stroke on this sheet produced the
    // confusing white swoosh beside the card at 16/20/24.
    border: [196, 224, 255, size <= 20 ? 64 : 88],
    borderWidth: 0.7,
  }

  const cardSource = DESIGN.frontPane.bounds
  const cardBounds = [
    snap(cardSource[0]),
    snap(cardSource[1]),
    snap(cardSource[2]),
    snap(cardSource[3]),
    Math.max(1.5, snap(DESIGN.frontPane.radius)),
  ]
  const card = {
    bounds: cardBounds,
    // Opaque near-white card: gap pixels between tiles are exactly this color.
    fill: verticalGradient(cardBounds, [255, 255, 255], [223, 240, 253], 255),
    border: [255, 255, 255, 190],
    borderWidth: size <= 16 ? 0.6 : 0.8,
  }

  // Tile metrics: preserve the master 39x31 block proportions as closely as
  // integer pixels allow, with legibility minimums and a real 1px gap.
  const masterTile = DESIGN.tiles[0].bounds
  const tileWidth = Math.max(3, snap(masterTile[2] - masterTile[0]))
  const tileHeight = Math.max(2, snap(masterTile[3] - masterTile[1]))
  const gap = Math.max(1, snap(DESIGN.tileGap))
  const blockWidth = tileWidth * 2 + gap
  const blockHeight = tileHeight * 2 + gap

  const [cardLeft, cardTop, cardRight, cardBottom] = card.bounds
  // Master tile origin coincides with the header's left edge (both at x=72).
  let gridLeft = snap(masterTile[0])
  let gridTop = snap(masterTile[1])
  // Fit with one full pixel of card padding on every side.
  gridLeft = clampNumber(gridLeft, cardLeft + 1, cardRight - 1 - blockWidth)
  gridTop = clampNumber(gridTop, cardTop + 1, cardBottom - 1 - blockHeight)

  const tileRadius = Math.max(0.5, DESIGN.tiles[0].radius * k)
  const tiles = []
  for (let index = 0; index < 4; index += 1) {
    const column = index % 2
    const row = Math.floor(index / 2)
    const left = gridLeft + column * (tileWidth + gap)
    const top = gridTop + row * (tileHeight + gap)
    const tileBounds = [left, top, left + tileWidth, top + tileHeight, tileRadius]
    const palette = HINTED_TILE_PALETTE[index]
    tiles.push({
      bounds: tileBounds,
      fill: verticalGradient(tileBounds, palette.top, palette.bottom, 255),
      border: size >= 24 ? [255, 255, 255, 105] : null,
      borderWidth: 0.6,
    })
  }

  // Header bar, left-aligned with the tile grid exactly as in the master.
  const headerSource = DESIGN.header.bounds
  const headerWidth = Math.max(3, snap(headerSource[2] - headerSource[0]))
  const headerHeight = Math.max(1, snap(headerSource[3] - headerSource[1]))
  const headerTop = clampNumber(
    snap(headerSource[1]),
    cardTop + 1,
    cardBottom - 1 - headerHeight,
  )
  const headerBounds = [
    gridLeft,
    headerTop,
    gridLeft + headerWidth,
    headerTop + headerHeight,
    Math.max(0.5, DESIGN.header.radius * k),
  ]
  const header = {
    bounds: headerBounds,
    fill: horizontalGradient(headerBounds, [43, 105, 208], [100, 189, 248], 255),
    // No stroke on the hinted header: at 16-24px the bar is only one pixel
    // tall and a ring stroke would cover the whole bar and wash it pale.
    border: null,
    borderWidth: 0.5,
  }

  return { size, base, back, card, header, tiles, geometry: {
    tileWidth, tileHeight, gap, gridLeft, gridTop, blockWidth, blockHeight,
  } }
}

const paintHintedIcon = (x, y, plan) => {
  let color = [0, 0, 0, 0]
  color = paintRoundedRect(color, x, y, plan.base.bounds, plan.base.fill, plan.base.border, plan.base.borderWidth)
  color = paintRoundedRect(color, x, y, plan.back.bounds, plan.back.fill, plan.back.border, plan.back.borderWidth)
  color = paintRoundedRect(color, x, y, plan.card.bounds, plan.card.fill, plan.card.border, plan.card.borderWidth)
  color = paintRoundedRect(color, x, y, plan.header.bounds, plan.header.fill, plan.header.border, plan.header.borderWidth)
  for (const tile of plan.tiles) {
    color = paintRoundedRect(color, x, y, tile.bounds, tile.fill, tile.border, tile.borderWidth)
  }
  return color
}

// ---------------------------------------------------------------------------
// Rasterization with correct premultiplied supersampling
// ---------------------------------------------------------------------------

const SAMPLE_GRID = 4 // 4x4 point samples per output pixel

const renderIcon = (size) => {
  if (!Number.isInteger(size) || size <= 0) throw new Error(`Invalid icon size: ${size}`)
  const pixels = Buffer.alloc(size * size * 4)
  const hintedPlan = size <= HINTED_MAX_SIZE ? buildHintedPlan(size) : null

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Accumulate alpha-weighted (premultiplied) sample colors. Averaging
      // straight values directly would let transparent black samples darken
      // edge RGB into a gray fringe.
      let sumRedWeighted = 0
      let sumGreenWeighted = 0
      let sumBlueWeighted = 0
      let sumAlpha = 0

      for (let sampleY = 0; sampleY < SAMPLE_GRID; sampleY += 1) {
        for (let sampleX = 0; sampleX < SAMPLE_GRID; sampleX += 1) {
          const samplePositionX = x + (sampleX + 0.5) / SAMPLE_GRID
          const samplePositionY = y + (sampleY + 0.5) / SAMPLE_GRID
          const sample = hintedPlan
            ? paintHintedIcon(samplePositionX, samplePositionY, hintedPlan)
            : paintMasterIcon(
                (samplePositionX / size) * MASTER_SIZE,
                (samplePositionY / size) * MASTER_SIZE,
              )
          const alpha = sample[3]
          sumRedWeighted += sample[0] * alpha
          sumGreenWeighted += sample[1] * alpha
          sumBlueWeighted += sample[2] * alpha
          sumAlpha += alpha
        }
      }

      const sampleCount = SAMPLE_GRID * SAMPLE_GRID
      const offset = (y * size + x) * 4
      const outputAlpha = Math.round(sumAlpha / sampleCount)
      if (outputAlpha === 0 || sumAlpha === 0) {
        pixels[offset] = 0
        pixels[offset + 1] = 0
        pixels[offset + 2] = 0
        pixels[offset + 3] = 0
      } else {
        // Unpremultiply the coverage-weighted sample color back to straight RGBA.
        pixels[offset] = clampByte(sumRedWeighted / sumAlpha)
        pixels[offset + 1] = clampByte(sumGreenWeighted / sumAlpha)
        pixels[offset + 2] = clampByte(sumBlueWeighted / sumAlpha)
        pixels[offset + 3] = clampByte(outputAlpha)
      }
    }
  }

  return encodePng(size, size, pixels)
}

// ---------------------------------------------------------------------------
// Atomic export, stale-tier pruning and the public generation entry point
// ---------------------------------------------------------------------------

let temporarySequence = 0

const sleepSync = (milliseconds) => {
  try {
    const shared = new SharedArrayBuffer(4)
    Atomics.wait(new Int32Array(shared), 0, 0, milliseconds)
  } catch {
    const deadline = Date.now() + milliseconds
    while (Date.now() < deadline) {
      // Busy fallback for environments without Atomics waiting on the main thread.
    }
  }
}

const renameWithRetry = (temporaryPath, targetPath) => {
  const retryable = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'])
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temporaryPath, targetPath)
      return
    } catch (error) {
      if (attempt >= 12 || !retryable.has(error.code)) throw error
      // Antivirus/Explorer can briefly hold a freshly written icon; retry.
      sleepSync(35 * (attempt + 1))
    }
  }
}

// Write to a unique temp file in the same directory and atomically rename over
// the destination. A killed process can only leave a *.tmp file, never a
// truncated destination.
const writeFileAtomic = (targetPath, data) => {
  const directory = path.dirname(targetPath)
  fs.mkdirSync(directory, { recursive: true })
  temporarySequence += 1
  const temporaryPath = path.join(
    directory,
    `${TEMP_PREFIX}${path.basename(targetPath)}.${process.pid}.${temporarySequence}${TEMP_SUFFIX}`,
  )
  try {
    fs.writeFileSync(temporaryPath, data)
    renameWithRetry(temporaryPath, targetPath)
  } finally {
    fs.rmSync(temporaryPath, { force: true })
  }
  return targetPath
}

// Remove tier PNGs that are no longer part of the requested ladder and temp
// files left by an interrupted run. Never touches unrelated assets.
const cleanupOutputDirectory = (directory, sizes) => {
  const wantedSizes = new Set(sizes.map((size) => String(size)))
  let entries
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const tierMatch = entry.name.match(TIER_FILE_PATTERN)
    if (tierMatch && !wantedSizes.has(tierMatch[1])) {
      fs.rmSync(path.join(directory, entry.name), { force: true })
    } else if (entry.name.startsWith(TEMP_PREFIX) && entry.name.endsWith(TEMP_SUFFIX)) {
      fs.rmSync(path.join(directory, entry.name), { force: true })
    }
  }
}

const normalizeSizes = (sizes) => {
  if (!Array.isArray(sizes) || sizes.length === 0) return ICON_SIZES.slice()
  const normalized = [...new Set(sizes.map(Number))]
    .filter((size) => Number.isInteger(size) && size > 0 && size <= 256)
    .sort((a, b) => a - b)
  if (normalized.length === 0) throw new Error('generate-app-icon: no valid sizes requested')
  return normalized
}

// Build a complete icon set into outputDirectory. Pure with respect to module
// state: every call renders fresh buffers and returns a result descriptor;
// repeated in-process calls produce identical files.
const generateIconSet = (options = {}) => {
  const outputDirectory = path.resolve(options.outputDirectory || DEFAULT_OUTPUT_DIRECTORY)
  const sizes = normalizeSizes(options.sizes)
  const requestedMaster = Number(options.masterSize)
  const masterSize = sizes.includes(requestedMaster) ? requestedMaster : sizes[sizes.length - 1]
  const startedAt = process.hrtime.bigint()

  // Render and encode every payload before mutating the output directory.
  // A failure or kill during this phase leaves the previous set intact.
  const entries = sizes.map((size) => ({ size, png: renderIcon(size) }))
  const ico = encodeIco(entries)
  const masterEntry = entries.find((entry) => entry.size === masterSize) || entries[entries.length - 1]

  fs.mkdirSync(outputDirectory, { recursive: true })
  cleanupOutputDirectory(outputDirectory, sizes)

  const outputs = []
  for (const entry of entries) {
    const fileName = `${ASSET_PREFIX}-${entry.size}.png`
    writeFileAtomic(path.join(outputDirectory, fileName), entry.png)
    outputs.push({ name: fileName, size: entry.size, bytes: entry.png.length })
  }

  const masterFileName = `${ASSET_PREFIX}.png`
  writeFileAtomic(path.join(outputDirectory, masterFileName), masterEntry.png)
  outputs.push({ name: masterFileName, size: masterSize, bytes: masterEntry.png.length })

  const icoFileName = `${ASSET_PREFIX}.ico`
  writeFileAtomic(path.join(outputDirectory, icoFileName), ico)
  outputs.push({ name: icoFileName, size: null, bytes: ico.length })

  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6
  return { outputDirectory, sizes, masterSize, outputs, icoBytes: ico.length, elapsedMs }
}

const parseCliArguments = (argv) => {
  const args = { outputDirectory: null, sizes: null, help: false }
  for (let index = 2; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--out' || argument === '--output-dir') {
      args.outputDirectory = argv[++index]
    } else if (argument.startsWith('--out=')) {
      args.outputDirectory = argument.slice('--out='.length)
    } else if (argument === '--sizes') {
      args.sizes = argv[++index].split(',').map((value) => Number(value.trim()))
    } else if (argument.startsWith('--sizes=')) {
      args.sizes = argument.slice('--sizes='.length).split(',').map((value) => Number(value.trim()))
    } else if (argument === '--help' || argument === '-h') {
      args.help = true
    }
  }
  return args
}

const main = () => {
  const args = parseCliArguments(process.argv)
  if (args.help) {
    console.log([
      'Usage: node scripts/generate-app-icon.cjs [options]',
      '',
      'Options:',
      '  --out <dir>          Output directory (default: assets/)',
      '  --sizes <a,b,...>    Pixel sizes to render (default: 16,20,24,32,40,48,64,128,256)',
      '  -h, --help           Show this help',
    ].join('\n'))
    return
  }
  const result = generateIconSet({
    outputDirectory: args.outputDirectory || undefined,
    sizes: args.sizes || undefined,
  })
  console.log(
    `[icon] generated ${result.sizes.length} tier PNGs [${result.sizes.join(', ')}] + `
    + `${ASSET_PREFIX}.png (${result.masterSize}px) + ${ASSET_PREFIX}.ico (${result.icoBytes} bytes) `
    + `in ${result.elapsedMs.toFixed(0)}ms -> ${result.outputDirectory}`,
  )
}

module.exports = {
  DEFAULT_OUTPUT_DIRECTORY,
  ICON_SIZES,
  TRAY_SIZES,
  MASTER_SIZE,
  HINTED_MAX_SIZE,
  DESIGN,
  encodePng,
  encodeIco,
  renderIcon,
  buildHintedPlan,
  paintHintedIcon,
  writeFileAtomic,
  cleanupOutputDirectory,
  generateIconSet,
}

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(`[icon] generation failed: ${error && error.stack ? error.stack : error}`)
    process.exitCode = 1
  }
}
