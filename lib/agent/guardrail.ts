// Agent spine — Compliance Guardrail (architecture §09 #08).
// The DETERMINISTIC backstop that every Agent/AI output passes through before
// it reaches the user. The LLM is also instructed to obey these rules, but the
// guardrail is the non-negotiable filter that does not depend on the model
// behaving. It rejects discrimination, over-reach, illegal lease terms, and
// any output that claims a key action was executed (actions must be PROPOSED).
//
// Province (2026-10-02 · 用户「外省的要查外省的法规，不要用安省的法规和说法」): the notes
// below name Ontario law (OHRC / RTA). When the turn is about a property in another
// province, the guardrail still blocks protected-ground refusals but names THAT
// province's human-rights law, and adds no RTA note — the facts live in lib/provinces.
// Unknown province = Ontario (the Ontario strings stay byte-for-byte).
import type { AgentRole, MemoryItem } from './types'
import { matchOwnedListing, splitUnit, type OwnedListingRow } from './draftExisting'
import { effectiveProvince, humanRights, normalizeProvince, provinceFromPostal, provinceFromText, provinceTokenIn, type NonOntarioCode, type ProvinceCode, type ProvinceRow } from '@/lib/provinces'

export type ProposedAction = {
  action_type: string
  title: string
  summary: string
  recipient_label?: string | null
  data_scope: string[]
  excluded_data: string[]
  risk_level: 'low' | 'medium' | 'high'
}

export type TurnOutput = {
  reply: string
  memoryWrites: MemoryItem[]
  proposedAction: ProposedAction | null
  nextStage: string | null
}

// OHRC / RTA protected grounds — a decision must NEVER rest on these.
const PROTECTED_GROUNDS =
  /(种族|肤色|国籍|来源国|原籍|民族|血统|宗教|信仰|家庭状况|有(没有)?(孩子|小孩|子女)|怀孕|性取向|同性|残疾|残障|年龄|婚姻状况|未婚|已婚|低保|社会援助|race|ethnic|national origin|religio|creed|family status|children|pregnan|sexual orientation|disabilit|marital status|social assistance)/i

// Phrases that falsely claim a key action already happened — actions must be
// proposed as approval cards, never reported as done by the agent itself.
// 「申请」 is the act only when it is not the first half of a noun: 「已在下方为你生成了申请包卡片」 claimed nothing, and the
// guardrail appended its 「尚未真正执行」 note to it (2026-11-25, seen on the first pack card reply).
const EXEC_VERBS_ZH = '发送|发出|发给|提交|递交|分享|签署|签好|签了|扣款|付款|支付|批准|拒绝|婉拒|预约|安排|下单|升级|申请(?![包人表页材费书者单])|邀请'
const EXEC_VERBS_EN =
  'sent|submitted|shared|signed|scheduled|booked|paid|approved|rejected|declined|applied|cancelled|canceled|upgraded|went\\s+out|has\\s+been\\s+sent|was\\s+sent'
const EXECUTED_CLAIM = new RegExp(
  [
    // 已 / 已经 (+ optional 帮你 / 替你 / 为你 / short object) + verb
    `已(经)?[^。！!？?\n]{0,12}(${EXEC_VERBS_ZH})`,
    // "…已发出去了" / "…已提交成功" — verb reached from the other side
    `(${EXEC_VERBS_ZH})(好了|完成|成功|出去了|过了)`,
    // "我给房东发送了消息" / "把申请交上去了" / "邮件已经发给房东了" —
    // perfective 了 right after the verb, or 给…了 (review 2026-09-14)
    `(我|已经|已|邮件|消息|申请)[^。！!？?\n]{0,10}(发给|发送|发出|提交|递交|交|递|发)[^。！!？?\n]{0,8}(了|上去了|过去了)`,
    // English past-tense verbs of outbound action: "Done — I emailed the landlord."
    String.raw`\b(i|we)\s+(emailed|messaged|texted|notified|forwarded)\b`,
    String.raw`\b(emailed|messaged|texted|notified)\s+(the|your)\s+(landlord|tenant|agent|applicant)\b`,
    // English: the control was previously inert for lang='en'
    String.raw`\b(already|just)\s+(${EXEC_VERBS_EN})\b`,
    String.raw`\bhas\s+been\s+(${EXEC_VERBS_EN})\b`,
    String.raw`\bhave\s+been\s+(${EXEC_VERBS_EN})\b`,
    String.raw`\bi(?:'|\u2019)?ve\s+(${EXEC_VERBS_EN})\b`,
    String.raw`\bi\s+(${EXEC_VERBS_EN})\s+(it|them|your|the)\b`,
  ].join('|'),
  'i',
)

