// 「租金最多能涨到多少」 asked without the words the renewal lane listens for (2026-12-10).
//
// The landlord's renewal facts and the tenant's 涨租 pointer both hung on a list of fixed words (涨租 / 加租 /
// 租金上涨 / rent increase …). 「月租 2400，2027 年最多能涨到多少」 has none of them, so the model was never
// given the guideline: three models in a row answered that the 2027 figure was not published yet, and one
// worked an answer out at 2.5%. This is the wider net — a rent word and a going-up word in the same clause,
// in either order, or a phrase that only ever means the cap.
//
// It only ADDS facts to the prompt. The tenant's renewal lane (lease lookup, market card, no listing cards)
// still hangs on RENEWAL_INTENT_RE alone: a budget that "can go up to 2500" must not switch that on.
const RENT_ZH = '(?:租金|房租|月租)'
const CLAUSE = '[^。！？!?\\n]'

export const RENT_INCREASE_ASK_RE = new RegExp(
  [
    // 月租 2400，2027 年最多能涨到多少 · 房租明年能加多少 · 租金有没有上限
    `${RENT_ZH}${CLAUSE}{0,24}(?:涨|漲|上调|上調|调高|調高|加到|加多少|能加|上限|封顶|封頂)`,
    // 提高租金 · 上调房租 · 涨一点月租 (「加上月租一共多少」 is a sum, not a raise: 加 alone is not here)
    `(?:涨|漲|上调|上調|调高|調高|提高)${CLAUSE}{0,6}${RENT_ZH}`,
    // 最多能涨多少 · 涨多少 · 涨几个点 — in a rental conversation these are about rent
    `(?:最多|最高)${CLAUSE}{0,6}(?:涨|漲)|(?:涨|漲)(?:多少|到多少|几个点|幾個點|百分之)`,
    '涨幅|漲幅|指导比例|指導比例|指导线|指導線',
    '\\bguideline\\b',
    '\\brent\\b[^.?!\\n]{0,40}\\b(?:go(?:es)? up|going up|increas\\w*|rais\\w*|hike\\w*)\\b',
    '\\b(?:increas\\w*|rais\\w*|hike\\w*)\\b[^.?!\\n]{0,30}\\brent\\b',
  ].join('|'),
  'i',
)

/** Does this text ask how far rent may go up? Deterministic; reads only the words given. */
export const asksAboutRentIncrease = (text: string): boolean => RENT_INCREASE_ASK_RE.test(String(text ?? ''))
