// Shared title quality rules for activity surfaces (host naming and every
// client panel). Bots habitually preface a step with filler ("在做了。",
// "Let me check.") and naming models happily return it back; shown as a row
// title it says nothing. A usable title strips that filler and still names
// something concrete, or it is not a title at all and callers fall back to
// the tool-based phrase. Pure and dependency-free so host and client share
// one definition of "worth showing".
const TITLE_MAX = 64

export function cleanTitleText(value) {
  return String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const TRAILING_PUNCT = /[。！？.!?：:，,；;、\s]+$/u

// Sentence-opening filler that carries no information about the step. The
// list is deliberately narrow: stripping must never eat the meaningful verb
// that follows ("先核对…" stays intact because bare 先 is not listed).
// Distinctive multi-character fillers strip even without a following
// separator ("我来看看三仓" → "三仓"); short ambiguous ones (好、ok、so)
// only strip at a punctuation/space boundary so real words survive.
const FILLER_PREFIX = /^(?:(在做了|在做|正在做|处理中|正在处理|开始处理|我来看看|我去看看|我先看看|让我来看看|让我看看|我来处理|现在我来|马上就来|我先来|on it|working on it|let me check|let me look|i'll check|i'll look|now i'll|now let me)(?:[，,：:、—\-]\s*|\s+)?|(好的|好吧|好|嗯|现在我|我来|我看看|让我|马上|稍等|等一下|okay|ok|yes|sure|alright|let me|i'll|i will|right(?: now)?|so)(?:[，,：:、—\-]\s*|\s+))/iu

const FILLER_ONLY = new Set([
  '在做了', '在做', '正在做', '处理中', '正在处理', '正在努力', '开始了', '开始处理',
  '好的', '稍等', '等一下', '我来了', '马上就来', '继续中', '工作中', '忙着呢', '看看',
  'on it', 'working on it', 'working', 'processing', 'let me check', 'checking',
  'thinking', 'sure', 'okay', 'ok', 'yes', 'got it', 'looking into it', 'starting',
].map(value => value.replace(/\s+/g, '').toLowerCase()))

const normalize = value => cleanTitleText(value).replace(/[。！？.!?：:，,；;、\s]+$/u, '').trim()

// Strip up to three leading filler fragments ("好的，我来看看X" → "看看X" is
// still filler-ish, but "在做了，盘点三仓" → "盘点三仓" is a real title).
export function stripFillerLead(value) {
  let title = normalize(value)
  for (let attempt = 0; attempt < 3; attempt++) {
    const stripped = title.replace(FILLER_PREFIX, '').trim()
    if (stripped === title || stripped === '') break
    title = stripped.replace(TRAILING_PUNCT, '').trim()
  }
  return title
}

// The displayable form of a candidate title, or undefined when the candidate
// says nothing concrete (too short, or filler once the lead is stripped).
export function usableTitleText(value) {
  const title = stripFillerLead(value)
  if (title.length < 4) return undefined
  if (FILLER_ONLY.has(title.replace(/\s+/g, '').toLowerCase())) return undefined
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
}

const CONCRETE_LATIN = /[A-Za-z]{3,}/g
const CONCRETE_FILE = /[A-Za-z0-9_-]+\.[A-Za-z]{1,6}\b|[\/\\]/

function scoreSentence(title) {
  let score = Math.min(title.length, 30) / 10
  score += Math.min((title.match(CONCRETE_LATIN) ?? []).length, 3) * 2
  if (CONCRETE_FILE.test(title)) score += 3
  if (/\d/.test(title)) score += 1
  return score
}

// The Bot's own words, picked as a title: weigh the first few sentences of
// the first lines and keep the most informative usable one. A step preface
// is usually filler first ("在做了。") + the plan second ("盘点三仓的最新
// 状态并汇总差异。") — the old first-sentence rule titled rows with the
// filler whenever the preface happened to clear the length bar.
export function titleFromStepText(text) {
  const lines = String(text ?? '').split('\n').map(part => part.trim()).filter(part => part !== '').slice(0, 3)
  let best
  let bestScore = -Infinity
  for (const line of lines) {
    // Sentence boundaries are 。！？ anywhere, but a Latin '.' only at a
    // following space — `cells.js` is one sentence, not two.
    const sentences = cleanTitleText(line).split(/(?<=[。！？])\s*|(?<=\.)\s+|(?<=[!?])\s+/).filter(part => part.trim() !== '')
    for (const sentence of sentences) {
      const title = usableTitleText(sentence)
      if (title === undefined) continue
      const score = scoreSentence(title)
      if (score > bestScore) { best = title; bestScore = score }
    }
  }
  return best
}
