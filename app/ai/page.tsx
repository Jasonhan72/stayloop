'use client'

// /ai — 「AI 助理能做什么」: the one page that says what the AI Agent does today.
//
// 2026-12-11 (user: 「这么多 ai native 的功能，我们在首页的介绍你没有表达出来，这个要有个地方表达出来」 →
// design/ai-agent-showcase-plan-2026-12-11.md → 「按建议做」). The homepage shows three of these things
// happening (在对话里办完) and links here for the rest.
//
// Everything listed is in lib/agent/capabilities.ts, and that file's rule is this page's rule: only what an
// ordinary account of the role named can do today, a gate said in its own words, nothing that is open to
// test accounts only, no 「即将上线」. The routine tasks are the product's own list (lib/agent/routines.ts).
// The page has no conversation of its own — a person has one AI Agent — so, like the product page, it has
// doors into it: the ask bar under the headline, and under each item the sentence that starts it, sent as
// that role. Signed out, that is the preview: the assistant answers, the cards need an account.
import Link from 'next/link'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import AskBar from '@/components/agent/AskBar'
import { FIND_GROUND } from '@/components/directory/FindHeader'
import { PANEL } from '@/components/directory/cardStyle'
import { useT, type Lang } from '@/lib/i18n'
import { ROLE_THEME } from '@/lib/roleTheme'
import { assistantPromptHref } from '@/lib/homeDeepLink'
import type { AgentRole } from '@/lib/agent/types'
import { ROUTINE_KINDS } from '@/lib/agent/routines'
import { IN_CHAT, KEEPS, MODEL_CARE, OPEN_TOOLS, YOURS, type CapabilityKind, type Words } from '@/lib/agent/capabilities'

const pick = (b: Words, lang: Lang) => (lang === 'zh' ? b.zh : b.en)

const ROLE: Record<AgentRole, Words> = {
  landlord: { zh: '房东', en: 'Landlords' },
  tenant: { zh: '租客', en: 'Tenants' },
  agent: { zh: '经纪', en: 'Agents' },
}
const KIND: Record<CapabilityKind, Words> = {
  form: { zh: '出一张卡，你核对后确认', en: 'A card you check and confirm' },
  approval: { zh: '出一张卡，等你批准', en: 'A card that waits for your approval' },
  results: { zh: '结果直接列在回复下面', en: 'Results listed under the reply' },
}
const ROUTINE_ROLES: AgentRole[] = ['landlord', 'tenant', 'agent']

const SECTIONS: { id: string; label: Words }[] = [
  { id: 'in-chat', label: { zh: '在对话里办完', en: 'Done in the conversation' } },
  { id: 'follows-up', label: { zh: '它会主动跟进', en: 'It follows up' } },
  { id: 'yours', label: { zh: '它是你一个人的', en: 'It is yours' } },
  { id: 'keeps', label: { zh: '它守的规矩', en: 'The rules it keeps' } },
  { id: 'open', label: { zh: '别的 AI 也能用', en: 'For other AI tools' } },
  { id: 'models', label: { zh: '模型怎么更新', en: 'How the models are kept current' } },
]

const EYEBROW = 'font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-body-3'
const H2 = 'mt-2 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[32px]'
const LEAD = 'mt-3 max-w-[760px] text-[16px] leading-[1.65] text-body-2'
const JUMP = 'flex min-h-[40px] items-center rounded-full border border-line-divider bg-white px-4 text-[13.5px] font-semibold text-ink transition hover:border-brand hover:text-brand'
const WRAP = 'mx-auto max-w-[1320px] px-6 sm:px-8 lg:px-12'

function Dot({ color = '#00ACE4' }: { color?: string }) {
  return <span aria-hidden className="mt-[9px] h-1.5 w-1.5 flex-none rounded-full" style={{ background: color }} />
}