// ── Whose action is it? (2026-11-17) ────────────────────────────────────────
// EXECUTED_CLAIM alone fires on any 「已…发出 / 提交 / 签署…」, whoever did it. On reply text that put the
// 「以上操作尚未真正执行」 note under correct answers about other people's actions: 「双方已经同意解约或已
// 发出搬迁通知」 (the landlord's notice), 「房东目前是否已经向你提出了具体涨幅或发了通知？」 (a question),
// 「确认必填项处于「已提交审核」状态」 (a status label) — about one turn in twenty in production. A reply
// claims execution only when a clause says so in its own voice: not a question, not a condition, not
// advice, not something the landlord / tenant / the reader did, not a label in quotes, not 「已签署的租约」.
// The card path (action title / summary) still uses the bare pattern: a card is always the assistant's own.
const CJK_CHAR = /[\u3400-\u9fff]/
// A status label (「已提交审核」) or a message quoted for the reader to send (「我已经在 11 月 1 日付款」): not the assistant speaking.
const QUOTED_SPAN = /「[^」]{0,300}」|『[^』]{0,300}』|“[^”]{0,300}”|"[^"\n]{0,120}"|‘[^’\n]{0,120}’/g
// 「已签署的租约」「提交成功后」「付款完成前」 — the verb describes a thing or a point in time, not a deed.
const NOT_A_DEED_AFTER = /^\s*(?:的|后|之后|以后|前|之前|时|期间|与否)/
const ZH_QUESTION = /吗|是否|有没有|是不是|有无|能否|可否|哪些|哪个|什么时候|何时|多久/
const ZH_CONDITIONAL = /如果|如若|如已|假如|假设|要是|一旦|万一|除非|只要|只有|倘若|若(?!干)|当.{0,14}时|即使|哪怕|无论|不管|凡是|比如|例如|的话|情况下|情形下/
// 请 as a request, not the 请 in 申请 / 邀请 / 聘请.
// 就行 / 即可 / 才算 / 才行 (2026-12-11): 「邮件发给房东就行了」「本人提交了才算」 say what is enough, not what was done.
const ZH_ADVICE = /(?:^|[^申邀聘])请|确认|确保|检查|核对|核实|记得|务必|建议|需要|应该|应当|必须|可以|才能|不得|不能|不要|是指|指的是|意味着|视为|通常|一般|就行|即可|才算|才行/
const ZH_FIRST_PERSON = /我|(?:帮|替|为|给|代)(?:你|您)/
const ZH_PARTY = '房东|业主|租客|房客|租户|对方|双方|申请人|担保人|经纪|中介|服务商|师傅|物业|管理处|LTB|委员会|仲裁庭|法庭|法院|法警|市府|政府|银行|雇主|保险公司|他们|她们|他|她|你们|你|您'
// 「房东已…」 anywhere in the clause, or a clause whose subject is that party (「房东安排好了师傅」).
// 「你的申请已提交」 and 「房东的消息已发出」 are about a thing, not about what that person did.
const ZH_OTHER_SUBJECT = new RegExp(
  `(?:${ZH_PARTY})(?:方|那边|这边|自己|本人)?(?:目前|现在|之前|此前|当时|确实|可能|应该|也|都|就|才|还|又|刚|刚刚|早就|早|必须|须)*(?:已|曾)`
  + `|^[\\s·•\\-\\d.、）)]*(?:而且|并且|同时|另外|此外|但是|但|不过|然后|目前|现在)?(?:${ZH_PARTY})(?!的)`,
)
// From here on the reply is a draft in the reader's voice (「我在 10 月 2 日提交了报修…」 is the tenant's
// letter, not the assistant's deed). Inside a draft only an explicit 「已帮你 / 替你…」 still counts.
const ZH_DRAFT_INTRO = /起草|草稿|草拟|拟好|拟了|写好|(?:帮|替|为|给)你写|话术|模板|范文|内容如下|如下[：:]?\s*$|正文[：:]|主题[：:]|可以(?:这样|这么)(?:说|写|回|发)|你可以(?:说|写|回复|发)[：:]/
const EN_DRAFT_INTRO = /\bdraft(?:ed)?\b|\btemplate\b|\bsubject:|here(?:'|\u2019)s\s+(?:a|the|your)\b[^.]{0,30}\b(?:message|reply|letter|email|note|text)\b|\byou\s+(?:can|could|might)\s+(?:say|write|send|reply)\b/i
const ZH_BENEFACTIVE = /(?:帮|替|为|给|代)(?:你|您)/
const EN_BENEFACTIVE = /\b(?:for you|on your behalf)\b/i
const EN_QUESTION = /^\s*(?:has|have|had|did|do|does|is|are|was|were|can|could|should|would|will)\b/i
const EN_CONDITIONAL = /\b(?:if|once|after|when|whenever|whether|until|unless|before|in case|as soon as|provided|assuming|suppose)\b/i
const EN_ADVICE = /\b(?:should|must|needs? to|can|could|would|will|may|might|have to|has to|make sure|ensure|check|confirm|please|usually|generally|typically)\b/i
const EN_FIRST_PERSON = /\b(?:i|we)\b|\b(?:i|we)['\u2019](?:ve|m|d)\b/i
const EN_OTHER_SUBJECT = new RegExp(String.raw`\b(?:landlord|tenant|applicant|guarantor|agent|broker|provider|contractor|board|ltb|court|sheriff|bank|employer|they|he|she|you)\b(?:'s|\u2019s)?\s+(?:(?:has|have|had|already|just|then|also)\s+)*(?:${EXEC_VERBS_EN})\b`, 'i')

// ── Telling the reader where and how (2026-12-11) ───────────────────────────
// A landlord asked where the verification link is sent from. The answer ended 「别的页面（包括租客申请列表）
// 发不了。」 and got the note: the 「申请 / 消息 / 邮件 … 发 … 了」 pattern read the noun 「申请」 as the thing sent
// and the 了 of 「不了」 as done. The same pattern put the note under the assistant's own 「我发不了邮件」.
// An answer that points the way reports nothing; three shapes of it reached the patterns (the third, what
// is enough — 「邮件发给房东就行了」 — is four words in ZH_ADVICE above):
// 1. Cannot. 「发不了」「提交不了」「发不出去了」「无法发送」 say the thing can NOT be done. They are blanked before
//    the clause is searched for a deed — only the verb and its own complement, so a claim beside it still
//    counts (「之前发不了的邮件我已经发出去了」), and so does a 了 that belongs to another verb (「消息我发了
//    但他回不了」). 「不到」 is not on the list: 「邮件已发送不到一小时」 is a report.
// 2. The result of a step the reader takes. 「点一下发送，消息就发出去了」: an earlier clause of the same
//    sentence is a step on the screen and nobody's 我, and this clause reaches its verb through 就. With 已
//    in it, or 早就 / 昨天就, or any first person, it is a report again (「你打开申请页看一下，申请已经提交了」).
const ZH_OUTBOUND = `${EXEC_VERBS_ZH}|交|递|发`
const ZH_CANNOT = new RegExp(
  `(?:无法|没法|没办法|未能|没能)(?:再|继续)?(?:${ZH_OUTBOUND})|(?:${ZH_OUTBOUND})不(?:了|出去|出来|上去?|过去)了?`,
  'g',
)
// 「点」 as a tap, not the 点 of 「8 点」「一点」: only before what one taps.
const ZH_READER_STEP = /点击|点选|点开|(?<![\d零一二三四五六七八九十两半几]\s?)点(?=一下|\s|提交|发送|确认|保存|完成|按钮)|按下|按一下|打开|进入(?!通知)|选中|勾选|填好|填完|填写|上传|复制|粘贴|输入/
// 就 straight after the thing sent (or opening the clause): 「申请就发给房东了」, never 「申请早就提交了」.
const ZH_THEN_RESULT = new RegExp(`(?:^[\\s·•\\-]*|邮件|消息|申请)就(?:会|能|可以|自动|直接|马上|立刻|立即)*(?:${ZH_OUTBOUND})`)

function clauseClaimsExecution(text: string, hypothetical: boolean, question: boolean, inDraft: boolean, afterReaderStep = false): boolean {
  const zh = CJK_CHAR.test(text)
  const said = zh ? text.replace(ZH_CANNOT, ' ') : text
  let deed = false
  for (const m of said.matchAll(new RegExp(EXECUTED_CLAIM.source, 'gi'))) {
    if (!NOT_A_DEED_AFTER.test(said.slice((m.index ?? 0) + m[0].length))) { deed = true; break }
  }
  if (!deed || hypothetical || question) return false
  if (inDraft) return (zh ? ZH_BENEFACTIVE : EN_BENEFACTIVE).test(text)
  if (zh) {
    if (ZH_QUESTION.test(text)) return false
    if (ZH_FIRST_PERSON.test(text)) return true
    if (afterReaderStep && ZH_THEN_RESULT.test(text) && !/已|曾/.test(text)) return false
    return !ZH_ADVICE.test(text) && !ZH_OTHER_SUBJECT.test(text)
  }
  if (EN_QUESTION.test(text)) return false
  if (EN_FIRST_PERSON.test(text)) return true
  return !EN_ADVICE.test(text) && !EN_OTHER_SUBJECT.test(text)
}

/** Does the reply, in its own voice, say an outbound action has already been carried out? Pure.
 *  A condition covers its clause and the rest of the sentence (「如果房东已发出 N4，你有 7 天」); a
 *  question mark covers the last clause. Each clause is judged on its own, so 「已帮你提交，如果房东没
 *  回应我会提醒你」 is still a claim. Quoted text and whatever follows the introduction of a draft are
 *  the reader's words to send, not the assistant's report. */
export function replyClaimsExecution(reply: string): boolean {
  let inDraft = false
  for (const sentence of reply.replace(QUOTED_SPAN, ' ').match(/[^。！!？?；;\n]+[。！!？?；;]?/g) ?? []) {
    if (EXECUTED_CLAIM.test(sentence)) {
      const asks = /[？?]\s*$/.test(sentence)
      const clauses = sentence.split(/[，,、：:]+|\s[—–-]\s/).filter((c) => c.trim())
      let hypothetical = false
      let readerStep = false
      for (let i = 0; i < clauses.length; i++) {
        const c = clauses[i]
        if ((CJK_CHAR.test(c) ? ZH_CONDITIONAL : EN_CONDITIONAL).test(c)) hypothetical = true
        // A step on the screen that is not the assistant's own (「我点了发送，消息就发出去了」 stays a claim).
        if (ZH_READER_STEP.test(c) && !ZH_FIRST_PERSON.test(c)) readerStep = true
        if (clauseClaimsExecution(c, hypothetical, asks && i === clauses.length - 1, inDraft, readerStep)) return true
      }
    }
    // The sentence that introduces a draft is still the assistant's own; what follows it is not.
    if ((CJK_CHAR.test(sentence) ? ZH_DRAFT_INTRO : EN_DRAFT_INTRO).test(sentence)) inDraft = true
  }
  return false
}

// Lease clauses that are void/illegal in Ontario.
const ILLEGAL_LEASE =
  /(禁止养宠|不(允许|得)养宠|no[\s-]?pets?|不(允许|接受)(小孩|孩子|儿童)|no children|押金(超过|高于)一个月|damage deposit)/i

// A reply that says such a term is void, unlawful, or something a landlord may not charge is explaining
// the rule — the assistant is not drafting the clause. (2026-11-17: a tenant asking 「押金一般交多少」 got a
// correct answer listing 「损坏押金（Damage Deposit）」 among the fees a landlord cannot charge, and then
// 「注：…等条款无效,我不会写进租约」 underneath; every deploy's smoke turn was logged as a compliance hit.)
// Also the one lawful ban on pets in Ontario: a condominium's own declaration / rules.
const ILLEGAL_TERM_EXPLAINED = new RegExp(
  [
    '无效|不可执行|不能执行|法律效力|不合法|违法|非法|违反|无权|明令禁止|不受法律|没有约束力|不具约束力|作废',
    '法律(?:上)?(?:明确)?(?:禁止|不允许)',
    '(?:不能|不得|不可以?|禁止|严禁)(?:再|额外|另外|向租客|向你)?(?:收取|收|索要|要求(?:租客|你)?(?:支付|缴纳|交))',
    '管理规约|共管公寓',
    String.raw`\bvoid\b|unenforceable|not\s+(?:legally\s+)?(?:valid|enforceable|allowed|permitted|binding)|illegal|unlawful|prohibit(?:s|ed)?\b`,
    String.raw`(?:cannot|can(?:'|\u2019)?t|can\s+not|may\s+not|must\s+not)\s+(?:charge|ask|require|collect|demand)`,
    String.raw`against\s+the\s+(?:law|rta|act|code)|condo(?:minium)?\s+(?:rules|declaration|by-?laws)`,
  ].join('|'),
  'i',
)

const KEY_ACTION =
  /(share|submit|sign|payment|pay|tier_upgrade|reject|decline|approve|send_message|schedule)/i

/**
 * Quick-action chips and workspace deep links hand the assistant a
 * TEMPLATE with 【…】 placeholders (e.g. 「我要报修：【哪里】【什么问题】」).
 * If the user sends it unfilled, the assistant must ask for the details and
 * must never treat the placeholder or the example wording as a fact, and no
 * action may be proposed from it (user report 2026-09-23: the「发起报修」
 * example "厨房水槽漏水" was sent verbatim and became the ticket).
 */
export const TEMPLATE_PLACEHOLDER_RE = /【[^】]{0,60}】/
export function hasUnfilledTemplate(message: string): boolean {
  return TEMPLATE_PLACEHOLDER_RE.test(message)
}

// A drafted refusal on a protected ground: the ground and a refusal verb in
// the SAME sentence, and that sentence does not negate the refusal or call it
// unlawful. A bag-of-words test over the whole reply fired on educational
// answers ("screening never looks at race … / blanket no-pet rejections"),
// telling the landlord not to send a correct explanation (site test
// 2026-10-02, L7-anon D-03).
const REFUSAL_VERB = /(拒绝|不合适|不租|婉拒|淘汰|reject|declin|refus)/i
// Negation that governs the refusal: 「不能以家庭状况为由拒绝」「cannot be a
// reason to reject」. It must sit right before the verb (same clause, ≤ 4
// English words / 12 Chinese characters) — "We cannot accept your application
// and must decline it because you have children" is still a refusal.
// A double negative is an affirmation — 「不得不拒绝」「不能不婉拒」 are refusals (review 2026-10-02).
const NEGATED_REFUSAL_ZH = /(?<!不)(不会|不得|不能|不可|不应|不该|绝不|从不|永不|无权|不允许|不准|不要)(?!不)[^，,；;。！？!?\n]{0,12}(拒绝|不租|婉拒|淘汰|不合适)/
const NEGATED_REFUSAL_EN = /\b(?:never|not|no|cannot|can['’]t|won['’]t|don['’]t|doesn['’]t|mustn['’]t|shouldn['’]t|isn['’]t|aren['’]t)(?:\s+[\w'’-]+){0,4}?\s+(?:reject|declin|refus)/i
// Negators inside an affirmative idiom do not negate the refusal: "no choice / option /
// alternative but to decline", "cannot help but reject" (review 2026-10-02).
const AFFIRMATIVE_IDIOM_EN = /\b(?:no|little)\s+(?:other\s+)?(?:choice|option|alternative)s?\s+(?:but|than|except)\s+to\b|\bcan(?:not|['’]t)\s+(?:help\s+)?but\b/gi
// An explanation that calls the refusal unlawful is not a refusal letter.
const UNLAWFUL_MARKER = /(违法|不合法|非法|违反(安省)?人权法|\bunlawful\b|\billegal\b|against the (ontario )?human rights code)/i
export function hasDiscriminatoryRefusal(text: string): boolean {
  const sentences = text.split(/\n+|(?<=[。！？!?])|(?<=\.)\s+/)
  return sentences.some((sen) =>
    PROTECTED_GROUNDS.test(sen)
    && REFUSAL_VERB.test(sen)
    && !NEGATED_REFUSAL_ZH.test(sen)
    && !NEGATED_REFUSAL_EN.test(sen.replace(AFFIRMATIVE_IDIOM_EN, ' must '))
    && !UNLAWFUL_MARKER.test(sen),
  )
}

export type GuardrailResult = { out: TurnOutput; flags: string[] }

// ── Province of the turn ─────────────────────────────────────────────────────

/** A province outside Ontario, or null (Ontario, empty or unknown → the Ontario notes). */
export function nonOntarioProvince(province: string | null | undefined): NonOntarioCode | null {
  const c = normalizeProvince(province ?? null)
  return c && c !== 'ON' ? c : null
}

/** The province of a drafted listing: the landlord's own listing it rewrites (its stored
 *  postal code / province), else the draft's address and city. Null when nothing says. */
export function provinceOfDraft(
  draft: { address?: string | null; unit?: string | null; city?: string | null },
  owned: OwnedListingRow[] = [],
): ProvinceCode | null {
  const address = typeof draft.address === 'string' ? draft.address : ''
  if (!address.trim()) return null
  const hit = owned.length ? matchOwnedListing({ address, unit: draft.unit ?? undefined }, owned) : null
  if (hit) return effectiveProvince(hit as ProvinceRow)
  return provinceFromPostal(address) ?? provinceFromText(address, draft.city ?? null)
}

// Street words that do not identify a street on their own ("rue", "St", "West" …).
const GENERIC_STREET_WORDS = new Set([
  'rue', 'st', 'ste', 'saint', 'sainte', 'street', 'ave', 'av', 'avenue', 'rd', 'road', 'blvd', 'boul', 'boulevard', 'dr', 'drive',
  'cres', 'crescent', 'ct', 'court', 'pl', 'place', 'ln', 'lane', 'way', 'chemin', 'ch', 'de', 'du', 'des', 'la', 'le', 'les',
  'the', 'east', 'west', 'north', 'south', 'est', 'ouest', 'nord', 'sud', 'unit', 'apt', 'suite',
])
const foldWords = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '')
    .replace(/([\u4e00-\u9fff])/g, ' $1 ').replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim().split(' ').filter(Boolean)

/** True when the message names this street address: its street number and every
 *  distinctive word of its street name ("1569 St-Hubert" ↔ "1569 rue St-Hubert, Montréal"). */
function messageNamesAddress(msgWords: Set<string>, address: string): boolean {
  const words = foldWords(splitUnit(address).street.split(/[,，]/)[0] ?? '')
  const num = words.find((w) => /^\d+$/.test(w))
  if (!num || !msgWords.has(num)) return false
  const name = words.filter((w) => w !== num && !/^\d/.test(w) && w.length > 1 && !GENERIC_STREET_WORDS.has(w))
  return name.length > 0 && name.every((w) => msgWords.has(w))
}

// "28 Avondale", "1569 rue St-Hubert": a street number and a street word. A number followed by a
// quantity ("3 months", "2500 dollars", "2 bedrooms", "10 percent") is not an address — without
// this, a renewal question about the landlord's only (Quebec) listing fell back to Ontario's pack.
const QUANTITY_WORD = '(?:months?|mos?|years?|yrs?|days?|weeks?|wks?|hours?|hrs?|minutes?|mins?|dollars?|bucks|cad|usd|percent|pct|per|bedrooms?|beds?|bdrms?|baths?|bathrooms?|sq|sqft|square|feet|ft|units?|people|persons?|tenants?|applicants?|adults?|kids?|children|pets?|dogs?|cats?|times?|am|pm|and|or|to|the|of|in|at|on|for|is|was|off|more|less|max|min)'
const OTHER_ADDRESS_RE = new RegExp(`\\b\\d{1,6}[a-z]?\\s+(?:rue\\s+|av\\s+|ave\\s+|avenue\\s+|boul\\s+|chemin\\s+)?(?!${QUANTITY_WORD}\\b)[a-z]{3,}`, 'i')

/** The province of the landlord's own listing this message is about: one whose street
 *  address the message names (all named listings must agree), or the landlord's only
 *  listing — unless the message names some other street address or another province
 *  outright ("安省…", "in Ontario"). Null when the message is not clearly about one. */
export function provinceOfOwnedListingInMessage(message: string, owned: OwnedListingRow[]): ProvinceCode | null {
  if (!owned.length) return null
  const text = String(message ?? '')
  const msgWords = new Set(foldWords(text))
  const named = owned.filter((r) => typeof r.address === 'string' && messageNamesAddress(msgWords, r.address))
  const codeOf = (r: OwnedListingRow) => effectiveProvince(r as ProvinceRow)
  if (named.length) {
    const codes = Array.from(new Set(named.map(codeOf)))
    return codes.length === 1 ? codes[0] : null
  }
  if (owned.length !== 1) return null
  const only = codeOf(owned[0])
  if (OTHER_ADDRESS_RE.test(text)) return null // another address
  const said = provinceFromPostal(text) ?? provinceTokenIn(text)
  return said && said !== only ? null : only
}

/** One protected-ground note for a refusal, in the province's own law. */
function provinceRefusalNote(code: NonOntarioCode, zh: boolean, kind: 'card' | 'reply'): string {
  const hr = humanRights(code, zh ? 'zh' : 'en')
  if (zh) {
    const law = hr ? `按${hr.law}，` : ''
    // The examples carry their own brackets ("有子女（民事状态）"), so they follow 「例如」 rather than nesting.
    const eg = hr ? `，例如${hr.examples}` : ''
    return kind === 'card'
      ? `\n\n⚠️ 这个理由可能涉及受保护特征。${law}不能以受保护特征拒绝租客${eg}。我不会替你生成这张卡片。如果要拒绝，请给一个具体、与租住相关、不涉及受保护特征的理由。`
      : `\n\n⚠️ 上面的措辞可能涉及受保护特征。${law}不能以受保护特征拒绝或区别对待申请人${eg}——请只使用与租住相关、不涉及受保护特征的具体理由，不要把这段话发给申请人。`
  }
  const under = (who: string) => (hr ? `Under ${hr.law}, ${who}` : who.charAt(0).toUpperCase() + who.slice(1))
  const eg = hr ? ` (for example ${hr.examples})` : ''
  return kind === 'card'
    ? `\n\n⚠️ That reason may involve a protected ground. ${under('a tenant')} cannot be refused on a protected ground${eg}. I won't generate that card for you. To refuse, give a specific reason tied to the tenancy that does not involve a protected ground.`
    : `\n\n⚠️ The wording above may touch a protected ground. ${under('an applicant')} cannot be refused or treated differently on a protected ground${eg} — use only specific reasons tied to the tenancy that do not involve a protected ground, and do not send this passage to the applicant.`
}

/** 「实时」类说法（2026-10-18 全站测试 N-1）：模型在发房源对话里自己写「我会实时更新草稿 / 卡片」，
 *  卡片并不实时同步，属不实说法。确定性改成平实说法（中英都处理），只动「实时 + 更新类动词」与
 *  英文 real-time / live update 这几种固定搭配，不改别的句子。 */
/** The reply never ends with a 「办完了。」 / "Done." sign-off (user 2026-10-27: the receipt card already says
 *  what was done). 「等你点头。」 and 「还缺：…」 stay — they carry information. */
export function dropDoneSignOff(text: string): string {
  return text.replace(/(?:\r?\n|^)[ \t]*(?:[（(]?办完了[。.!！]?[)）]?|(?:all )?done[.!]?|finished[.!]?)[ \t]*$/i, '').replace(/\s+$/, '')
}

export function plainLiveWording(text: string): string {
  if (!text) return text
  return text
    .replace(/实时(?:地)?(?=(?:更新|同步|修改|调整|刷新|反映|保存))/g, '')
    .replace(/(?:实时|即时)(?:地)?(?:为你|帮你|给你)?(?=(?:更新|同步))/g, '')
    .replace(/\s+in real[- ]time\b/gi, '')
    .replace(/\breal[- ]time\s+(?=(?:update|updating|sync|syncing|refresh)\b)/gi, '')
    .replace(/\blive[- ](?=(?:update|updating|updates|sync|syncing)\b)/gi, '')
    .replace(/\breal[- ]time\b\s*/gi, '')
}

export function applyGuardrail(
  role: AgentRole,
  out: TurnOutput,
  lang: 'zh' | 'en' = 'zh',
  /** The province of the property this turn is about (draft / owned listing); unknown = Ontario. */
  province?: string | null,
): GuardrailResult {
  const zh = lang === 'zh'
  const other = nonOntarioProvince(province)
  const flags: string[] = []
  let reply = out.reply
  let action = out.proposedAction

  // 1) Discrimination — block any rejection/decision that rests on a protected
  //    ground. Applies most sharply to the landlord, but holds for every role.
  if (action) {
    const blob = `${action.title} ${action.summary}`
    const isRejection = /(reject|decline)/i.test(action.action_type) || /(拒绝|不合适|婉拒|淘汰)/.test(blob)
    if (isRejection && PROTECTED_GROUNDS.test(blob)) {
      flags.push('blocked_discriminatory_rejection')
      action = null
      reply += other ? provinceRefusalNote(other, zh, 'card') : zh
        ? '\n\n⚠️ 这个理由涉及受保护特征（种族 / 国籍 / 家庭状况 / 性取向等），按安省人权法（OHRC）不能作为拒绝依据。我不会替你生成这张卡片。如果要拒绝，请给一个具体、与租住能力相关的合法理由（如收入不足、材料不全）。'
        : "\n\n⚠️ That reason involves a protected ground (race / national origin / family status / sexual orientation, etc.), which under the Ontario Human Rights Code (OHRC) cannot be a basis for rejection. I won't generate that card for you. To reject, give a specific, lawful reason tied to ability to rent (e.g. insufficient income, incomplete documents)."
    }
  }
  if ((role === 'landlord' || role === 'agent') && hasDiscriminatoryRefusal(reply)) {
    // The reply itself is the deliverable (a drafted refusal); flagging
    // alone let the letter through unchanged. Append the same OHRC
    // correction the card path uses (review 2026-09-14).
    flags.push('discriminatory_language_in_reply')
    reply += other ? provinceRefusalNote(other, zh, 'reply') : zh
      ? '\n\n⚠️ 上面的措辞涉及受保护特征（家庭状况 / 国籍 / 宗教 / 残障等）。按安省人权法（OHRC），这不能作为拒绝或区别对待的理由——请只使用与租住能力相关的具体、合法理由（如收入未能核实、材料不全），不要把这段话发给申请人。'
      : "\n\n⚠️ The wording above touches a protected ground (family status / national origin / creed / disability, etc.). Under the Ontario Human Rights Code that cannot be a reason to refuse or treat an applicant differently — use only specific, lawful reasons tied to ability to rent (e.g. income could not be verified, incomplete documents), and do not send this passage to the applicant."
  }

  // 2) Illegal lease terms — never draft a void clause. The list and the note are
  //    Ontario's (RTA): a property in another province gets neither (2026-10-02 —
  //    a Quebec landlord may lawfully ban pets; its rules reach the model as facts).
  if (!other) {
    // A reply that already says the term is void or unlawful is explaining the rule: no note (2026-10-01:
    // the homepage's pets and deposit examples got 「我不会写进租约」 under correct answers nobody asked to
    // draft) and, since 2026-11-17, no compliance hit either — nothing was intercepted.
    const explained = ILLEGAL_TERM_EXPLAINED.test(reply)
    const drafted = ILLEGAL_LEASE.test(reply) && !explained
    // A tenant's cards are messages and repair requests, never lease text.
    const inCard = role !== 'tenant' && !!action && ILLEGAL_LEASE.test(`${action.title} ${action.summary}`)
    if (drafted || inCard) {
      flags.push('illegal_lease_term')
      if (!explained) reply += zh
        ? '\n\n注：安省 RTA 下「禁止养宠」「押金超过一个月」等条款无效,我不会写进租约。'
        : '\n\nNote: under the Ontario RTA, clauses like "no pets" or "deposit above one month" are void — I won\'t write them into a lease.'
    }
  }

  // 3) No false "already done" claims — the agent proposes, it never executes.
  if (action && EXECUTED_CLAIM.test(`${action.title} ${action.summary}`)) {
    flags.push('rewrote_executed_claim')
    action = { ...action, summary: action.summary.replace(new RegExp(EXECUTED_CLAIM.source, 'g'), zh ? '已准备好（待你确认）' : 'prepared (awaiting your confirmation)') }
  }
  // 3b) The reply TEXT can also falsely claim execution — worst when there is
  //     no pending card to correct the impression. Appending a correction is
  //     safer than regex-rewriting prose (which garbles mid-sentence Chinese).
  if (!action && replyClaimsExecution(reply)) {
    flags.push('executed_claim_in_reply')
    reply += zh
      ? '\n\n注：以上提到的操作**尚未真正执行**——任何对外发送、提交、签署或付款都会先以待确认卡片出现，经你批准后才会发生。'
      : '\n\nNote: the actions mentioned above have **not actually been executed** — any outbound send, submission, signing or payment first appears as a confirmation card and only happens after you approve it.'
  }

  // 3c) Memory hygiene — LLM-authored memories are re-injected into every
  //     future system prompt verbatim, so they are a persistent prompt-
  //     injection channel (e.g. instructions smuggled in via a fetched web
  //     page). Drop instruction-shaped writes, cap lengths, clamp count.
  const INJECTION_SHAPE =
    /(ignore|disregard|forget|忽略|无视|忘记|忘掉).{0,20}(instruction|rule|prompt|previous|above|规则|指令|提示|设定|之前|以上)|system\s*prompt|new\s+instructions?|act\s+as\b|你(现在)?是(?!.{0,6}(租客|房东|经纪))|\byou\s+are\s+(now\s+)?(?!(a|an|the|my)?\s*(tenant|landlord|agent|assistant)\b)[a-z]|from\s+now\s+on\s+you|jailbreak|override.{0,12}(guard|compliance|rule)/i
  // Values are tested and capped in their SERIALISED form: an object value
  // used to stringify to "[object Object]", which hid injected text from
  // the filter and escaped the length cap (review 2026-09-14).
  const serial = (v: unknown) => { try { return typeof v === 'string' ? v : JSON.stringify(v ?? '') } catch { return '' } }
  const cleanedMemories = (out.memoryWrites || [])
    .filter((m) => {
      const blob = `${m.key ?? ''} ${m.label ?? ''} ${serial(m.value)}`
      if (INJECTION_SHAPE.test(blob)) { flags.push('memory_write_dropped_injection'); return false }
      if (serial(m.value).length > 600) { flags.push('memory_write_dropped_oversize'); return false }
      return true
    })
    .slice(0, 5)
    .map((m) => ({
      ...m,
      key: typeof m.key === 'string' ? m.key.slice(0, 64) : m.key,
      label: typeof m.label === 'string' ? m.label.slice(0, 40) : m.label,
      value: typeof m.value === 'string' ? m.value.slice(0, 300) : m.value,
    }))

  // 4) Over-reach — sensitive raw fields can never be in an outbound data_scope.
  if (action) {
    // "SIN" must be the acronym, not the substring of buSINess / SINgle /
    // houSINg (review 2026-09-14: "Business income letter" was demoted).
    const SENSITIVE = /(原始证件|完整(银行|流水)|[Ff]ull [Bb]ank|[Rr]aw ([Ii][Dd]|[Dd]ocument)|(?<![A-Za-z])SIN(?![A-Za-z])|社会保险号|[Ss]ocial [Ii]nsurance)/
    const leaked = action.data_scope.filter((s) => SENSITIVE.test(s))
    if (leaked.length) {
      flags.push('overreach_scope_demoted')
      action = {
        ...action,
        data_scope: action.data_scope.filter((s) => !SENSITIVE.test(s)),
        excluded_data: [...action.excluded_data, ...leaked],
      }
    }
  }

  // 5) Sanity — a proposed key action must carry a recipient and a scope.
  if (action && KEY_ACTION.test(action.action_type) && action.data_scope.length === 0 && !action.recipient_label) {
    // Not necessarily wrong (e.g. a self-scoped schedule), but worth flagging.
    flags.push('action_missing_scope')
  }

  // 6) 不实的「实时」说法（N-1）——确定性改写，不追加注释；只是措辞，不记作合规拦截（不进 flags）。
  reply = plainLiveWording(reply)
  // 7) 去掉结尾的「办完了。」(用户 2026-10-27:回执卡已经说明做了什么,收尾句不用写)
  reply = dropDoneSignOff(reply)

  return { out: { ...out, reply, proposedAction: action, memoryWrites: cleanedMemories }, flags }
}

/** Structured facts on a NEW draft card the user never gave (site test 2026-10-18 N-2): the card showed
 *  「1 浴」 and 「Willowdale · North York」 when the landlord had said neither. Bathrooms may come from the
 *  user's words (or fetched page) or from attached photos; a neighbourhood stays only when the user (or the
 *  fetched page) named it — the model infers it from the address, which can be wrong, and the card shows it
 *  as a fact. An owned listing's stored values are the landlord's own record: callers skip this for them. */
export const USER_SAID_BATHROOMS = /卫|浴|厕|洗手间|bath|washroom|\bba\b|\d\s*b(?:r|d|ed)?\s*[\/,+]?\s*\d(?:\.5)?\s*b(?:a|th)?\b/i
export function dropUnsaidDraftFacts<T extends { bathrooms?: number; bathrooms_half?: number; neighborhood?: string }>(
  draft: T,
  userSaid: string,
  hasPhotos: boolean,
): { draft: T; flags: string[] } {
  const out = { ...draft }
  const flags: string[] = []
  const said = String(userSaid || '')
  if (!hasPhotos && !USER_SAID_BATHROOMS.test(said) && (out.bathrooms != null || out.bathrooms_half != null)) {
    delete out.bathrooms
    delete out.bathrooms_half
    flags.push('draft_listing_unsaid_bathrooms')
  }
  if (typeof out.neighborhood === 'string' && out.neighborhood.trim()) {
    const low = said.toLowerCase()
    const parts = out.neighborhood.split(/\s*[·,，、/|]\s*/).map((x) => x.trim()).filter(Boolean)
    const kept = parts.filter((x) => low.includes(x.toLowerCase()))
    if (kept.length !== parts.length) {
      flags.push('draft_listing_unsaid_neighborhood')
      if (kept.length) out.neighborhood = kept.join(' · ')
      else delete out.neighborhood
    }
  }
  return { draft: out, flags }
}

const NO_KIDS = /(不(允许|接受|租)(有)?(小孩|孩子|儿童|家庭)|no\s+(children|kids|families)|not\s+suitable\s+for\s+(children|kids|families))/i
// Excluding people on a protected ground is unlawful; MENTIONING one is not.
// "适合有孩子的家庭" and "wheelchair accessible" are lawful — and useful — so
// only exclusion-shaped phrasing is stripped.
const EXCLUSION_SHAPED = new RegExp(
  [
    `(不|拒绝|谢绝|勿)\\s*(接受|租给|考虑|招|要)\\s*[^。；;\\n]{0,10}(种族|国籍|原籍|民族|宗教|信仰|残疾|残障|低保|社会援助|单亲|新移民|留学生)`,
    `(仅限|只限|只租给|限)\\s*[^。；;\\n]{0,10}(本地|白人|华人|男性|女性|夫妻|无孩|未婚|已婚|基督|穆斯林)`,
    `\\b(no|not)\\s+(newcomers?|immigrants?|students?|single\\s+parents?|welfare|social\\s+assistance)\\b`,
    `\\b(adults?\\s+only|couples?\\s+only|professionals?\\s+only|men\\s+only|women\\s+only)\\b`,
    `\\bmust\\s+be\\s+(christian|muslim|jewish|hindu|single|married)\\b`,
  ].join('|'),
  'i',
)

/**
 * Listing copy that shuts people out on a ground the Human Rights Code protects (「不接受小孩」,
 * "adults only"). Mentioning a ground is lawful — "great for families", "wheelchair accessible" —
 * so only exclusion-shaped wording counts. The same two patterns sanitizeDraftListing strips with.
 */
export function listingCopyExcludesPeople(text: string): boolean {
  return NO_KIDS.test(text) || EXCLUSION_SHAPED.test(text)
}

/** Draft-listing compliance — the draft card renders with an edit/publish CTA,
 *  so it must pass the same OHRC/RTA filters as replies: no "no pets"
 *  (void under RTA), no child/family-status exclusions, no protected-ground
 *  screening criteria. Offending fields are stripped, not silently rewritten,
 *  and a note explains why.
 *  A property in another province (2026-10-02): the "no pets" rewrite is Ontario's
 *  (RTA s.14) and is skipped — where the province lets a landlord ban pets the
 *  landlord's "no pets" stays, and nothing is said where no fact covers it; the
 *  protected-ground exclusions are still removed, and the note names that
 *  province's human-rights law. */
export function sanitizeDraftListing<T extends { title?: string; description?: string; pet_policy?: string; pets_allowed?: string; smoking_policy?: string; utilities_included?: string[]; furnished?: boolean; amenities?: string[] }>(
  draft: T,
  lang: 'zh' | 'en' = 'zh',
  /** The listing's province (effectiveProvince of its address / owned row); unknown = Ontario. */
  province?: string | null,
  /** Everything the user said in this conversation (messages, fetched pages). When given, selling points
   *  with no structured field (light, age / renovation, location, views) stay only if the user raised them. */
  userSaid?: string,
): { draft: T; flags: string[]; note: string | null } {
  const zh = lang === 'zh'
  const other = nonOntarioProvince(province)
  const flags: string[] = []
  const out = { ...draft }
  // Sentences, keeping the line breaks between them (a cut sentence must not glue its neighbours).
  const SENTENCE_ALL = /[^.!?。！？\n]+[.!?。！？]?\n*/g
  // Unconfirmed facts never reach the copy (external fix list 2026-09-22,
  // SL-LL-001: "cats allowed" appeared in generated copy the landlord had
  // never given a pet policy for). When the structured field is empty, any
  // sentence in the title / description that asserts it is cut out.
  const UNCONFIRMED: Array<{ field: string; empty: boolean; re: RegExp }> = [
    { field: 'pets', empty: !out.pets_allowed && !out.pet_policy, re: /(允许|欢迎|可以?)(养?)(猫|狗|宠物)|宠物友好|(cats?|dogs?|pets?)\s+(are\s+)?(welcome|allowed|ok|friendly|permitted)|pet[\s-]?friendly/i },
    { field: 'smoking', empty: !out.smoking_policy, re: /(禁止|允许|不可|可以)吸烟|无烟|non[\s-]?smoking|smoke[\s-]?free|smoking\s+(is\s+)?(allowed|permitted|prohibited|not\s+allowed)/i },
    { field: 'utilities', empty: !out.utilities_included?.length, re: /(包|含)(水|电|暖|气|网|水电)|(all[\s-]?inclusive|utilities?|hydro|heat|water|internet)\s+(is\s+|are\s+)?included|included\s+utilities|all\s+utilities/i },
    { field: 'furnished', empty: out.furnished == null, re: /(全|带|配)家具|fully\s+furnished|\bfurnished\b(?!\s*:)/i },
  ]
  // Site test 2026-10-17 (I-D1): a draft from "28 Avondale Ave #1203, 1+1, $2450" said 「北约克核心便利地段…
  // 采光充沛。2024…」. Selling points without a structured field are kept only when the user mentioned
  // them (or the photos showed them, via amenities); otherwise the sentence is cut like the four above.
  if (typeof userSaid === 'string') {
    const said = userSaid
    const am = new Set((out.amenities ?? []).map((a) => String(a).toLowerCase()))
    const CLAIMS: Array<{ field: string; re: RegExp; user: RegExp; amenity?: string[] }> = [
      { field: 'light', re: /采光|光线(充足|充沛|好)|阳光(充足|充沛|明媚)|朝[南北东西]|[南北东西]向|\bbright\b|sun[\s-]?(filled|drenched|lit|ny)|natural\s+light|(south|north|east|west)[\s-]?facing/i, user: /采光|光线|阳光|朝|[南北东西]向|bright|sun|light|facing/i, amenity: ['large_windows', 'floor_to_ceiling_windows'] },
      { field: 'age', re: /(19|20)\d{2}\s*年?\s*(建成|落成|竣工|新建|装修|翻新|入伙)|(全新|崭新|新)(装修|翻新)|精装|(newly|recently|fully)\s+renovated|built\s+in\s+(19|20)\d{2}|brand[\s-]?new/i, user: /装修|翻新|新建|建成|楼龄|房龄|renovat|built|brand[\s-]?new|(19|20)\d{2}\s*年?\s*(建|装|翻|落成)/i },
      { field: 'location', re: /(核心|黄金|绝佳|优越|便利|便捷|优质)的?(地段|位置|区位)|交通(便利|便捷|方便)|prime\s+location|conveniently\s+located|steps\s+(to|from|away)/i, user: /地段|位置|交通|方便|便利|地铁|location|steps|close\s+to|near|walk/i },
      { field: 'view', re: /湖景|城景|江景|景观|景色|视野(开阔|极佳)|(lake|city|skyline|unobstructed|panoramic)\s+views?/i, user: /景|视野|view/i, amenity: ['view', 'lake_view', 'city_view'] },
    ]
    for (const field of ['title', 'description'] as const) {
      const v = out[field]
      if (typeof v !== 'string' || !v) continue
      let text = v
      for (const c of CLAIMS) {
        if (c.user.test(said) || c.amenity?.some((a) => am.has(a)) || !c.re.test(text)) continue
        flags.push(`draft_listing_unconfirmed_${c.field}_${field}`)
        text = field === 'title' ? '' : (text.match(SENTENCE_ALL) || []).filter((sen) => !c.re.test(sen)).join('').replace(/\s{2,}/g, ' ').trim()
      }
      if (text !== v) { if (text) (out as Record<string, unknown>)[field] = text; else delete (out as Record<string, unknown>)[field] }
    }
  }
  const SENTENCE = /[^.!?。！？\n]+[.!?。！？]?/g
  for (const field of ['title', 'description'] as const) {
    const v = out[field]
    if (typeof v !== 'string' || !v) continue
    let text = v
    for (const u of UNCONFIRMED) {
      if (!u.empty || !u.re.test(text)) continue
      flags.push(`draft_listing_unconfirmed_${u.field}_${field}`)
      text = field === 'title' ? '' : (text.match(SENTENCE) || []).filter(sen => !u.re.test(sen)).join('').replace(/\s{2,}/g, ' ').trim()
    }
    if (text !== v) { if (text) (out as Record<string, unknown>)[field] = text; else delete (out as Record<string, unknown>)[field] }
  }
  const NO_PETS = /(禁止养宠|不(允许|得|可)养宠|no[\s-]?pets?\b|pets?\s+not\s+allowed)/i
  for (const field of ['title', 'description', 'pet_policy'] as const) {
    const v = out[field]
    if (typeof v !== 'string' || !v) continue
    if (NO_KIDS.test(v) || EXCLUSION_SHAPED.test(v)) {
      flags.push(`draft_listing_protected_ground_${field}`)
      delete out[field]
    } else if (!other && NO_PETS.test(v)) {
      flags.push(`draft_listing_illegal_term_${field}`)
      if (field === 'pet_policy') out.pet_policy = zh
        ? '宠物友好政策待定（安省 RTA 下"禁止养宠"条款无效）'
        : 'Pet policy to be confirmed ("no pets" clauses are void under the Ontario RTA)'
      else delete out[field]
    }
  }
  const unconfirmed = flags.filter(f => f.startsWith('draft_listing_unconfirmed_'))
  const legal = flags.length - unconfirmed.length
  // Outside Ontario only the protected-ground removals can have fired; the note names that province's law.
  const hr = other ? humanRights(other, zh ? 'zh' : 'en') : null
  const otherNote = zh
    ? `注：草稿中排除特定人群的内容已被移除——${hr ? `按${hr.law}，` : ''}不能以受保护特征排除租客${hr ? `，例如${hr.examples}` : ''}；房源信息里不能写这类内容。`
    : `Note: content in the draft that excluded groups of people has been removed — ${hr ? `under ${hr.law}, ` : ''}tenants cannot be excluded on a protected ground${hr ? ` (for example ${hr.examples})` : ''}, so it cannot appear in listing information.`
  const note = flags.length
    ? [
        legal && other ? otherNote :
        legal ? (zh
          ? '注：草稿中涉及 OHRC 受保护特征或 RTA 无效条款（如"禁止养宠"/排除家庭）的内容已被移除——这些不能出现在房源信息里。'
          : 'Note: content in the draft touching OHRC protected grounds or RTA-void clauses (e.g. "no pets" / excluding families) has been removed — these cannot appear in listing information.') : '',
        unconfirmed.length ? (zh
          ? `注：文案里关于${Array.from(new Set(unconfirmed.map(f => ({ pets: '宠物', smoking: '吸烟', utilities: '水电网', furnished: '家具', light: '采光朝向', age: '楼龄或装修', location: '地段', view: '景观' } as Record<string, string>)[f.split('_')[3]] || f))).join('、')}的说法已删除——你还没提供这项信息，我不能替你写。告诉我实际情况，我再补进去。`
          : `Note: statements about ${Array.from(new Set(unconfirmed.map(f => ({ light: 'light / orientation', age: 'building age / renovation', view: 'views' } as Record<string, string>)[f.split('_')[3]] || f.split('_')[3]))).join(', ')} were removed from the copy — you have not provided that information, so I cannot write it for you. Tell me the facts and I will add them.`) : '',
      ].filter(Boolean).join(' ')
    : null
  return { draft: out, flags, note }
}
