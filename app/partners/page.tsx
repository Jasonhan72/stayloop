'use client'

// /partners → "where our data comes from" (2026-09-22, EliseAI benchmark
// item L). EliseAI's integrations page is a filterable partner directory; we
// have no signed partnerships to show, so the honest equivalent is a source
// directory: every external system a Stayloop result can rest on, what it is
// used for, and its real status today. Nothing here is a logo wall.
import Link from 'next/link'
import { useState } from 'react'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import { useT, type Lang } from '@/lib/i18n'

type Status = 'live' | 'sandbox' | 'preparing' | 'demo' | 'ended'
type Cat = 'screening' | 'listings' | 'verification' | 'ai'

const STATUS: Record<Status, { label: Record<Lang, string>; cls: string }> = {
  live: { label: { zh: '已接入', en: 'Live' }, cls: 'bg-success/10 text-success' },
  sandbox: { label: { zh: '已接入 · 沙箱', en: 'Integrated · sandbox' }, cls: 'bg-warning/10 text-warning' },
  preparing: { label: { zh: '筹备中', en: 'In preparation' }, cls: 'bg-surface-chip text-body-3' },
  demo: { label: { zh: '示范阶段', en: 'Demonstration stage' }, cls: 'bg-warning/10 text-warning' },
  ended: { label: { zh: '已停用', en: 'Discontinued' }, cls: 'bg-surface-chip text-body-3' },
}

const CATS: { key: Cat | 'all'; label: Record<Lang, string> }[] = [
  { key: 'all', label: { zh: '全部', en: 'All' } },
  { key: 'screening', label: { zh: '筛查与公开记录', en: 'Screening & public records' } },
  { key: 'listings', label: { zh: '房源与行情', en: 'Listings & market' } },
  { key: 'verification', label: { zh: '申请人本人授权核验', en: 'Applicant-authorised verification' } },
  { key: 'ai', label: { zh: 'AI 服务商', en: 'AI providers' } },
]

