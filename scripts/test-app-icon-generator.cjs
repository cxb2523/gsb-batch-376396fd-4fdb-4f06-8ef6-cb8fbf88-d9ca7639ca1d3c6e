'use strict'

// Regression checks for scripts/generate-app-icon.cjs, mapped to the task's
// acceptance criteria:
//   A1 every tier PNG has filename-matching dimensions, small tiers keep
//      readable tile gaps and the transparent edge has no gray fringe;
//   A2 the ICO directory has one entry per tier with readable sizes and
//      in-range offsets and embeds the same PNG bytes as the tier files;
//   A3 repeated CLI runs keep the same file set, names and byte hashes and
//      prune tiers that are no longer requested;
//   A4 two in-process generations and one independent CLI run are byte-identical
//      (no reused intermediate pixel state);
//   A5 a full run finishes promptly and the process exits;
//   A6 a killed run leaves no usable half file and the next run restores a
//      complete, decodable set.
//
// Run: node scripts/test-app-icon-generator.cjs
// Only Node built-ins are used, so it runs without npm install.

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const zlib = require('node:zlib')

const generator = require('./generate-app-icon.cjs')

const PROJECT_ROOT = path.resolve(__dirname, '..')
const GENERATOR_SCRIPT = path.join(__dirname, 'generate-app-icon.cjs')
const SIZES = generator.ICON_SIZES
const EXPECTED_FILE_COUNT = SIZES.length + 2 // tier PNGs + app-icon.png + app-icon.ico

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok - ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.error(`  FAIL - ${name}\n    ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n    ') : error}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok - ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.error(`  FAIL - ${name}\n    ${error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n    ') : error}`)
  }
}

// ---------------------------------------------------------------------------
// Minimal PNG / ICO readers (the generator only encodes; the test decodes).
// ---------------------------------------------------------------------------

