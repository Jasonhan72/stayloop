'use client'

import Link from 'next/link'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import { useT } from '@/lib/i18n'

export default function PrivacyPage() {
  const { lang } = useT()
  const zh = lang === 'zh'
  return (
    <>
      <Header />
      <main className="bg-surface">
        <article className="mx-auto max-w-[720px] px-5 py-16 sm:px-7">
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">PRIVACY POLICY</div>
          <h1 className="mt-3 text-[36px] font-extrabold leading-tight tracking-tight sm:text-[44px]">
            {zh ? '我们怎么处理你的数据' : 'How we handle your data'}
          </h1>
          <p className="mt-2 font-mono text-[12px] text-body-3">{zh ? '最后更新 · 2026-12-08' : 'Last updated · 2026-12-08'}</p>

          <Section title={zh ? '1 · 我们收集什么' : '1 · What we collect'}>
            <p>{zh
              ? '身份信息 (姓名 / 邮箱 / 电话 / 证件 hash)、收入凭证、银行直连摘要 (Flinks，只存摘要不存原始流水或网银凭证)、信用 / 法庭记录 (你授权的)、设备 + 使用日志。'
              : 'Identity information (name / email / phone / document hash), proof of income, bank-connection summaries (Flinks — summaries only, never raw transactions or banking credentials), credit and court records (where you authorize them), and device and usage logs.'}</p>
          </Section>
          <Section title={zh ? '2 · 我们怎么用' : '2 · How we use it'}>
            <p>{zh ? (
              <>仅用于 Stayloop 服务交付：护照盖章评分、与房东 / 经纪 / 合作伙伴授权分享、AI 助理记忆。筛查材料、你申请加入时交给 AI 助理读取的材料、你让 AI 助理读取来导入租约或填申请包的文件，以及对话内容，会发送到 AI 模型服务商的接口做分析：默认使用 Anthropic、OpenAI 与 Google（服务器位于美国）；扫描件在常规文字识别失败时，页面图像会发送到阿里云 DashScope 的文字识别接口（服务器位于中国大陆）；你在「模型设置」里自选的模型由对应服务商处理（其中 DeepSeek、Moonshot、智谱、通义千问位于中国大陆）。房东或经纪在 AI 对话里做租客筛查时（只对完成注册并通过核验的房东和经纪账号开放），对话里出现的申请人材料和筛查报告只发送给 Anthropic、OpenAI 或 Google 的对话模型，不跟随账号自选的对话模型；基于这些内容的回复不写入 AI 助理的记忆和画像。公开信息检索（对话里找房时读取的 Realtor.ca、Rentals.ca、Kijiji 公开房源页，法律索引，雇主公开网页）经 Jina AI（德国 / 美国）中转，检索词可能包含申请人或雇主的名称。按各服务商的商业条款，这些数据不用于训练模型。我们 <b>不</b> 把数据卖给任何第三方。</>
            ) : (
              <>Only to deliver the Stayloop service: passport-stamp scoring, authorized sharing with landlords / agents / partners, and AI Agent memory. Screening documents, the material you hand the AI Agent when applying to join, the files you have the AI Agent read to import a lease or fill your application pack, and conversations are sent to AI model providers for analysis: by default Anthropic, OpenAI and Google (servers in the USA); when ordinary text recognition fails on a scanned document, page images are sent to Alibaba Cloud DashScope's OCR service (servers in mainland China); a model you pick yourself under Model settings is handled by that provider (DeepSeek, Moonshot, Zhipu and Qwen are in mainland China). When a landlord or an agent screens an applicant in the AI conversation (open only to landlord and agent accounts that are registered and verified), the applicant's documents and the screening report that appear in the conversation are sent only to Anthropic, OpenAI or Google conversation models, whichever conversation model the account has picked; replies based on them are not written into the AI Agent's memory or profile. Public-record lookups (the public listing pages on Realtor.ca, Rentals.ca and Kijiji read for a home search in the conversation, the legal index, an employer's public web pages) are relayed through Jina AI (Germany / USA), and the search terms may include an applicant's or employer's name. Under each provider's commercial terms that data is not used to train models. We do <b>not</b> sell your data to any third party.</>
            )}</p>
          </Section>
          <Section title={zh ? '3 · 你的控制权' : '3 · Your control'}>
            <p>{zh
              ? '每个字段都可以随时撤销共享。账户删除后,加密原文 30 天内擦除,衍生 hash (用于 fraud 检测) 保留 12 个月。'
              : 'You can revoke sharing of any field at any time. After you delete your account, the encrypted originals are erased within 30 days, while derived hashes (used for fraud detection) are retained for 12 months.'}</p>
            <p className="mt-2">{zh
              ? '银行直连（Flinks）：读完近 90 天的流水、算出摘要后，我们马上请 Flinks 删除这次银行连接，不保留能再次读取你账户的凭据。核验链接里的明细（持有人、余额、入账）保留 90 天，之后只留「已核验 / 未完成」这样的状态；交给房东的筛查报告里的摘要随这份筛查保留，筛查删除时一并删除。'
              : 'Bank connection (Flinks): once the last 90 days of transactions are read and summarised, we ask Flinks to delete that bank connection right away and keep nothing that could read your account again. The details on the verification link (account holder, balances, deposits) are kept for 90 days, after which only a status such as "verified" or "not completed" remains; the summary in the screening report given to the landlord stays with that screening and is deleted with it.'}</p>
            <p className="mt-2">{zh ? (
              <>被房东或经纪筛查过的申请人，可以按安省《消费者报告法》免费索取自己的筛查档案、对任何一条提出争议并要求更正、在档案上设置身份警示：说明见 <Link href="/consumer-rights" className="font-semibold text-brand hover:underline">你的权利</Link>，入口在 <Link href="/my-file" className="font-semibold text-brand hover:underline">我的筛查档案</Link>（用申请时的邮箱）。</>
            ) : (
              <>An applicant screened by a landlord or agent can, under Ontario’s Consumer Reporting Act, get their own screening file free of charge, dispute any item and ask for a correction, and place an identity alert on the file: see <Link href="/consumer-rights" className="font-semibold text-brand hover:underline">your rights</Link>; the entry point is <Link href="/my-file" className="font-semibold text-brand hover:underline">My screening file</Link> (with the email you applied with).</>
            )}</p>
          </Section>
          <Section title={zh ? '3a · 消息与沟通记录' : '3a · Messages and conversation records'}>
            <p>{zh
              ? '平台上的对话（租约、申请、维修工单、房源咨询、经纪委托、联系 Stayloop）只能追加、任何人都删不掉——包括 Stayloop 后台——因为它们可能成为争议证据。每条消息带服务器时间与指纹（哈希链），回复邮件的原始件及其指纹另存。事务结束后记录保留 7 年（覆盖 LTB 一年、小额法庭两年的时效，并与税务记录一致），之后删除。你注销账户时，我们删除你的个人资料，但对话记录保留（对方同样有证据权益），其中你的名字仍按发送时显示。发给没开 App 的一方的邮件经 Stayloop 转发：对方看到的是「你的名字 经 Stayloop」和一个专属回复地址，看不到你的私人邮箱；对方回复邮件时，回复会进同一份记录。'
              : 'Conversations on the platform (tenancies, applications, work orders, listing inquiries, agent engagements, contacting Stayloop) are append-only and nobody can delete them — Stayloop’s back office included — because they may become evidence in a dispute. Each message carries server time and a fingerprint (hash chain); raw email replies and their fingerprints are kept too. Records are kept for 7 years after the matter ends (covering the LTB’s one-year and Small Claims’ two-year limitation periods, and matching tax records), then deleted. If you close your account we delete your profile, but conversation records remain (the other side has the same evidentiary interest), showing your name as it was when sent. Email to a party who is not in the app is relayed by Stayloop: they see “your name via Stayloop” and a private reply address, never your personal email; when they reply by email, the reply joins the same record.'}</p>
          </Section>
          <Section title={zh ? '3c · AI 助理的邮箱' : '3c · Your AI Agent’s mailbox'}>
            <p>{zh
              ? '如果你给 AI 助理开了收信地址，你转发到这个地址的邮件会经 Cloudflare 的邮件路由收下，和其他数据一样存在加拿大：发件人、主题、正文的纯文本、PDF 与图片附件、邮件原件及其指纹。只有你自己读得到，Stayloop 后台读不到。每封邮件保存 30 天后自动删除，附件和原件一起删；你也可以随时删除单封邮件，或关闭邮箱并删除全部邮件。邮件到达后 AI 助理不会自动读取或处理；只有你把某一封交给它时，那封信的内容才会送到模型。这个地址只收信，Stayloop 不会用它发信。转来的邮件不会进入租客筛查。'
              : 'If you give your AI Agent a receiving address, mail you forward to it is accepted through Cloudflare Email Routing and stored in Canada like the rest of your data: the sender, the subject, the body as plain text, PDF and image attachments, and the original message with its fingerprint. Only you can read it; Stayloop’s back office cannot. Each mail is deleted automatically after 30 days, attachments and original included; you can also delete a single mail at any time, or close the mailbox and delete everything. Your AI Agent does not read or act on mail when it arrives; a mail’s content goes to the model only when you hand that mail to it. The address only receives — Stayloop never sends from it. Forwarded mail never enters tenant screening.'}</p>
          </Section>
          <div id="connected-agents" />
          <Section title={zh ? '3d · 连接个人 agent' : '3d · Connecting a personal agent'}>
            <p>{zh
              ? '你可以把自己的个人 agent（Muse 这一类）连到你的 Stayloop 账号。连接是从 agent 那边发起的：你登录 Stayloop，在同意页上点同意，它才连得上。连上以后，它能读到你自己在 Stayloop 里看得到的内容——在管租约、租金记录、报修和维修工单（包括服务商的报价和完工说明）、站内消息（包括对方写给你的话）、等你处理的事、你的房源和申请进度，还有目录里已核验的维修服务商的公开资料（不含邮箱和电话）。你是持牌经纪的话，它还能读到你客户簿里房东客户的姓名和代理协议的起止日期（不含邮箱和电话），用来替你准备代客发布。它读不到申请人交来的材料和筛查报告，不能签字，不能改你的账号。它还能替你做十件事——在你的对话里发消息、报修、把一期租金记为已付、确认对方记的一期租金、给租客发租金快到期的提醒，房东把报修派给目录里已核验的服务商（租客报修时写的说明会原样转给对方，和你自己在 Stayloop 里派单时一样）、批准维修报价、确认维修完工，以及持牌经纪替房东客户发布一套房源（确认单上的两项声明——代理协议现在有效、业主已书面同意刊登——由你本人在确认时作出，我们把它连同你当时的注册资料长期保存）、把自己的一套房源下架或重新上架——每一件都要先由 Stayloop 写出一份确认单（做什么、给谁、全文），你在 agent 那边确认之后才办，办的就是确认单上那一份；确认发生在 agent 那边，Stayloop 不会再问你一遍，办完会通知你。这些确认单和结果我们保存 90 天，让你在「设置」里能看到它替你做过的每一件事；没有确认的确认单一天后删除。它取走的内容由那个 agent 的服务商处理，他们的服务器不归 Stayloop 管，也可能不在加拿大——是否连接由你决定。我们只保存连接本身（是哪个应用、哪天连的）、令牌的指纹（不保存令牌本身），以及一份 30 天的调用记录：它用的是哪一类工具、什么时候。连上的 agent 还可以向你的 AI 助理提问：AI 助理只回答和起草，不替它做任何事；这样的每一问一答我们都保存下来，让你在「设置」里能读到全部，保留 90 天，不并入你自己和 AI 助理的对话，也不会被记成关于你的事。回答这些问题和你自己提问一样要经过我们使用的模型服务商。你可以随时在「设置」里断开，断开后它的下一次请求就会被拒绝；连续 90 天没有用过的连接自动失效。'
              : 'You can connect your own personal agent to your Stayloop account. The connection is started from the agent: you sign in to Stayloop and agree on the consent page before anything is connected. A connected agent can read what you yourself can see on Stayloop — your tenancies, rent records, maintenance requests and the repair work on them (including a contractor’s quote and completion note), messages (including what other people wrote to you), what is waiting on you, your listings and how far your applications have got, and the public details of the verified repair providers in the directory (never an email address or a phone number). If you are a registered agent, it can also read the names of the landlord clients in your client book and the dates of their representation agreements (never an email address or a phone number), so that it can prepare a listing for one of them. It cannot read applicants’ documents or screening reports, cannot sign anything and cannot change your account. It can also do ten things for you — send a message in one of your conversations, file a repair request, record a rent period as paid, confirm a rent period the other party recorded, send your tenant a rent-due reminder; for a landlord, offer a repair to a verified provider in the directory (the description the tenant wrote when filing it is passed on as it is, as when you dispatch it yourself in Stayloop), approve a repair quote and accept finished repair work; and, about listings, publish a home for a landlord client when you are a registered agent (the two statements on the sheet — that the representation agreement is in force and that the owner consented in writing — are made by you when you confirm, and we keep them with your registration as it stood) and take one of your own listings off the market or put it back — each only after Stayloop writes a confirmation sheet (what, to whom, the full text) and you confirm it in the agent; what happens is exactly what the sheet said. The confirmation takes place in the agent, Stayloop does not ask you again, and it tells you afterwards. We keep those sheets and their outcomes for 90 days so that you can see under Settings everything it did for you; a sheet that was never confirmed is deleted after a day. What it reads is handled by that agent’s provider, on servers Stayloop does not control and that may be outside Canada — connecting is your choice. We keep the connection itself (which app, when), a fingerprint of its tokens (never the tokens), and a 30-day log of which kind of tool it used and when. A connected agent can also put questions to your AI Agent, which only answers and drafts and does nothing on the agent’s behalf; every such exchange is kept so that you can read all of it under Settings, for 90 days, apart from your own conversations and never remembered as a fact about you. Answering goes through the model providers we use, as your own questions do. You can disconnect it at any time under Settings, after which its next request is refused; a connection unused for 90 days stops working on its own.'}</p>
          </Section>
          <Section title={zh ? '3b · 房源数据与合规审计' : '3b · Listing data and compliance audits'}>
            <p>{zh
              ? 'Stayloop 上的房源由房东在本站直接发布，不来自 MLS® 系统或房地产协会的数据授权，我们也不会把你的信息提供给这些机构。为了防止房源数据被批量抓取或滥用，我们记录你对服务条款的同意（版本与时间），以及你登录后在房源页面上的搜索与浏览活动；出现数据滥用或违反使用规则的情况时，这些记录连同你的姓名、邮箱与账号可能被我们用于审计或法律目的。我们保存你的姓名、邮箱与登录记录，并在密码失效后至少保留 180 天；使用密码登录的账号每 90 天需要更新一次密码。'
              : 'Listings on Stayloop are published here directly by landlords; they do not come from MLS® systems or a data licence from a real estate association, and we do not give your information to those organisations. To keep listing data from being scraped in bulk or misused, we record your acceptance of the Terms (version and time) and, when you are signed in, your searches and views on listing pages; where listing data is misused or the usage rules are breached, we may use those records together with your name, email and account for auditing or legal purposes. We keep your name, email and sign-in records, and retain them for at least 180 days after a password expires; accounts that sign in with a password update it every 90 days.'}</p>
          </Section>
          <Section title={zh ? '4 · 数据存储' : '4 · Data storage'}>
            <p>{zh
              ? '数据库与文件存储在 Supabase 托管的 AWS ca-central-1（加拿大蒙特利尔）区域，边缘计算在 Cloudflare 全球网络。Veriff / Flinks / Equifax（申请人授权时）调用通过加密 TLS 1.3 + token 隔离。'
              : 'The database and file storage run on Supabase in AWS ca-central-1 (Montreal, Canada); edge compute runs on Cloudflare\'s global network. Calls to Veriff / Flinks / Equifax (with the applicant\'s authorisation) run over encrypted TLS 1.3 with token isolation.'}</p>
          </Section>
          <Section title={zh ? '5 · 联系' : '5 · Contact'}>
            <p>{zh ? (
              <>请通过 <Link href="/contact" className="font-semibold text-brand hover:underline">联系页面</Link> 或 in-app 聊天联系我们；查阅、更正、删除个人信息的请求也可以发邮件到 <a href="mailto:privacy@stayloop.ai" className="font-semibold text-brand hover:underline">privacy@stayloop.ai</a>。我们 30 天内回复。</>
            ) : (
              <>Reach us through our <Link href="/contact" className="font-semibold text-brand hover:underline">contact page</Link> or in-app chat; requests to access, correct or delete your personal information can also go to <a href="mailto:privacy@stayloop.ai" className="font-semibold text-brand hover:underline">privacy@stayloop.ai</a>. We respond within 30 days.</>
            )}</p>
          </Section>
        </article>
      </main>
      <Footer />
    </>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="text-[18px] font-bold tracking-tight">{title}</h2>
      <div className="mt-3 text-[14.5px] leading-relaxed text-body-2">{children}</div>
    </section>
  )
}
