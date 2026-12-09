'use client'

// /oauth/authorize — where a person's own agent (Muse, dots, Grok Bot …) sends them to connect it
// to their Stayloop account. This page is the OAuth authorization endpoint.
//
// Not signed in → the login page, and back here afterwards with the request intact (a new account
// can be made on the way). Signed in → one consent card: who is asking, where the answer goes,
// which account, what it will be able to read, ask and do, and what it cannot do. 「同意」 mints a code and sends the
// browser back to the agent; 「不同意」 sends it back with access_denied.
//
// The request (this page's own query string) is checked by the server on every call
// (/api/oauth/consent). A request that names an unknown client or redirect URI is shown as an error
// here — the browser is never sent to an address that did not check out.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Header from '@/components/Header'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/lib/useAuth'
import { useT } from '@/lib/i18n'

type View = { client: { name: string; host: string; knownAs: string | null }; gate: 'ok' | 'anonymous' | 'email_unconfirmed' | 'terms' | 'not_open'; account: { email: string | null } }
type State = { kind: 'loading' } | { kind: 'error'; code: string } | { kind: 'ready'; view: View } | { kind: 'leaving' }

async function consent(action: 'describe' | 'approve' | 'deny', query: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch('/api/oauth/consent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
    body: JSON.stringify({ action, query }),
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
}

export default function AuthorizePage() {
  const auth = useAuth()
  const router = useRouter()
  const { lang } = useT()
  const zh = lang === 'zh'
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null)
  const [query, setQuery] = useState<string | null>(null)

  useEffect(() => { setQuery(window.location.search.replace(/^\?/, '')) }, [])

  const describe = useCallback(async (q: string) => {
    const r = await consent('describe', q)
    if (r.status === 401) { router.replace(`/login?next=${encodeURIComponent(`/oauth/authorize?${q}`)}`); return }
    if (r.body.ok !== true) { setState({ kind: 'error', code: String(r.body.error || 'server_error') }); return }
    setState({ kind: 'ready', view: r.body as unknown as View })
  }, [router])

  useEffect(() => {
    if (query == null || auth.loading) return
    if (!auth.user) { router.replace(`/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`); return }
    void describe(query)
  }, [query, auth.loading, auth.user, describe, router])

  const decide = async (action: 'approve' | 'deny') => {
    if (query == null || busy) return
    setBusy(action)
    const r = await consent(action, query)
    if (r.body.ok === true && typeof r.body.redirect === 'string') {
      setState({ kind: 'leaving' })
      window.location.assign(r.body.redirect)
      return
    }
    setBusy(null)
    if (r.body.error === 'gate') { void describe(query); return }
    setState({ kind: 'error', code: String(r.body.error || 'server_error') })
  }

  return (
    <main className="flex min-h-screen flex-col bg-[#F6F8FB]">
      <Header />
      {/* the bottom padding clears the phone tab bar, which sits over the page for a signed-in person */}
      <div className="mx-auto w-full max-w-[560px] flex-1 px-5 pb-32 pt-10 sm:pt-14">
        {state.kind === 'loading' && <p className="text-[14px] text-[#5B6B7F]" data-testid="consent-loading">{zh ? '正在核对这个连接请求…' : 'Checking this connection request…'}</p>}
        {state.kind === 'leaving' && <p className="text-[14px] text-[#5B6B7F]" data-testid="consent-leaving">{zh ? '好了，正在回到你的 agent…' : 'Done — taking you back to your agent…'}</p>}
        {state.kind === 'error' && <ErrorCard code={state.code} zh={zh} />}
        {state.kind === 'ready' && state.view.gate !== 'ok' && <GateCard view={state.view} zh={zh} onRetry={() => query != null && void describe(query)} />}
        {state.kind === 'ready' && state.view.gate === 'ok' && <ConsentCard view={state.view} zh={zh} busy={busy} onDecide={decide} />}
      </div>
    </main>
  )
}

function Card({ children, testid }: { children: React.ReactNode; testid: string }) {
  return <section data-testid={testid} className="rounded-2xl border border-[#E3E9F1] bg-white p-6 shadow-[0_1px_2px_rgba(27,27,60,0.04)] sm:p-8">{children}</section>
}

