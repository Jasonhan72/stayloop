// The product page's 3D scenes (public/home/products/*.webp) — the same fictional people as the homepage
// film (public/home/film), drawn by the same image model from the film's own stills, so the two pages are
// one cast. Run from the repository root:
//
//   node scripts/demo/product-scenes.mjs            every scene that is not on disk yet
//   node scripts/demo/product-scenes.mjs lease api  only these (overwrites)
//
// It reads OPENAI_API_KEY from .env.local in-process and prints nothing of it. Each scene is one image call.
// Output: 960 × 640 WebP, the film's size. Needs ImageMagick (`magick`).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const FILM = 'public/home/film'
const OUT = 'public/home/products'
const STYLE = 'Pixar-style 3D animated film still, soft warm cinematic lighting, shallow depth of field, clean modern Toronto condo interiors. Keep each character exactly as designed in the reference images (same face, hair, age, clothing style). No text, no letters, no logos, no watermarks, no user-interface drawn on any screen (screens show only soft abstract glow). Landscape 3:2.'

const SCENES = {
  agent: {
    refs: ['sarah-tea.webp', 'sarah-couch.webp'],
    prompt: 'The woman from the references (Sarah) relaxes on a sofa in the evening holding her phone and smiling, while a small cute plush panda toy with a tiny glowing blue light on its chest sits on the sofa arm beside her as if helping; around them a few softly glowing translucent paper cards float in the air like finished tasks.',
  },
  passport: {
    refs: ['mia-sofa.webp', 'mia-cat.webp'],
    prompt: 'The young woman from the references (Mia) sits at a tidy desk by a window, happily sliding a few documents into one neat purple folder, a laptop open beside her, her cat watching from the desk.',
  },
  lease: {
    refs: ['sarah-kitchen.webp', 'mia-cafe.webp'],
    prompt: 'The two women from the references (Sarah, the older one, and Mia, the younger one) sit at a bright kitchen table; a signed paper document lies between them and Sarah hands a set of keys to Mia, both smiling warmly.',
  },
  repair: {
    refs: ['provider-repair.webp', 'mia-cat.webp'],
    prompt: 'The contractor from the first reference stands at an apartment door with his toolbox and a tablet, greeted by the young woman from the second reference (Mia) who opens the door and welcomes him in; friendly, bright hallway.',
  },
  directory: {
    refs: ['david-lobby.webp', 'provider-repair.webp'],
    prompt: 'A friendly group portrait in a bright condo lobby: the man in the suit from the first reference (David, a real-estate agent), the contractor from the second reference with his toolbox, and a new character — a woman in her forties in a navy blazer carrying a briefcase (a paralegal) — standing side by side, smiling at the camera.',
  },
  listings: {
    refs: ['showing.webp', 'mia-subway.webp'],
    prompt: 'The young woman from the references (Mia) stands in a bright, empty apartment living room with large windows and a city view, looking around with delight during a viewing, while the man in the suit from the first reference (David) holds the door open behind her; warm daylight, wooden floor, a potted plant.',
  },
  screening: {
    refs: ['sarah-report.webp', 'sarah-kitchen.webp'],
    prompt: 'The woman from the references (Sarah) sits at a home desk in daylight, carefully reading a few printed application pages spread in front of her with a laptop open beside them, pen in hand, thoughtful and calm; a small plush panda toy with a tiny glowing blue light on its chest sits on the desk next to the papers. No readable text on the pages or the screen.',
  },
  api: {
    refs: ['david-car.webp'],
    prompt: 'A new character in the same style — a young software developer in a hoodie — sits at a desk with two monitors that glow with soft abstract coloured blocks (no text). On the desk small toy models of apartment buildings are linked to the laptop by thin glowing blue lines of light, like data flowing between them.',
  },
}

const key = (() => {
  const m = readFileSync('.env.local', 'utf8').match(/^OPENAI_API_KEY=(.*)$/m)
  if (!m) throw new Error('OPENAI_API_KEY is not in .env.local')
  return m[1].trim().replace(/^["']|["']$/g, '')
})()

async function draw(name) {
  const s = SCENES[name]
  const form = new FormData()
  form.set('model', 'gpt-image-2')
  form.set('size', '1536x1024')
  form.set('quality', 'medium')
  form.set('prompt', `${s.prompt} ${STYLE}`)
  for (const r of s.refs) {
    // the edits endpoint takes png: convert the film's webp still first
    const png = join(tmpdir(), `ref-${name}-${r}.png`)
    execFileSync('magick', [join(FILM, r), png])
    form.append('image[]', new Blob([readFileSync(png)], { type: 'image/png' }), r.replace('.webp', '.png'))
  }
  const res = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form })
  const j = await res.json()
  const b64 = j?.data?.[0]?.b64_json
  if (!b64) throw new Error(`${name}: ${res.status} ${JSON.stringify(j?.error ?? j).slice(0, 300)}`)
  const raw = join(tmpdir(), `scene-${name}.png`)
  writeFileSync(raw, Buffer.from(b64, 'base64'))
  mkdirSync(OUT, { recursive: true })
  execFileSync('magick', [raw, '-resize', '960x640^', '-gravity', 'center', '-extent', '960x640', '-quality', '72', join(OUT, `${name}.webp`)])
  console.log(`${name}: done`)
}

const asked = process.argv.slice(2)
const names = asked.length ? asked : Object.keys(SCENES).filter((n) => !existsSync(join(OUT, `${n}.webp`)))
for (const n of names) {
  if (!SCENES[n]) { console.log(`${n}: no such scene`); continue }
  try { await draw(n) } catch (e) { console.log(String(e.message ?? e)) }
}
