const Path = require('path')
const fs = require('fs').promises
const { normalizeAsin } = require('./conflict')

/**
 * Read a Libation sidecar ACR from the book folder. Read-only: this never
 * writes into the media directory.
 *
 * Libation stores the file as `<title> [<ASIN>].metadata.json` next to the
 * audio, with the downloaded encoding's ACR at ContentReference.acr.
 *
 * @param {{ path?: string, title?: string, audioPaths?: string[] }} book
 * @param {string} asin
 * @returns {Promise<string>}
 */
async function readLibationAcr(book, asin) {
  const wanted = normalizeAsin(asin)
  if (!wanted) return ''
  for (const dir of sidecarDirs(book)) {
    const acr = await readFromDir(dir, book?.title, wanted)
    if (acr) return acr
  }
  return ''
}

/**
 * @param {{ path?: string, audioPaths?: string[] }} book
 * @returns {string[]}
 */
function sidecarDirs(book) {
  const dirs = []
  const seen = new Set()
  const add = (dir) => {
    if (!dir || seen.has(dir)) return
    seen.add(dir)
    dirs.push(dir)
  }
  add(book?.path)
  for (const audioPath of book?.audioPaths || []) {
    if (audioPath) add(Path.dirname(audioPath))
  }
  return dirs
}

/**
 * @param {string} dir
 * @param {string|undefined} title
 * @param {string} asin
 * @returns {Promise<string>}
 */
async function readFromDir(dir, title, asin) {
  const candidates = []
  if (title) candidates.push(Path.join(dir, `${title} [${asin}].metadata.json`))
  let names = []
  try {
    names = await fs.readdir(dir)
  } catch {
    names = []
  }
  const suffix = `[${asin}].metadata.json`
  for (const name of names) {
    if (name.endsWith(suffix)) candidates.push(Path.join(dir, name))
  }
  const tried = new Set()
  for (const file of candidates) {
    if (tried.has(file)) continue
    tried.add(file)
    const acr = await readSidecarFile(file, asin)
    if (acr) return acr
  }
  return ''
}

/**
 * @param {string} file
 * @param {string} asin
 * @returns {Promise<string>}
 */
async function readSidecarFile(file, asin) {
  try {
    const raw = await fs.readFile(file, 'utf8')
    const json = JSON.parse(raw)
    const reference = json?.ContentReference
    const fileAsin = normalizeAsin(reference?.asin)
    const acr = typeof reference?.acr === 'string' ? reference.acr.trim() : ''
    if (!acr || fileAsin !== asin) return ''
    return acr
  } catch {
    return ''
  }
}

module.exports = {
  readLibationAcr
}