function ErrorCard({ code, zh }: { code: string; zh: boolean }) {
  const why: Record<string, { zh: string; en: string }> = {
    invalid_client: { zh: '我们认不出发起这个请求的应用。', en: 'We do not recognise the app that sent this request.' },
    invalid_redirect_uri: { zh: '这个请求要把结果送到一个它没有登记过的地址。', en: 'This request asks for the answer to be sent to an address the app never registered.' },
    invalid_request: { zh: '这个请求缺少必要的信息，或者格式不对。', en: 'This request is missing something it needs, or is malformed.' },
    unsupported_response_type: { zh: '这个请求用了我们不支持的方式。', en: 'This request uses a method we do not support.' },
    invalid_target: { zh: '这个请求要连的不是 Stayloop 的这项服务。', en: 'This request is not for this Stayloop service.' },
    rate_limited: { zh: '请求太频繁了，过一会儿再试。', en: 'Too many requests — try again in a while.' },
  }
  const line = why[code] ?? { zh: '这个连接请求没法处理。', en: 'This connection request could not be handled.' }
  return (
    <Card testid="consent-error">
      <h1 className="text-[20px] font-bold tracking-tight text-[#1B1B3C]">{zh ? '这个连接请求有问题' : 'There is a problem with this request'}</h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#3D4B5F]">{zh ? line.zh : line.en}</p>
      <p className="mt-2 text-[13px] leading-relaxed text-[#5B6B7F]">{zh ? '没有任何东西被连接。回到你的 agent 那边重新点一次「连接」；如果你没有发起过连接，关掉这个页面就行。' : 'Nothing was connected. Go back to your agent and start the connection again — or, if you did not start one, just close this page.'}</p>
      <p className="mt-4 text-[12px] text-[#8A97A8]">{code}</p>
    </Card>
  )
}

function GateCard({ view, zh, onRetry }: { view: View; zh: boolean; onRetry: () => void }) {
  const text: Record<string, { zh: string; en: string }> = {
    not_open: { zh: '连接个人 agent 这项功能还没有对你的账号开放。开放以后回到你的 agent 那边再点一次「连接」就行。', en: 'Connecting a personal agent is not open to your account yet. Once it is, start the connection again from your agent.' },
    email_unconfirmed: { zh: '先确认你的邮箱：打开注册时我们发给你的那封邮件，点里面的链接，然后回到你的 agent 那边再点一次「连接」。', en: 'Confirm your email first: open the message we sent when you signed up and follow its link, then start the connection again from your agent.' },
    terms: { zh: '先同意 Stayloop 的服务条款（页面上会弹出来），然后点下面的「再试一次」。', en: 'Accept Stayloop’s terms first (a sheet on this page asks you to), then press “Try again” below.' },
    anonymous: { zh: '要先登录一个 Stayloop 账号才能连接。', en: 'You need to be signed in to a Stayloop account to connect.' },
  }
  const line = text[view.gate] ?? text.not_open
  return (
    <Card testid="consent-gate">
      <h1 className="text-[20px] font-bold tracking-tight text-[#1B1B3C]">{zh ? '现在还连不了' : 'Not yet'}</h1>
      <p className="mt-3 text-[14px] leading-relaxed text-[#3D4B5F]">{zh ? line.zh : line.en}</p>
      <p className="mt-2 text-[13px] text-[#5B6B7F]">{zh ? `账号：${view.account.email ?? ''}` : `Account: ${view.account.email ?? ''}`}</p>
      <div className="mt-5 flex flex-wrap gap-3">
        {view.gate === 'anonymous'
          ? <Link href="/login" className="rounded-full bg-[#1B1B3C] px-5 py-2.5 text-[14px] font-semibold text-white">{zh ? '去登录' : 'Sign in'}</Link>
          : <button type="button" onClick={onRetry} data-testid="consent-retry" className="rounded-full border border-[#CBD5E1] px-5 py-2.5 text-[14px] font-semibold text-[#1B1B3C]">{zh ? '再试一次' : 'Try again'}</button>}
      </div>
    </Card>
  )
}