const SOURCES: { name: string; cat: Cat; status: Status; use: Record<Lang, string>; note?: Record<Lang, string>; href?: string }[] = [
  { name: 'Ontario LTB order catalogue', cat: 'screening', status: 'live', href: 'https://data.ontario.ca/dataset/ltb-order-catalogue',
    use: { zh: '安省开放数据的 LTB 终局判令，落库后按姓名与地址佐证实查；每月 3 号自动刷新（增 + 删）。', en: 'Ontario open-data LTB final orders, indexed and searched by name with address corroboration; refreshed on the 3rd of each month (adds and removals).' },
    note: { zh: '目录只覆盖安省已发布的窗口，「未查到」不等于「从未涉诉」；目录没有判决结果字段。', en: 'Covers only the window Ontario has published — "not found" is not "never involved"; the catalogue carries no outcome field.' } },
  { name: 'Ontario Courts portal (Civil & Small Claims)', cat: 'screening', status: 'live',
    use: { zh: '真当事人检索：申请人与共同申请人的民事与小额法庭记录，全部字序与模糊变体都查后合并。', en: 'True party search: civil and small-claims records for the applicant and co-applicants; every name order and fuzzy variant is queried, then merged.' },
    note: { zh: '门户对部分出口地区返回 403 时走加拿大区数据库中转；立案不等于结果，报告不下结论。', en: 'When the portal returns 403 to some egress regions, requests relay through the Canadian-region database; a filing is not an outcome and the report says so.' } },
  { name: 'CanLII (index search)', cat: 'screening', status: 'live',
    use: { zh: '判例索引的「提及」检索，永不计分；CanLII API 本身没有当事人检索，报告如实标注。', en: '"Mention" search over the case-law index, never scored; the CanLII API has no party search and the report says so.' } },
  { name: 'Corporations Canada (federal registry)', cat: 'screening', status: 'live', href: 'https://ised-isde.canada.ca/site/corporations-canada/en',
    use: { zh: '深度核查的雇主 / BN 核验；每月 5 号全量刷新，截断下载会直接失败而不是静默「成功」。', en: 'Employer / BN verification for deep checks; full refresh on the 5th of each month, and a truncated download fails loudly instead of "succeeding".' } },
  { name: 'OpenCorporates (Ontario registry)', cat: 'screening', status: 'live', href: 'https://opencorporates.com',
    use: { zh: '安省公司注册状态（Active / Inactive）、董事（如公开）；Inactive 时再查 Ontario Gazette 的注销原因。', en: 'Ontario corporate status (Active / Inactive) and officers where published; an Inactive result triggers the Ontario Gazette lookup for the reason.' } },
  { name: 'Ontario Gazette · Government Notices Respecting Corporations', cat: 'screening', status: 'live', href: 'https://www.ontario.ca/search/ontario-gazette',
    use: { zh: '公司为何注销：《公司税法》违约注销、《公司信息法》未申报、自愿解散、复活。只读 ontario.ca 页面。', en: 'Why a corporation was dissolved: Corporations Tax Act default, Corporations Information Act non-filing, voluntary dissolution, revival. Reads ontario.ca pages only.' } },
  { name: 'Bank Act Schedules I / II / III', cat: 'screening', status: 'live', href: 'https://laws-lois.justice.gc.ca/eng/acts/B-1.01/',
    use: { zh: '雇主是银行时不查公司注册库，直接对照《银行法》附表（OSFI 监管实体）。', en: 'When the employer is a bank it is matched against the Bank Act schedules (OSFI-regulated entities) instead of a corporate registry.' } },
  { name: 'RDAP (domain registration data)', cat: 'screening', status: 'live', href: 'https://rdap.org',
    use: { zh: '在职信上的雇主域名注册日期；域名不存在或注册晚于信称入职一年以上会标记。', en: 'Registration date of the employer domain on an employment letter; a non-existent domain, or one registered more than a year after the claimed start date, is flagged.' } },
  { name: 'Realtor.ca · Rentals.ca · Kijiji (public listing pages)', cat: 'listings', status: 'live',
    use: { zh: '对话里找房、Stayloop 自有房源不够时，AI 助理按你的条件读取这些站点公开的房源列表页，做成标明「外部房源 · 未经核验」的卡片，点开是原网站。', en: 'When a search in the conversation runs short of Stayloop’s own listings, the AI Agent reads these sites’ public listing pages for your criteria and shows what fits as cards marked “External listing · not verified”, each opening the source site.' },
    note: { zh: '不是数据合作：只读公开的列表页，不保存这些房源，不放进 Stayloop 的房源库；站点拒绝自动访问时不读，只给跳转链接。', en: 'Not a data partnership: public list pages only, nothing stored and nothing added to Stayloop’s catalogue; when a site declines an automated visit it is not read and you get a link instead.' } },
  { name: 'Realtor.ca (imported listings)', cat: 'listings', status: 'ended', href: 'https://www.realtor.ca',
    use: { zh: '曾作为示范阶段的房源来源，已导入的房源已归档。', en: 'Was a demonstration-stage listing source; the imported listings have been archived.' },
    note: { zh: '2026-10-13 起不再导入，Stayloop 的房源库里没有来自 Realtor.ca 的房源；对话里的读取见上一条。', en: 'Not imported since 2026-10-13; nothing in Stayloop’s catalogue comes from Realtor.ca. For reads in the conversation see the entry above.' } },
  { name: 'TRREB Rental Market Report', cat: 'listings', status: 'ended', href: 'https://trreb.ca/market-data/rental-market-report/',
    use: { zh: '曾作为行情卡与续约 90 天触点的季度基准。', en: 'Was the quarterly benchmark behind the market card and the 90-day renewal touchpoint.' },
    note: { zh: '2026-10-13 起不再读取 TRREB 季报（版权所有，未获转载许可）。', en: 'Not read since 2026-10-13: the report is all rights reserved and Stayloop holds no licence to reproduce it.' } },
  { name: 'CMHC Rental Market Survey', cat: 'listings', status: 'live', href: 'https://www.cmhc-schl.gc.ca/professionals/housing-markets-data-and-research/housing-data/data-tables/rental-market/rental-market-report-data-tables',
    use: { zh: '分区 × 户型的年度平均租金（专门出租公寓与出租公寓单元），每年 10 月调查、12 月发布；行情卡与续约触点的基准。', en: 'Annual average rent by zone and bedroom count (purpose-built apartments and rental condominium units), surveyed each October and published in December; the benchmark behind the market card and the renewal touchpoint.' },
    note: { zh: '按 CMHC 数据使用许可转载并注明来源。', en: 'Reproduced under the CMHC data licence agreement with the source stated.' } },
  { name: 'Statistics Canada · Quarterly Rent Statistics (Table 46-10-0092-01)', cat: 'listings', status: 'live', href: 'https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=4610009201',
    use: { zh: '多伦多 CMA 按户型的季度平均挂牌租金；首页数据带的季度数和行情卡的趋势线来自它。', en: 'Quarterly average asking rent for the Toronto CMA by unit type; the quarter count on the homepage band and the trend line on the market card come from it.' },
    note: { zh: '加拿大政府开放许可。', en: 'Open Government Licence – Canada.' } },
  { name: 'Veriff', cat: 'verification', status: 'sandbox', href: 'https://www.veriff.com',
    use: { zh: '申请人本人授权的证件 + 活体核验，只保留证件末四位。', en: 'Applicant-authorised document and liveness check; only the last four characters of the ID are kept.' },
    note: { zh: '生产凭证待签约。', en: 'Production credentials pending contract.' } },
  { name: 'Flinks', cat: 'verification', status: 'sandbox', href: 'https://flinks.com',
    use: { zh: '申请人授权的 90 天入账摘要（掩码账号、循环入账、NSF 次数），原始流水不落库。', en: 'Applicant-authorised 90-day deposit summary (masked account, recurring deposits, NSF count); raw transactions are never stored.' },
    note: { zh: '沙箱结果标 sandbox，不进评分。', en: 'Sandbox results are labelled and never scored.' } },
  { name: 'Equifax Canada', cat: 'verification', status: 'preparing', href: 'https://www.consumer.equifax.ca',
    use: { zh: '申请人本人授权的征信直拉（姓名 / 出生日期 / 现住址，不收 SIN），结果与上传报告同一形状。', en: 'Applicant-authorised bureau pull (name / date of birth / current address, no SIN) in the same shape as an uploaded report.' },
    note: { zh: '等待加拿大商业协议与 API 参考；直拉须在完成《消费者报告法》注册后上线。', en: 'Awaiting the Canadian commercial agreement and API reference; the pull goes live only after Consumer Reporting Act registration.' } },
  { name: 'Anthropic · OpenAI · Google (default models)', cat: 'ai', status: 'live',
    use: { zh: 'AI 助理对话、文件读取与一致性审查；模型槽位由管理员配置、登录用户可自选。服务器位于美国。', en: 'AI Agent turns, document reading and coherence review; model slots are set by administrators and users may choose their own. Servers in the United States.' } },
  { name: 'Alibaba DashScope (Qwen OCR fallback)', cat: 'ai', status: 'live',
    use: { zh: '扫描件无法读取时的 OCR 回退，端点在中国大陆；隐私页第 2 节如实披露。', en: 'OCR fallback for unreadable scans; endpoint in mainland China, disclosed in section 2 of the privacy page.' } },
  { name: 'Jina Reader / Search', cat: 'ai', status: 'live', href: 'https://jina.ai',
    use: { zh: '网页阅读与检索中转（CanLII 索引、雇主网页），服务器在德国 / 美国。', en: 'Web reading and search relay (the CanLII index, employer pages); servers in Germany / United States.' } },
]