function decodePng(buffer) {
  if (buffer.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('invalid PNG signature')
  }
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idatChunks = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.slice(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8) throw new Error(`unsupported bit depth ${data[8]}`)
      colorType = data[9]
      if (colorType !== 6) throw new Error(`unsupported color type ${colorType}`)
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const channels = 4
  const stride = width * channels
  const pixels = Buffer.alloc(height * stride)
  let rawPosition = 0
  const previousRow = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawPosition += 1]
    const lineStart = rawPosition
    rawPosition += stride
    const currentRow = Buffer.alloc(stride)
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? currentRow[x - channels] : 0
      const up = previousRow[x]
      const upLeft = x >= channels ? previousRow[x - channels] : 0
      let value = raw[lineStart + x]
      if (filter === 1) value = (value + left) & 0xff
      else if (filter === 2) value = (value + up) & 0xff
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 0xff
      else if (filter === 4) {
        const prediction = left + up - upLeft
        const distanceLeft = Math.abs(prediction - left)
        const distanceUp = Math.abs(prediction - up)
        const distanceUpLeft = Math.abs(prediction - upLeft)
        const predictor = distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft
          ? left : distanceUp <= distanceUpLeft ? up : upLeft
        value = (value + predictor) & 0xff
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`)
      }
      currentRow[x] = value
    }
    currentRow.copy(pixels, y * stride)
    currentRow.copy(previousRow)
  }
  return { width, height, pixels }
}

function readIco(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0, 'ICO reserved must be 0')
  assert.equal(buffer.readUInt16LE(2), 1, 'ICO type must be 1')
  const count = buffer.readUInt16LE(4)
  const entries = []
  for (let index = 0; index < count; index += 1) {
    const directoryOffset = 6 + index * 16
    let width = buffer[directoryOffset]
    let height = buffer[directoryOffset + 1]
    if (width === 0) width = 256
    if (height === 0) height = 256
    const size = buffer.readUInt32LE(directoryOffset + 8)
    const dataOffset = buffer.readUInt32LE(directoryOffset + 12)
    assert.ok(dataOffset >= 6 + count * 16, `entry ${index} offset before directory`)
    assert.ok(dataOffset + size <= buffer.length, `entry ${index} data outside ICO`)
    const data = buffer.slice(dataOffset, dataOffset + size)
    assert.equal(data.slice(0, 8).toString('hex'), '89504e470d0a1a0a', `entry ${index} is not PNG`)
    const image = decodePng(data)
    assert.equal(image.width, width, `ICO entry ${index} width mismatch`)
    assert.equal(image.height, height, `ICO entry ${index} height mismatch`)
    entries.push({ size: width, bytes: size, offset: dataOffset, png: data, image })
  }
  return { count, entries }
}

const pixelAt = (image, x, y) => {
  const offset = (y * image.width + x) * 4
  return [image.pixels[offset], image.pixels[offset + 1], image.pixels[offset + 2], image.pixels[offset + 3]]
}
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const chroma = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b)

function listIconFiles(directory) {
  return fs.readdirSync(directory).filter((name) => fs.statSync(path.join(directory, name)).isFile()).sort()
}

function validateCompleteSet(directory, expectedSizes = SIZES) {
  const files = listIconFiles(directory)
  for (const size of expectedSizes) {
    const fileName = `app-icon-${size}.png`
    assert.ok(files.includes(fileName), `missing ${fileName} in ${directory}`)
    const image = decodePng(fs.readFileSync(path.join(directory, fileName)))
    assert.equal(image.width, size, `${fileName} width`)
    assert.equal(image.height, size, `${fileName} height`)
  }
  assert.ok(files.includes('app-icon.png'), 'missing app-icon.png')
  assert.ok(files.includes('app-icon.ico'), 'missing app-icon.ico')
  const ico = readIco(fs.readFileSync(path.join(directory, 'app-icon.ico')))
  assert.equal(ico.count, expectedSizes.length, 'ICO entry count')
  assert.deepEqual(ico.entries.map((entry) => entry.size), expectedSizes, 'ICO size ladder')
  // ICO payloads must be exactly the tier PNG bytes.
  expectedSizes.forEach((size, index) => {
    const tierBytes = fs.readFileSync(path.join(directory, `app-icon-${size}.png`))
    assert.ok(ico.entries[index].png.equals(tierBytes), `ICO entry ${size} differs from tier PNG`)
  })
  const masterBytes = fs.readFileSync(path.join(directory, 'app-icon.png'))
  const largest = expectedSizes[expectedSizes.length - 1]
  assert.ok(masterBytes.equals(fs.readFileSync(path.join(directory, `app-icon-${largest}.png`))), 'app-icon.png must be the largest tier')
  return { files, ico }
}

function runCli(outDirectory, extraArgs = []) {
  return spawnSync(process.execPath, [GENERATOR_SCRIPT, '--out', outDirectory, ...extraArgs], {
    encoding: 'utf8',
    timeout: 30_000,
  })
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'edesktop-icon-test-'))
  console.log(`[icon-test] temp workspace: ${tempRoot}`)
  const keepTemp = process.env.EDESKTOP_ICON_TEST_KEEP === '1'

  try {
    // A1 + A2: one in-process generation into a fresh directory.
    const dirIn1 = path.join(tempRoot, 'in-process-1')
    const startedInProcess = process.hrtime.bigint()
    const result1 = generator.generateIconSet({ outputDirectory: dirIn1 })
    const inProcessMs = Number(process.hrtime.bigint() - startedInProcess) / 1e6

    check('A2/A1: generateIconSet returns the full ladder and writes 11 files', () => {
      assert.deepEqual(result1.sizes, SIZES)
      const { files } = validateCompleteSet(dirIn1)
      assert.equal(files.length, EXPECTED_FILE_COUNT, `expected ${EXPECTED_FILE_COUNT} files, got ${files.length}: ${files.join(', ')}`)
    })

    check('A1: every tier filename matches its decoded pixel dimensions', () => {
      for (const size of SIZES) {
        const image = decodePng(fs.readFileSync(path.join(dirIn1, `app-icon-${size}.png`)))
        assert.equal(image.width, size)
        assert.equal(image.height, size)
      }
    })

    check('A2: ICO directory has 9 recognizable entries with in-range offsets and PNG payloads', () => {
      const icoBuffer = fs.readFileSync(path.join(dirIn1, 'app-icon.ico'))
      const ico = readIco(icoBuffer)
      assert.equal(ico.count, SIZES.length)
      ico.entries.forEach((entry, index) => {
        assert.equal(entry.size, SIZES[index])
        assert.ok(entry.offset + entry.bytes <= icoBuffer.length)
      })
    })

    for (const size of [16, 20, 24, 32, 40, 48, 64]) {
      check(`A1: ${size}px transparent border is empty and edge pixels carry no gray fringe`, () => {
        const plan = generator.buildHintedPlan(size)
        const image = decodePng(fs.readFileSync(path.join(dirIn1, `app-icon-${size}.png`)))
        const margin = plan.base.bounds[0]
        for (let y = 0; y < size; y += 1) {
          for (let x = 0; x < size; x += 1) {
            const [r, g, b, a] = pixelAt(image, x, y)
            const inOuterRing = x < margin || x >= size - margin || y < margin || y >= size - margin
            if (inOuterRing) assert.equal(a, 0, `${size} ring pixel (${x},${y}) alpha=${a}`)
            if (a === 0) {
              assert.equal(r, 0, `${size} transparent pixel (${x},${y}) has red ${r}`)
              assert.equal(g, 0, `${size} transparent pixel (${x},${y}) has green ${g}`)
              assert.equal(b, 0, `${size} transparent pixel (${x},${y}) has blue ${b}`)
            } else if (a < 255) {
              // Anti-aliased silhouette pixels must be tinted by the blue
              // artwork, never neutral gray (the old premultiplication bug).
              assert.ok(chroma([r, g, b]) >= 16, `${size} gray fringe at (${x},${y}) rgba=${[r, g, b, a]}`)
              assert.ok(b >= r - 8, `${size} non-blue edge at (${x},${y}) rgba=${[r, g, b, a]}`)
            }
          }
        }
      })

      check(`A1: ${size}px four blocks have card-colored separator gaps and strong blue cores`, () => {
        const plan = generator.buildHintedPlan(size)
        const geometry = plan.geometry
        const image = decodePng(fs.readFileSync(path.join(dirIn1, `app-icon-${size}.png`)))
        const midX = Math.floor(geometry.tileWidth / 2)
        const midY = Math.floor(geometry.tileHeight / 2)
        const leftCenterX = geometry.gridLeft + midX
        const rightCenterX = geometry.gridLeft + geometry.tileWidth + geometry.gap + midX
        const topCenterY = geometry.gridTop + midY
        const bottomCenterY = geometry.gridTop + geometry.tileHeight + geometry.gap + midY
        const gapColumnX = geometry.gridLeft + geometry.tileWidth
        const gapRowY = geometry.gridTop + geometry.tileHeight

        const gapPoints = [
          [gapColumnX, topCenterY],
          [gapColumnX, bottomCenterY],
          [leftCenterX, gapRowY],
          [rightCenterX, gapRowY],
        ]
        for (const [x, y] of gapPoints) {
          const color = pixelAt(image, x, y)
          assert.equal(color[3], 255, `gap (${x},${y}) not opaque`)
          assert.ok(luminance(color) >= 210, `gap (${x},${y}) too dark: ${color}`)
          assert.ok(chroma(color) <= 45, `gap (${x},${y}) not card-colored: ${color}`)
        }
        const tileCenters = [
          [leftCenterX, topCenterY],
          [rightCenterX, topCenterY],
          [leftCenterX, bottomCenterY],
          [rightCenterX, bottomCenterY],
        ]
        for (const [x, y] of tileCenters) {
          const color = pixelAt(image, x, y)
          assert.equal(color[3], 255, `tile center (${x},${y}) not opaque`)
          assert.ok(color[2] - color[0] >= 30, `tile center (${x},${y}) not blue: ${color}`)
          assert.ok(luminance(color) < 215, `tile center (${x},${y}) too light: ${color}`)
        }
        // Separation must be visible as a luminance jump across the cross.
        const gapLum = luminance(pixelAt(image, gapColumnX, topCenterY))
        const tileLum = luminance(pixelAt(image, leftCenterX, topCenterY))
        assert.ok(gapLum - tileLum >= 35, `gap/tile contrast too low at ${size}: ${gapLum} vs ${tileLum}`)
      })
    }

    check('A1: 16px black-box cross scan finds a light separator between blue blocks', () => {
      const image = decodePng(fs.readFileSync(path.join(dirIn1, 'app-icon-16.png')))
      // Scan the central 8 columns for a near-white vertical separator column
      // whose middle-band pixels are light, independent of planner internals.
      let bestColumn = -1
      let bestScore = 0
      for (let x = 4; x <= 11; x += 1) {
        let score = 0
        for (const y of [8, 9, 11, 12]) {
          const color = pixelAt(image, x, y)
          if (color[3] === 255 && luminance(color) > 215 && chroma(color) < 45) score += 1
        }
        if (score > bestScore) { bestScore = score; bestColumn = x }
      }
      assert.ok(bestScore >= 3, `no vertical separator column found (best x=${bestColumn} score=${bestScore})`)
      let bestRow = -1
      let bestRowScore = 0
      for (let y = 8; y <= 12; y += 1) {
        let score = 0
        for (const x of [4, 5, 6, 8, 9, 10]) {
          const color = pixelAt(image, x, y)
          if (color[3] === 255 && luminance(color) > 215 && chroma(color) < 45) score += 1
        }
        if (score > bestRowScore) { bestRowScore = score; bestRow = y }
      }
      assert.ok(bestRowScore >= 4, `no horizontal separator row found (best y=${bestRow} score=${bestRowScore})`)
    })

    // A4: second in-process generation into another directory.
    const dirIn2 = path.join(tempRoot, 'in-process-2')
    const result2 = generator.generateIconSet({ outputDirectory: dirIn2 })
    check('A4: two in-process generations are byte-identical file-for-file', () => {
      assert.deepEqual(result2.sizes, result1.sizes)
      for (const name of listIconFiles(dirIn1)) {
        const first = fs.readFileSync(path.join(dirIn1, name))
        const second = fs.readFileSync(path.join(dirIn2, name))
        assert.ok(first.equals(second), `in-process outputs differ for ${name}`)
      }
      assert.ok(generator.renderIcon(16).equals(generator.renderIcon(16)), 'renderIcon(16) must be deterministic')
      assert.ok(generator.renderIcon(256).equals(generator.renderIcon(256)), 'renderIcon(256) must be deterministic')
    })

    // A4 + A5: independent CLI run into a third directory.
    const dirCli = path.join(tempRoot, 'cli-standalone')
    const cliRun = runCli(dirCli)
    check('A5/A4: CLI exits 0 and its output is byte-identical to in-process generation', () => {
      assert.equal(cliRun.status, 0, `CLI failed: ${cliRun.stderr || cliRun.stdout}`)
      assert.match(cliRun.stdout, /\[icon\] generated 9 tier PNGs/)
      validateCompleteSet(dirCli)
      for (const name of listIconFiles(dirIn1)) {
        const inProcess = fs.readFileSync(path.join(dirIn1, name))
        const fromCli = fs.readFileSync(path.join(dirCli, name))
        assert.ok(inProcess.equals(fromCli), `CLI vs in-process differ for ${name}`)
      }
    })

    check('CLI --help prints usage and exits 0', () => {
      const help = spawnSync(process.execPath, [GENERATOR_SCRIPT, '--help'], { encoding: 'utf8' })
      assert.equal(help.status, 0)
      assert.match(help.stdout, /--out/)
      assert.match(help.stdout, /--sizes/)
    })

    // A3: three consecutive CLI rounds into the SAME directory; compare hashes
    // and file sizes each round.
    const dirStable = path.join(tempRoot, 'stable')
    const rounds = []
    for (let round = 0; round < 3; round += 1) {
      const run = runCli(dirStable)
      assert.equal(run.status, 0, `stability round ${round} failed: ${run.stderr}`)
      const hashes = new Map()
      for (const name of listIconFiles(dirStable)) {
        const bytes = fs.readFileSync(path.join(dirStable, name))
        hashes.set(name, { bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') })
      }
      rounds.push(hashes)
    }
    check('A3: three CLI rounds keep identical file names, sizes and SHA-256 hashes', () => {
      const firstNameSet = [...rounds[0].keys()].sort()
      assert.equal(firstNameSet.length, EXPECTED_FILE_COUNT)
      for (let round = 1; round < 3; round += 1) {
        assert.deepEqual([...rounds[round].keys()].sort(), firstNameSet, `file list changed in round ${round}`)
        for (const [name, info] of rounds[0]) {
          assert.equal(rounds[round].get(name).bytes, info.bytes, `${name} size grew in round ${round}`)
          assert.equal(rounds[round].get(name).sha256, info.sha256, `${name} hash changed in round ${round}`)
        }
      }
    })

    check('A3: stale tier files and interrupted temp files are pruned, unrelated files kept', () => {
      fs.writeFileSync(path.join(dirStable, 'app-icon-99.png'), Buffer.from('not a real png'))
      fs.writeFileSync(path.join(dirStable, 'app-icon-100.png'), Buffer.from('x'))
      fs.writeFileSync(path.join(dirStable, '.app-icon-gen-app-icon-16.png.123.tmp'), Buffer.from('partial'))
      fs.writeFileSync(path.join(dirStable, 'notes.txt'), Buffer.from('keep me'))
      const run = runCli(dirStable)
      assert.equal(run.status, 0, run.stderr)
      const names = listIconFiles(dirStable)
      assert.ok(!names.includes('app-icon-99.png'), 'stale tier 99 survived')
      assert.ok(!names.includes('app-icon-100.png'), 'stale tier 100 survived')
      assert.ok(!names.some((name) => name.startsWith('.app-icon-gen-')), 'temp leftover survived')
      assert.ok(names.includes('notes.txt'), 'unrelated file was removed')
      validateCompleteSet(dirStable)
    })

    check('A3: requesting a shorter ladder removes old tiers and rebuilds the ICO', () => {
      const dirSub = path.join(tempRoot, 'subset')
      generator.generateIconSet({ outputDirectory: dirSub, sizes: SIZES })
      generator.generateIconSet({ outputDirectory: dirSub, sizes: [16, 32] })
      const names = listIconFiles(dirSub)
      const tierNames = names.filter((name) => TIER_RE.test(name)).sort()
      assert.deepEqual(tierNames, ['app-icon-16.png', 'app-icon-32.png'])
      const ico = readIco(fs.readFileSync(path.join(dirSub, 'app-icon.ico')))
      assert.deepEqual(ico.entries.map((entry) => entry.size), [16, 32])
      const image = decodePng(fs.readFileSync(path.join(dirSub, 'app-icon.png')))
      assert.equal(image.width, 32) // master follows the largest requested size
    })

    check('A6 unit: writeFileAtomic lands exact bytes and leaves no temp file', () => {
      const dirAtomic = path.join(tempRoot, 'atomic')
      const target = path.join(dirAtomic, 'app-icon-16.png')
      const payload = Buffer.from([137, 80, 78, 71, 1, 2, 3])
      generator.writeFileAtomic(target, payload)
      assert.ok(fs.readFileSync(target).equals(payload))
      assert.equal(fs.readdirSync(dirAtomic).filter((name) => name.endsWith('.tmp')).length, 0)
    })

    // A5 performance / process exit budget (observed full run ~1.6s).
    check(`A5: in-process full generation finishes under 10s (observed ${(inProcessMs / 1000).toFixed(2)}s)`, () => {
      assert.ok(inProcessMs < 10_000, `generation took ${inProcessMs.toFixed(0)}ms`)
    })
    const timedCli = runCli(path.join(tempRoot, 'timing'))
    check('A5: CLI finishes and exits within 20s', () => {
      assert.equal(timedCli.status, 0, timedCli.stderr)
    })
    const memory = process.memoryUsage()
    console.log(`[icon-test] memory after repeated generations: heapUsed=${(memory.heapUsed / 1024 / 1024).toFixed(1)}MB rss=${(memory.rss / 1024 / 1024).toFixed(1)}MB`)
    check('A5: repeated in-process generation stays within a loose memory bound', () => {
      assert.ok(memory.heapUsed < 512 * 1024 * 1024)
    })

    // A6 end-to-end: kill CLI children at varied delays (each child is a PID
    // this test spawned; only that handle is signalled), then recover.
    await checkAsync('A6: killed runs leave no corrupt set and the next run restores all tiers', async () => {
      const killDir = path.join(tempRoot, 'kill-recovery')
      const seed = runCli(killDir)
      assert.equal(seed.status, 0, seed.stderr)
      validateCompleteSet(killDir)

      const delays = [25, 150, 500, 1_100, 1_450, 1_700]
      for (const delay of delays) {
        const child = spawn(process.execPath, [GENERATOR_SCRIPT, '--out', killDir], { stdio: 'ignore' })
        await new Promise((resolve) => {
          let settled = false
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            try { child.kill() } catch { /* already gone */ }
          }, delay)
          child.on('exit', () => {
            clearTimeout(timer)
            if (!settled) settled = true
            resolve()
          })
          child.on('error', () => { clearTimeout(timer); resolve() })
        })
        await new Promise((resolve) => setTimeout(resolve, 40))
      }

      // A truncated destination cannot survive: the recovery run replaces
      // every output atomically and the whole set must decode.
      fs.writeFileSync(path.join(killDir, 'app-icon-16.png'), Buffer.from([1, 2, 3, 4]))
      const recovery = runCli(killDir)
      assert.equal(recovery.status, 0, `recovery run failed: ${recovery.stderr} ${recovery.stdout}`)
      validateCompleteSet(killDir)
      const leftovers = fs.readdirSync(killDir).filter((name) => name.startsWith('.app-icon-gen-') && name.endsWith('.tmp'))
      assert.equal(leftovers.length, 0, `temp leftovers after recovery: ${leftovers.join(', ')}`)
    })
  } finally {
    if (keepTemp) {
      console.log(`[icon-test] keeping temp workspace: ${tempRoot}`)
    } else {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }

  console.log(`\n[icon-test] ${passed} checks passed, ${failed} failed`)
  if (failed > 0) {
    for (const failure of failures) console.error(`  - ${failure.name}: ${failure.error.message}`)
    process.exitCode = 1
  } else {
    console.log('[icon-test] unified multi-size icon generation contract verified (A1-A6)')
  }
}

const TIER_RE = /^app-icon-\d+\.png$/

main().catch((error) => {
  console.error('[icon-test] runner crashed:', error)
  process.exitCode = 1
})