function ConsentCard({ view, zh, busy, onDecide }: { view: View; zh: boolean; busy: 'approve' | 'deny' | null; onDecide: (a: 'approve' | 'deny') => void }) {
  const { client, account } = view
  const name = client.knownAs ?? client.name
  const can = zh
    ? ['在管的租约和每一期租金的记录', '报修单和它们走到哪一步', '站内消息，包括对方写给你的话', '等你处理的事、你的房源、你的申请走到哪一步', '你是持牌经纪的时候：客户簿里房东客户的名字和代理协议的起止日期（不含他们的邮箱和电话）']
    : ['Your tenancies and the record of each rent period', 'Maintenance requests and where they stand', 'Your messages on Stayloop, including what other people wrote to you', 'What is waiting on you, your listings, how far your applications have got', 'If you are a registered agent: the names of the landlord clients in your client book and the dates of each representation agreement (never their email or phone)']
  // 「做」第一批 (第三期, 2026-12-03)、第二批 (第四期, 2026-12-04)、房源两件 (第五期, 2026-12-08): exactly the ten actions the endpoint serves — keep in step with ACT_KINDS.
  const acts = zh
    ? [
        '在你的对话里给对方发一条消息', '报修（你是租客的时候）', '把一期租金记为已付', '确认对方记的一期租金',
        '给租客发一封「租金快到期了」的提醒（你是房东的时候）',
        '把一张报修派给 Stayloop 目录里已核验的服务商，请对方报价（你是房东的时候）',
        '批准服务商的维修报价——批准后租客会收到进入通知（你是房东的时候）',
        '确认维修完工（你是房东的时候）',
        '替你的房东客户发布一套房源（你是 Stayloop 核验过的持牌经纪的时候）——确认单上有两项声明：经纪公司与这位房东的书面代理协议现在有效、业主已书面同意刊登这套房；你在它那边确认，就是你本人作出这两项声明',
        '把你自己的一套房源下架，或者重新上架',
      ]
    : [
        'Send a message in one of your conversations', 'File a repair request (when you are the tenant)', 'Record a rent period as paid', 'Confirm a rent period the other party recorded',
        'Send your tenant a “rent is due soon” reminder (when you are the landlord)',
        'Offer a repair to a provider verified in Stayloop’s directory and ask for a quote (when you are the landlord)',
        'Approve a provider’s repair quote — your tenant is then sent the notice of entry (when you are the landlord)',
        'Accept finished repair work (when you are the landlord)',
        'Publish a home for one of your landlord clients (when you are a registered agent Stayloop has verified) — the sheet carries two statements: that your brokerage’s written representation agreement with that landlord is in force, and that the owner consented in writing to advertising the home; confirming there is you making those two statements',
        'Take one of your own listings off the market, or put it back',
      ]
  const cannot = zh
    ? ['签字，或者替你同意任何授权', '改你的账号、密码、邮箱和订阅，或者管理这些连接', '看申请人交来的材料和筛查报告', '上面十件以外的事——发布你自己的房源、给房源加照片或改内容、给申请人发决定、起草或发出租约、拒绝报价、要求返工这些现在都不行；以后开放的时候会再问你一次']
    : ['Sign anything, or give any consent for you', 'Change your account, password, email or subscription, or manage these connections', 'See applicants’ documents or screening reports', 'Anything beyond the ten things above — publishing a home of your own, adding photos to a listing or editing it, sending an applicant a decision, drafting or sending a lease, rejecting a quote, asking for rework: not today, and you will be asked again when more opens']
  return (
    <Card testid="consent-card">
      <h1 className="sl-type-head text-[22px] font-bold leading-snug tracking-tight text-[#1B1B3C]">{zh ? `让 ${name} 连接你的 Stayloop 账号？` : `Let ${name} connect to your Stayloop account?`}</h1>

      <dl className="mt-5 grid grid-cols-1 gap-3 rounded-xl bg-[#F6F8FB] p-4 text-[13px]">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="flex-none text-[#5B6B7F]">{zh ? '发起的应用' : 'App'}</dt>
          <dd className="min-w-0 break-words font-semibold text-[#1B1B3C]" data-testid="consent-client">{client.name}</dd>
          {client.knownAs
            ? <span data-testid="consent-known" className="rounded-full bg-[#E6F6EF] px-2 py-0.5 text-[11px] font-semibold text-[#047857]">{zh ? `已核实 · ${client.knownAs}` : `Recognised · ${client.knownAs}`}</span>
            : <span data-testid="consent-unknown" className="rounded-full bg-[#FFF4E5] px-2 py-0.5 text-[11px] font-semibold text-[#B45309]">{zh ? '未经核实' : 'Not verified'}</span>}
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="flex-none text-[#5B6B7F]">{zh ? '同意后回到' : 'You will return to'}</dt>
          <dd className="min-w-0 break-all font-mono text-[12px] text-[#1B1B3C]" data-testid="consent-host">{client.host}</dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="flex-none text-[#5B6B7F]">{zh ? '你的账号' : 'Your account'}</dt>
          <dd className="min-w-0 break-all text-[#1B1B3C]" data-testid="consent-account">{account.email}</dd>
        </div>
      </dl>

      {!client.knownAs && (
        <p data-testid="consent-unknown-note" className="mt-3 rounded-lg border border-[#FCD9A8] bg-[#FFFBF3] px-3 py-2 text-[13px] leading-relaxed text-[#92400E]">
          {zh ? `我们不认识这个应用。只有你自己刚刚在 ${client.host} 那边点了「连接」，才点同意。` : `We do not know this app. Agree only if you yourself just started this connection at ${client.host}.`}
        </p>
      )}

      <h2 className="mt-6 text-[14px] font-bold text-[#1B1B3C]">{zh ? '它能看到你在 Stayloop 里看得到的' : 'It can read what you can see on Stayloop'}</h2>
      <ul className="mt-2 grid grid-cols-1 gap-1.5 text-[13px] leading-relaxed text-[#3D4B5F]">
        {can.map((t) => <li key={t} className="flex gap-2"><span aria-hidden className="flex-none text-[#047857]">✓</span><span>{t}</span></li>)}
      </ul>

      <h2 className="mt-5 text-[14px] font-bold text-[#1B1B3C]">{zh ? '它能向你的 AI 助理提问' : 'It can ask your AI Agent'}</h2>
      <p className="mt-2 text-[13px] leading-relaxed text-[#3D4B5F]" data-testid="consent-ask">
        {zh
          ? '比如规矩怎么定的、一件事在 Stayloop 里怎么办、帮你把给对方的话先起草好。AI 助理只回答和起草，不替它做任何事，也不把它的话当成你的同意。它们说的每一句都记下来，你在「设置」里随时能看。'
          : 'For example what the rules say, how something is done on Stayloop, or a first draft of a message. The AI Agent only answers and drafts: it does nothing for the agent and never takes what the agent says as your consent. Every exchange is recorded, and you can read it under Settings at any time.'}
      </p>

      <h2 className="mt-5 text-[14px] font-bold text-[#1B1B3C]">{zh ? '它能替你做十件事，每件都要你先确认' : 'It can do ten things for you, each only after you confirm'}</h2>
      <ul className="mt-2 grid grid-cols-1 gap-1.5 text-[13px] leading-relaxed text-[#3D4B5F]" data-testid="consent-act-list">
        {acts.map((t) => <li key={t} className="flex gap-2"><span aria-hidden className="flex-none text-[#047857]">✓</span><span>{t}</span></li>)}
      </ul>
      <p className="mt-2 text-[13px] leading-relaxed text-[#3D4B5F]" data-testid="consent-act">
        {zh
          ? `每一件，${name} 都要先从 Stayloop 拿到一份确认单——做什么、给谁、全文——拿给你看；你在它那边说确认以后才会办，办的就是确认单上那一份。确认是在 ${name} 那边做的，Stayloop 不会再问你一遍：它以你的名义办的事，算你办的。每办完一件，Stayloop 都会通知你，记录里写明是经 ${name} 确认的；记上或确认过的租金改不了，确认完工也撤不回，代客发布时作出的两项声明记下后不能删改。代客发布的房源建好后还不公开：照片要你自己在 Stayloop 上加，再经 Stayloop 人工核验。这十件事都不付钱也不收钱，Stayloop 不经手资金。一条连接一天最多办 50 件。`
          : `For each one, ${name} first gets a confirmation sheet from Stayloop — what, to whom, the full text — and shows it to you; it happens only after you say yes there, and what happens is exactly what the sheet said. You confirm in ${name}, and Stayloop does not ask you again: what it does in your name counts as done by you. Stayloop tells you after every one, and its record says it was confirmed through ${name}; a rent payment that was recorded or confirmed cannot be changed, accepted repair work cannot be un-accepted, and the two statements made when publishing for a client cannot be edited or deleted once recorded. A home published for a client is not public yet: you add the photos yourself on Stayloop, and Stayloop reviews it by hand. None of the ten pays or collects money: Stayloop does not handle funds. A connection can do at most 50 things a day.`}
      </p>

      <h2 className="mt-5 text-[14px] font-bold text-[#1B1B3C]">{zh ? '它不能' : 'It cannot'}</h2>
      <ul className="mt-2 grid grid-cols-1 gap-1.5 text-[13px] leading-relaxed text-[#3D4B5F]">
        {cannot.map((t) => <li key={t} className="flex gap-2"><span aria-hidden className="flex-none text-[#8A97A8]">✕</span><span>{t}</span></li>)}
      </ul>

      <p className="mt-5 text-[12.5px] leading-relaxed text-[#5B6B7F]" data-testid="consent-notice">
        {zh
          ? `${name} 取走的内容由它的服务商处理，他们的服务器不归 Stayloop 管，也可能不在加拿大。你可以随时在「设置」里断开这个连接。`
          : `What ${name} reads is handled by its provider, on servers Stayloop does not control and that may be outside Canada. You can disconnect it at any time under Settings.`}
        {' '}<Link href="/privacy#connected-agents" className="underline">{zh ? '隐私说明' : 'Privacy'}</Link>
      </p>

      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" data-testid="consent-approve" disabled={!!busy} onClick={() => onDecide('approve')}
          className="basis-[180px] flex-1 rounded-full bg-[#1B1B3C] px-5 py-3 text-[15px] font-semibold text-white disabled:opacity-60">
          {busy === 'approve' ? (zh ? '正在连接…' : 'Connecting…') : (zh ? '同意并连接' : 'Agree and connect')}
        </button>
        <button type="button" data-testid="consent-deny" disabled={!!busy} onClick={() => onDecide('deny')}
          className="flex-none rounded-full border border-[#CBD5E1] px-5 py-3 text-[15px] font-semibold text-[#1B1B3C] disabled:opacity-60">
          {zh ? '不同意' : 'Decline'}
        </button>
      </div>
    </Card>
  )
}