export default function PartnersPage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  const [cat, setCat] = useState<Cat | 'all'>('all')
  const rows = cat === 'all' ? SOURCES : SOURCES.filter((s) => s.cat === cat)
  return (
    <div style={{ background: '#FFFFFF', color: '#171717' }}>
      <Header variant="transparent" />
      <section style={{ background: 'linear-gradient(180deg,#E9F5FD 0%,#FFFFFF 100%)' }}>
        <div className="mx-auto max-w-[1100px] px-5 py-20 sm:px-7 lg:px-12 lg:py-24">
          <div className="font-mono text-[13px] font-semibold uppercase tracking-[.12em] text-brand">{zh ? 'DATA SOURCES · 我们的数据从哪来' : 'DATA SOURCES · Where our data comes from'}</div>
          <h1 className="mt-4 max-w-[820px] text-[clamp(28px,3.4vw,42px)] font-semibold leading-[1.1] tracking-[-0.03em]">
            {zh ? <>每一条结论，<br />都能指回它的来源。</> : <>Every conclusion<br />points back to its source.</>}
          </h1>
          <p className="mt-5 max-w-[680px] text-[19px] leading-[1.6] text-body-2">
            {zh
              ? '这一页列出 Stayloop 的结果所依赖的每一个外部系统：用来做什么、今天的真实状态。没有签约合作伙伴的 logo 墙——我们没有，也不会编。'
              : 'Every external system a Stayloop result can rest on: what it is used for and its real status today. No wall of partner logos — we have none and will not invent them.'}
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/screening" className="sl-btn-primary !px-6 !py-[13px] !text-[15px]">{zh ? '看筛查怎么用这些来源 →' : 'How screening uses these →'}</Link>
            <Link href="/privacy" className="sl-btn-secondary !px-6 !py-[13px] !text-[15px]">{zh ? '隐私页 · 数据去向' : 'Privacy · where data goes'}</Link>
          </div>
        </div>
      </section>

      <section>
        <div className="mx-auto max-w-[1100px] px-5 py-16 sm:px-7 lg:px-12 lg:py-20">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label={zh ? '分类' : 'Category'}>
            {CATS.map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={cat === c.key}
                onClick={() => setCat(c.key)}
                className={`rounded-full border px-4 py-1.5 text-[13.5px] font-semibold transition ${cat === c.key ? 'border-brand bg-brand text-white' : 'border-line-divider bg-white text-body-2 hover:border-brand'}`}
              >
                {c.label[lang]}
              </button>
            ))}
          </div>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {rows.map((p) => (
              <div key={p.name} className="sl-card flex flex-col p-6">
                <div className="flex items-start justify-between gap-3">
                  <span className="text-[17px] font-bold leading-snug tracking-tight">{p.name}</span>
                  <span className={`flex-none rounded-full px-2.5 py-1 text-[11px] font-bold ${STATUS[p.status].cls}`}>{STATUS[p.status].label[lang]}</span>
                </div>
                <p className="mt-3 text-[14.5px] leading-relaxed text-body-2">{p.use[lang]}</p>
                {p.note && <p className="mt-2 text-[12.5px] leading-relaxed text-body-3">{p.note[lang]}</p>}
                {p.href && (
                  <a href={p.href} target="_blank" rel="noopener noreferrer" className="mt-auto pt-3 text-[12.5px] font-semibold text-brand">
                    {p.href.replace(/^https?:\/\//, '').replace(/\/$/, '')}{'\u00a0'}↗
                  </a>
                )}
              </div>
            ))}
          </div>
          <p className="mt-10 max-w-[760px] text-[13.5px] leading-relaxed text-body-3">
            {zh
              ? 'Stayloop API（房源合规检查、申请人出示的核验结论、发起筛查）三个端点已上线，目前没有外部调用方；有需要请通过'
              : 'The Stayloop API (listing compliance, applicant-presented verification, screening) is live with three endpoints and no external callers yet; reach us via '}
            <Link href="/contact" className="whitespace-nowrap underline">{zh ? '联系页' : 'the contact page'}</Link>
            {zh ? '联系。' : '.'}
          </p>
        </div>
      </section>

      <Footer />
    </div>
  )
}