export default function AiPage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  return (
    <div style={{ background: FIND_GROUND }} className="text-body">
      <Header variant="transparent" />

      {/* ================= HERO ================= */}
      <section style={{ background: `linear-gradient(180deg,#E8F1FD 0%,${FIND_GROUND} 100%)` }}>
        <div className={`${WRAP} pb-12 pt-14 lg:pt-16`}>
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">{zh ? 'AI 助理' : 'AI Agent'}</div>
          <h1 className="sl-type-head mt-3 max-w-[860px] text-[clamp(28px,3.6vw,46px)] font-semibold leading-[1.1] tracking-[-0.03em] text-ink" data-testid="ai-title">
            {zh ? 'AI 助理能做什么' : 'What the AI Agent does'}
          </h1>
          <p className="mt-4 max-w-[720px] text-[16px] leading-[1.65] text-body-2">
            {zh
              ? '每个账号有一个自己的 AI 助理。你说一句话、发一份文件，它去读、去查、把卡片填好；要保存的、要发给别人的，等你确认。下面是它今天能做的事。'
              : 'Every account has an AI Agent of its own. Say a sentence or send a file: it reads, looks things up and fills in the card; whatever is saved or sent to someone else waits for you. Below is what it does today.'}
          </p>
          <div className="mt-7" data-testid="ai-ask">
            <AskBar zh={zh} testId="ai-ask-bar" />
            <p className="mt-2.5 max-w-[720px] pl-1 text-[13px] leading-relaxed text-body-3">
              {zh
                ? '一句话发到你的 AI 助理，在那里接着办。不用登录就能问；卡片要登录后才出现。'
                : 'One sentence goes to your AI Agent, and the work continues there. No account needed to ask; the cards appear once you are signed in.'}
            </p>
          </div>
          <nav className="mt-8 flex flex-wrap gap-2" aria-label={zh ? '本页内容' : 'On this page'} data-testid="ai-jump">
            {SECTIONS.map((x) => <a key={x.id} href={`#${x.id}`} className={JUMP}>{pick(x.label, lang)}</a>)}
          </nav>
        </div>
      </section>

      {/* ================= DONE IN THE CONVERSATION ================= */}
      <section id="in-chat" className={`${WRAP} scroll-mt-24 pb-16 pt-2`} data-testid="ai-in-chat">
        <div className={EYEBROW}>{zh ? '对话' : 'Conversation'}</div>
        <h2 className={H2}>{zh ? '在对话里办完的事' : 'What gets done in the conversation'}</h2>
        <p className={LEAD}>
          {zh
            ? '说一句话，回复下面就出一张卡片。卡片上读出来、填好的内容你都能改；不确认，就什么都不保存、不发出去。'
            : 'Say a sentence and a card appears under the reply. Whatever it read and filled in, you can change; nothing is saved or sent unless you confirm.'}
        </p>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          {IN_CHAT.map((c) => {
            const said = pick(c.say, lang)
            return (
              <article key={c.key} className={`${PANEL} flex flex-col`} data-testid="ai-capability" data-key={c.key}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <h3 className="text-[20px] font-semibold tracking-[-0.01em] text-ink">{pick(c.title, lang)}</h3>
                  <div className="flex flex-wrap gap-1.5" data-testid="ai-capability-who">
                    {c.roles.map((r) => (
                      <span key={r} className="inline-flex items-center gap-1.5 rounded-full bg-[#F1F5F9] px-2.5 py-[3px] text-[12px] text-body-2">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: ROLE_THEME[r].accent }} />{pick(ROLE[r], lang)}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="mt-1.5 text-[13px] text-body-3">{pick(KIND[c.kind], lang)}{c.openToVisitors ? (zh ? ' · 不用登录也能试' : ' · works without an account') : ''}</div>
                <ul className="mt-4 grid gap-2.5">
                  {c.points.map((x) => (
                    <li key={x.en} className="flex items-start gap-2.5 text-[14.5px] leading-relaxed text-ink"><Dot /><span className="min-w-0">{pick(x, lang)}</span></li>
                  ))}
                </ul>
                {c.limit && <p className="mt-4 rounded-xl bg-[#F1F5F9] px-3.5 py-2.5 text-[13px] leading-relaxed text-body-2" data-testid="ai-capability-limit">{pick(c.limit, lang)}</p>}
                <div className="mt-auto pt-5">
                  <Link
                    href={assistantPromptHref(c.sayAs, said)}
                    data-testid="ai-capability-say"
                    data-role={c.sayAs}
                    aria-label={zh ? `以${ROLE[c.sayAs].zh}身份跟 AI 助理说：${said}` : `Say to the AI Agent, as one of the ${ROLE[c.sayAs].en.toLowerCase()}: ${said}`}
                    className="group flex min-h-[48px] items-center justify-between gap-3 rounded-2xl border border-line-divider bg-[#F8FAFC] px-4 py-2.5 transition hover:border-brand hover:bg-white"
                  >
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold text-body-3">{zh ? '跟 AI 助理说' : 'Say to the AI Agent'}</span>
                      <span className="mt-0.5 block text-[15px] font-semibold leading-snug text-ink">{zh ? `「${said}」` : `“${said}”`}</span>
                    </span>
                    <span aria-hidden className="flex-none text-[15px] font-bold text-brand transition group-hover:translate-x-0.5">→</span>
                  </Link>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* ================= IT FOLLOWS UP ================= */}
      <section id="follows-up" className="scroll-mt-20 border-y border-line-divider bg-white" data-testid="ai-follows-up">
        <div className={`${WRAP} py-16`}>
          <div className={EYEBROW}>{zh ? '例行任务' : 'Routines'}</div>
          <h2 className={H2}>{zh ? '你不说，它也会跟进' : 'It follows up without being asked'}</h2>
          <p className={LEAD}>
            {zh
              ? '在 AI 助理面板的「任务」里开一项例行任务，它按你定的时间去做。只是告诉你的，到点直接办，办完在对话里说一声；要发给别人的，先出一张卡片等你批准。'
              : 'Turn on a routine under “Tasks” in the AI Agent’s panel and it runs on the schedule you set. What only reports to you runs on time and tells you in the conversation; what would reach someone else becomes a card that waits for your approval.'}
          </p>
          <div className="mt-6 grid gap-5 lg:grid-cols-3">
            {ROUTINE_ROLES.map((r) => (
              <div key={r} className="rounded-2xl border border-line-divider bg-[#F8FAFC] p-6" data-testid="ai-routines" data-role={r}>
                <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                  <span className="h-2 w-2 rounded-full" style={{ background: ROLE_THEME[r].accent }} />{pick(ROLE[r], lang)}
                </div>
                <ul className="mt-4 grid gap-4">
                  {ROUTINE_KINDS[r].map((k) => (
                    <li key={k.kind}>
                      <div className="text-[15px] font-semibold text-ink">{zh ? k.zh : k.en}</div>
                      <p className="mt-1 text-[13.5px] leading-relaxed text-body-2">{zh ? k.descZh : k.descEn}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-5 max-w-[760px] text-[14px] leading-relaxed text-body-3">
            {zh
              ? '不开例行任务，它每天也会替房东看一遍在管租约：租约 120 天内到期，它把续约的选项备好，出一张卡片等你决定。'
              : 'With no routine turned on, it still looks over a landlord’s tenancies every day: when a lease ends within 120 days it prepares the renewal options and puts a card in front of you to decide.'}
          </p>
        </div>
      </section>

      {/* ================= IT IS YOURS · THE RULES IT KEEPS ================= */}
      <section className={`${WRAP} py-16`}>
        <div className="grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
          <div id="yours" className="scroll-mt-24" data-testid="ai-yours">
            <div className={EYEBROW}>{zh ? '你的' : 'Yours'}</div>
            <h2 className={H2}>{zh ? '它是你一个人的' : 'It is yours alone'}</h2>
            <ul className="mt-5 grid gap-3.5">
              {YOURS.map((x) => (
                <li key={x.en} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-ink"><Dot /><span className="min-w-0">{pick(x, lang)}</span></li>
              ))}
            </ul>
          </div>
          <div id="keeps" className="scroll-mt-24" data-testid="ai-keeps">
            <div className={EYEBROW}>{zh ? '规矩' : 'Rules'}</div>
            <h2 className={H2}>{zh ? '它守的规矩' : 'The rules it keeps'}</h2>
            <p className={LEAD}>{zh ? '下面每一条都写在代码或数据库里，不是靠模型自觉。' : 'Each of these is enforced in code or in the database, not left to the model’s good sense.'}</p>
            <dl className="mt-6 grid gap-x-8 gap-y-6 sm:grid-cols-2">
              {KEEPS.map((k) => (
                <div key={k.title.en} className="min-w-0">
                  <dt className="text-[16px] font-semibold text-ink">{pick(k.title, lang)}</dt>
                  <dd className="mt-1.5 text-[14px] leading-relaxed text-body-2">{pick(k.text, lang)}</dd>
                </div>
              ))}
            </dl>
            <Link href="/rules" className="mt-6 inline-block text-[14px] font-semibold text-brand underline-offset-2 hover:underline">{zh ? '它依据的安省租房规则 →' : 'The Ontario tenancy rules it works from →'}</Link>
          </div>
        </div>
      </section>

      {/* ================= OTHER ASSISTANTS · THE MODELS ================= */}
      <section className="border-t border-line-divider bg-white">
        <div className={`${WRAP} grid gap-12 py-16 lg:grid-cols-2 lg:gap-16`}>
          <div id="open" className="scroll-mt-24" data-testid="ai-open">
            <div className={EYEBROW}>{zh ? '开放' : 'Open'}</div>
            <h2 className={H2}>{zh ? '别的 AI 也能用 Stayloop' : 'Other AI tools can use Stayloop'}</h2>
            <p className={LEAD}>
              {zh
                ? 'AI 助理依据的那套规则和算法，也作为 Stayloop API 开放：免费，不用密钥；还有一个远程 MCP 端点，可以接进支持 MCP 的 AI 对话。'
                : 'The rules and calculations the AI Agent works from are also open as the Stayloop API: free, with no key. There is a remote MCP endpoint too, for AI clients that support MCP.'}
            </p>
            <ul className="mt-5 flex flex-wrap gap-2" data-testid="ai-open-tools">
              {OPEN_TOOLS.map((x) => <li key={x.tool} className="rounded-full border border-line-divider bg-[#F8FAFC] px-3 py-1.5 text-[13px] text-ink">{pick(x.label, lang)}</li>)}
            </ul>
            <Link href="/stayloop-api" className="mt-6 inline-block text-[14px] font-semibold text-brand underline-offset-2 hover:underline">{zh ? '看 Stayloop API →' : 'See the Stayloop API →'}</Link>
          </div>
          <div id="models" className="scroll-mt-24" data-testid="ai-models">
            <div className={EYEBROW}>{zh ? '模型' : 'Models'}</div>
            <h2 className={H2}>{zh ? '背后的模型怎么更新' : 'How the models behind it are kept current'}</h2>
            <ul className="mt-5 grid gap-3.5">
              {MODEL_CARE.map((x) => (
                <li key={x.en} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-ink"><Dot /><span className="min-w-0">{pick(x, lang)}</span></li>
              ))}
            </ul>
            <Link href="/privacy" className="mt-6 inline-block text-[14px] font-semibold text-brand underline-offset-2 hover:underline">{zh ? '数据发给哪些模型，见隐私页 →' : 'Which models your data goes to: the privacy page →'}</Link>
          </div>
        </div>
      </section>

      {/* ================= ON ================= */}
      <section className={`${WRAP} py-14`}>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line-divider bg-white px-6 py-5 sm:px-7">
          <p className="min-w-0 text-[15px] leading-relaxed text-ink">{zh ? '各个模块在哪一页、整条流程怎么走，在产品页。' : 'Where each module lives and how the whole flow runs is on the product page.'}</p>
          <Link href="/platform" className="sl-btn-secondary min-h-[44px] !px-5 !py-0 !text-[14px]" data-testid="ai-to-platform">{zh ? '看产品结构' : 'See the product'}<span aria-hidden>→</span></Link>
        </div>
      </section>

      <Footer />
    </div>
  )
}
