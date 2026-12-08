'use client'


import { useDocTitle } from '@/components/DocTitle'
import { isTestListing, TEST_LISTING_LABEL } from '@/lib/listingVisibility'
import { useState, useRef, useEffect } from 'react'
import { useOnChange } from '@/lib/ui/useOnChange'
import { prepareUploads } from '@/lib/screening/prepareUpload'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import { supabase } from '@/lib/supabase'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/lib/useAuth'
import { RegistrantDisclosureModal, useRegistrantProfile } from '@/components/RegistrantDisclosure'
import { AgentPicker } from '@/components/AgentPicker'
import UseMyPack from '@/components/apply/UseMyPack'
import { toPackEmploymentStatus } from '@/lib/profile/types'
import { listingProvince, listingTitle } from '@/lib/listingDisplay'
import { applyConsentText, provinceName, rulesFor, type ProvinceCode } from '@/lib/provinces'
import { cityOnly } from '@/components/listing/labels'
import { listedByLine, listerWord, parseListedBy, representsLandlordNote } from '@/lib/listings/listedBy'
import type { ApplicationFile, FileKind } from '@/types'

const FILE_KINDS: { kind: FileKind; label: { zh: string; en: string }; hint: { zh: string; en: string } }[] = [
  { kind: 'id',                 label: { zh: '政府证件', en: 'Government ID' },     hint: { zh: '驾照、护照或 PR 卡', en: 'Driver’s licence, passport, or PR card' } },
  { kind: 'paystub',            label: { zh: '近期工资单', en: 'Recent pay stubs' },   hint: { zh: '过去 2-3 个月 (PDF 或图片)', en: 'Last 2–3 months (PDF or image)' } },
  { kind: 'bank_statement',     label: { zh: '银行对账单', en: 'Bank statement' },   hint: { zh: '最新一份，能看到工资到账', en: 'Most recent, showing payroll deposits' } },
  { kind: 'employment_letter',  label: { zh: '在职证明信', en: 'Employment letter' },   hint: { zh: '可选 — 来自雇主', en: 'Optional — from your employer' } },
]
// Quebec (2026-10-02 · Commission d’accès à l’information guidance, lib/provinces quebec.screeningLimits):
// a landlord may look at an ID but not copy, photograph or record it, so a Quebec listing does not
// collect an ID file; pay stubs, employment letters and bank details are volunteered only.
function fileKindsFor(province: ProvinceCode) {
  return province === 'QC' ? FILE_KINDS.filter((k) => k.kind !== 'id') : FILE_KINDS
}
const EMPLOYMENT_OPTIONS = [
  { value: 'Full-time employed', zh: '全职' },
  { value: 'Part-time employed', zh: '兼职' },
  { value: 'Self-employed', zh: '自雇' },
  { value: 'Student', zh: '学生' },
  { value: 'Retired', zh: '退休' },
  { value: 'Other', zh: '其他' },
]
// Same cap as the tenant-files bucket (25 MB since 2026-08-25); the page used to say ten.
const MAX_BYTES = 25 * 1024 * 1024
// attach_application_files refuses a manifest longer than this.
const MAX_FILES = 20

// The insert policy requires a phone (sweep 2026-10-01: the field looked optional,
// and a blank one failed every submission with a generic error).
function phoneLooksValid(v: string): boolean {
  return (v.match(/\d/g) ?? []).length >= 7
}

// 乙 #7 (2026-10-16): files ticked from the applicant's own pack are copied into the
// application by the server (POST /api/profile/attach checks the row is theirs, under an
// hour old and still without files, copies each object under <application_id>/<kind>/…
// and writes the applicant_pack_presented audit event). The manifest it returns has the
// same shape as the files uploaded here, so the page attaches both in one RPC call.
async function attachPackFiles(applicationId: string, fileIds: string[]): Promise<{ ok: true; files: ApplicationFile[] } | { ok: false; error: string }> {
  const { data: { session } } = await supabase.auth.getSession()
  const token = session?.access_token
  if (!token) return { ok: false, error: 'not signed in' }
  try {
    const r = await fetch('/api/profile/attach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ application_id: applicationId, file_ids: fileIds }),
    })
    const j = (await r.json().catch(() => null)) as ApplicationFile[] | { files?: ApplicationFile[]; error?: string } | null
    const list = Array.isArray(j) ? j : j?.files
    if (!r.ok || !Array.isArray(list)) return { ok: false, error: (j && !Array.isArray(j) && j.error) || `HTTP ${r.status}` }
    return { ok: true, files: list }
  } catch (e) {
    return { ok: false, error: (e as Error).message || 'network' }
  }
}


/** The public listing row from /api/listings/[slug]; shaped like a supabase maybeSingle() result. */
type PublicListingRow = { id: string; source: string | null; landlord_id: string | null } & Record<string, unknown>
async function fetchPublicListing(slug: string): Promise<{ data: PublicListingRow | null; error: { message: string } | null }> {
  try {
    const r = await fetch(`/api/listings/${encodeURIComponent(slug)}`)
    if (r.status === 404) return { data: null, error: null }
    if (!r.ok) return { data: null, error: { message: `listing read failed (${r.status})` } }
    const j = (await r.json()) as { listing: PublicListingRow }
    return { data: j.listing || null, error: null }
  } catch (e) {
    return { data: null, error: { message: (e as Error).message } }
  }
}

export default function ApplyPage() {
  const params = useParams<{ slug: string }>()
  const { lang } = useT()
  const zh = lang === 'zh'
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<string | null>(null)
  // Cross-hat rules: a signed-in viewer cannot apply to their own listing
  // (the DB trigger guard_not_own_listing enforces it too); an account that
  // carries an agent profile must disclose its registrant status first
  // (TRESA s.32) — the modal records the disclosure, then the submit continues.
  const auth = useAuth()
  const registrant = useRegistrantProfile()
  const [ownListing, setOwnListing] = useState(false)
  const [disclosure, setDisclosure] = useState<{ listingId: string } | null>(null)
  const disclosedRef = useRef(false)
  // Application row created by a previous (partially failed) attempt — reused on retry.
  // Once it exists the form above the documents is locked: anonymous applicants
  // cannot update the row, so an edit made before the retry would be silently lost.
  const createdAppIdRef = useRef<string | null>(null)
  const [createdAppId, setCreatedAppId] = useState<string | null>(null)
  // Files that already reached the bucket on an earlier attempt (keyed by the picked
  // File) — a retry reuses their manifest entries instead of uploading them again.
  const uploadedRef = useRef(new Map<File, ApplicationFile[]>())
  const submittingRef = useRef(false)
  // A signed-in applicant who already applied to this listing (by their login email).
  const [existingApp, setExistingApp] = useState<{ id: string; created_at: string } | null>(null)
  // The "already applied?" lookup has answered for the signed-in account. The pack fills the form on
  // its own (2026-11-22) only after that: before, a listing the applicant had already applied to was
  // filled in the moment before the lookup returned and the pack box went away, undo link and all.
  const [priorChecked, setPriorChecked] = useState(false)
  // 乙 #7: the applicant's own pack (components/apply/UseMyPack). `packFileIds` are
  // applicant_profile_files ids ticked for this application; the server copies them at
  // submit time and the resulting manifest is kept on a ref so a retry does not copy twice.
  const [packFileIds, setPackFileIds] = useState<string[]>([])
  const packAttachedRef = useRef<ApplicationFile[] | null>(null)
  const [packError, setPackError] = useState<string | null>(null)
  const [pack, setPack] = useState<{ hasProfile: boolean; consented: boolean } | null>(null)
  const [saveAsPack, setSaveAsPack] = useState(false)
  const [packSaved, setPackSaved] = useState<'saved' | 'failed' | null>(null)
  const signedIn = !!auth.user && !(auth.user as { is_anonymous?: boolean }).is_anonymous
  const [files, setFiles] = useState<Record<FileKind, File[]>>({
    id: [],
    paystub: [],
    bank_statement: [],
    employment_letter: [],
    other: [],
  })
  const [form, setForm] = useState({
    first_name: '', last_name: '', email: '', phone: '',
    date_of_birth: '', current_address: '',
    employment_status: 'Full-time employed', employer_name: '',
    job_title: '', monthly_income: '', employment_start_date: '',
    employer_phone: '', employer_email: '',
    prev_landlord_name: '', prev_landlord_phone: '',
    prev_address: '', prev_rent: '', prev_move_in: '', prev_move_out: '',
    reason_for_leaving: '',
    num_occupants: '1', has_pets: 'false', pet_details: '',
    is_smoker: 'false', move_in_date: '', additional_notes: '',
    consent_screening: false, consent_credit_check: false,
  })

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }))
  // Pack values land only in fields that are still empty at the moment of the merge —
  // the component already filtered, this guards against a keystroke in between.
  const fillFromPack = (patch: Record<string, string>) => setForm((f) => {
    const next = { ...f } as Record<string, unknown>
    for (const [k, v] of Object.entries(patch)) {
      const cur = next[k]
      if (cur === '' || cur === null || cur === undefined || (cur === 'false' && v === 'true')) next[k] = v
    }
    return next as typeof f
  })
  // Takes a pack fill back (it runs on its own when the page opens, 2026-11-22): each field returns to
  // what it held before the fill, unless the applicant has changed it since.
  const undoPackFill = (patch: Record<string, string>, prev: Record<string, string>) => setForm((f) => {
    const next = { ...f } as Record<string, unknown>
    for (const [k, v] of Object.entries(patch)) if (next[k] === v) next[k] = prev[k] ?? ''
    return next as typeof f
  })
  // Prefill what the account already knows (SL-T-03) — only empty fields,
  // never overwriting what the applicant typed.
  useEffect(() => {
    const u = auth.user as { email?: string | null; is_anonymous?: boolean; user_metadata?: Record<string, unknown> } | null
    if (!u || u.is_anonymous) return
    const full = String(u.user_metadata?.full_name || u.user_metadata?.name || '').trim()
    const parts = full.split(/\s+/).filter(Boolean)
    setForm((f) => ({
      ...f,
      email: f.email || u.email || '',
      first_name: f.first_name || (parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0] || ''),
      last_name: f.last_name || (parts.length > 1 ? parts[parts.length - 1] : ''),
    }))
  }, [auth.user])

  // Early slug validation on load — same visibility query as the submit path,
  // so an invalid/unpublished listing shows a branded notice instead of a form
  // that can only fail at submit time.
  // 'realtor': a Realtor.ca import has no Stayloop landlord — its landlord_id is
  // the admin who imported it, so an application would go to the importer, not
  // the listing broker (site test 2026-10-02 · D-01). Refused with a pointer to
  // the verified-agent picker.
  const [listingCheck, setListingCheck] = useState<'checking' | 'ok' | 'notfound' | 'realtor'>('checking')
  const [agentPickerOpen, setAgentPickerOpen] = useState(false)
  // What the applicant is applying for (three-role test report 2026-09-24, SL-T-02).
  const [summary, setSummary] = useState<{ address: string; unit: string | null; city: string | null; monthly_rent: number | null; bedrooms: number | null; bathrooms: number | null; images: string[] | null; title: string | null; province: string | null; postal_code: string | null } | null>(null)
  // 代客发布 (2026-12-08): a registered agent listed this home for the landlord. The applicant is told who
  // receives the application and who may check it — by registered name and brokerage — before consenting.
  const listedBy = parseListedBy((summary as { listed_by?: unknown } | null)?.listed_by)
  const who = listerWord(listedBy, zh)
  useEffect(() => {
    if (!params?.slug) return
    let cancelled = false
    ;(async () => {
      // Through /api/listings/[slug] (2026-10-11): the browser no longer reads the listings table.
      const { data: listing, error: qErr } = await fetchPublicListing(params.slug)
      if (!cancelled && listing) setSummary(listing as never)
      if (!cancelled && listing && (listing as { source?: string | null }).source === 'realtor') {
        setListingCheck('realtor')
        return
      }
      if (!cancelled && listing && !auth.loading && auth.user && !(auth.user as { is_anonymous?: boolean }).is_anonymous) {
        const prior = await findExistingApplication((listing as { id: string }).id)
        if (!cancelled) setExistingApp(prior)
      }
      // Answered (or nothing to ask: the listing could not be read — the submit-time check still guards).
      if (!cancelled && !auth.loading && auth.user) setPriorChecked(true)
      if (!cancelled && listing && (listing as { landlord_id?: string | null }).landlord_id && !auth.loading && auth.user) {
        const uid = auth.user.id
        const lid = (listing as { landlord_id: string }).landlord_id
        if (lid === uid) setOwnListing(true)
        else {
          const { data: mine } = await supabase.from('landlords').select('id').or(`id.eq.${uid},auth_id.eq.${uid}`)
          if (!cancelled && (mine || []).some((r: { id: string }) => r.id === lid)) setOwnListing(true)
        }
      }
      if (cancelled) return
      // On a query error, fail open ('ok') — the submit-time check still guards.
      setListingCheck(!qErr && !listing ? 'notfound' : 'ok')
    })()
    return () => { cancelled = true }
  }, [params?.slug, auth.loading, auth.user])

  // Whose rules apply (lib/provinces: postal code > address > stored province > city > ON). Until the
  // listing is read the jurisdiction lines stay empty, so a Quebec listing never flashes Ontario law; a
  // listing that could not be read keeps the Ontario form, as before (the submit-time check still guards).
  const province: ProvinceCode = summary ? listingProvince(summary) : 'ON'
  // The tab title names the listing and follows the language (D-S3-1); set in an effect so the first paint matches the server.
  const titleWhere = summary ? listingTitle(summary.address, summary.unit) : ''
  useDocTitle(zh ? `申请${titleWhere ? ` · ${titleWhere}` : ''} · Stayloop` : `Apply${titleWhere ? ` · ${titleWhere}` : ''} · Stayloop`)
  const provinceKnown = !!summary || listingCheck !== 'checking'
  const isOntario = province === 'ON'
  const quebec = province === 'QC'
  const fileKinds = fileKindsFor(province)
  const collectedKinds = new Set<FileKind>([...fileKinds.map((k) => k.kind), 'other'])
  const ownFileCount = (Object.keys(files) as FileKind[]).filter((k) => collectedKinds.has(k)).reduce((n, k) => n + files[k].length, 0)
  // The federal PIPEDA label only where the province's verified privacy law is PIPEDA (Quebec,
  // British Columbia and Alberta have their own private-sector laws).
  // Not before the listing is read, so a Quebec listing never flashes the federal label either.
  const showPipeda = provinceKnown && (isOntario || /^Personal Information Protection and Electronic Documents Act/.test(rulesFor(province)?.privacyLaw.cite ?? ''))
  useOnChange(quebec, () => {
    if (!quebec) return
    setFiles((prev) => (prev.id.length ? { ...prev, id: [] } : prev))
    // Employment is volunteered only in Quebec: the status starts unanswered instead of pre-filled.
    setForm((f) => (f.employment_status === 'Full-time employed' ? { ...f, employment_status: '' } : f))
  })

  function addFiles(kind: FileKind, fileList: FileList | null) {
    if (!fileList) return
    const incoming = Array.from(fileList)
    for (const f of incoming) {
      if (f.size > MAX_BYTES) {
        setError(zh ? `${f.name} 超过 25 MB。` : `${f.name} is over 25 MB.`)
        return
      }
    }
    setError(null)
    setFiles((prev) => ({ ...prev, [kind]: [...prev[kind], ...incoming] }))
  }
  function removeFile(kind: FileKind, idx: number) {
    setFiles((prev) => ({ ...prev, [kind]: prev[kind].filter((_, i) => i !== idx) }))
  }

  async function findExistingApplication(listingId: string): Promise<{ id: string; created_at: string } | null> {
    // applicant_applications matches the login email to applications.email (no scores in it).
    const { data } = await supabase.from('applicant_applications').select('id, created_at').eq('listing_id', listingId).order('created_at', { ascending: false }).limit(1)
    return ((data ?? [])[0] as { id: string; created_at: string } | undefined) ?? null
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // A ref, not `loading`: two clicks in the same tick must not fork a second application.
    if (submittingRef.current || loading) return
    submittingRef.current = true
    try {
      await submitOnce()
    } catch (err) {
      console.warn('apply submit failed', err)
      setLoading(false)
      setUploadProgress(null)
      setError(zh ? '提交失败，请检查网络后再试。' : 'Submission failed — check your connection and try again.')
    } finally {
      submittingRef.current = false
    }
  }

  async function submitOnce() {
    if (!form.consent_screening) {
      setError(zh ? '请勾选授权同意以继续。' : 'Please check the consent box to continue.')
      return
    }
    if (!createdAppIdRef.current && !phoneLooksValid(form.phone)) {
      setError(zh ? `请填写电话号码（至少 7 位数字）——${who}需要用它联系你，没有电话无法提交。` : `Please enter a phone number (at least 7 digits) — ${who} needs it to reach you, and the application cannot be submitted without one.`)
      return
    }
    const collected = new Set<FileKind>([...fileKindsFor(province).map((k) => k.kind), 'other'])
    // Own uploads + files ticked from the pack count against the same manifest cap.
    const fileCount = (Object.keys(files) as FileKind[]).filter((k) => collected.has(k)).reduce((n, k) => n + files[k].length, 0) + packFileIds.length
    if (fileCount > MAX_FILES) {
      setError(zh ? `最多附 ${MAX_FILES} 个文件（含申请包里勾选的），现在有 ${fileCount} 个，请移除一些。` : `Attach at most ${MAX_FILES} files (including those ticked from your pack) — you have ${fileCount}. Please remove some.`)
      return
    }
    setError(null)
    if (ownListing) {
      setError(zh ? '不能向自己发布的房源提交申请。' : 'You cannot apply to your own listing.')
      return
    }
    setLoading(true)

    const { data: listing } = await fetchPublicListing(params.slug)

    if (!listing) {
      setError(zh ? '找不到对应房源。' : 'Listing not found.')
      setLoading(false)
      return
    }
    if ((listing as { source?: string | null }).source === 'realtor') {
      setListingCheck('realtor')
      setLoading(false)
      return
    }

    // TRESA s.32: a registrant leasing in their own interest discloses first. Ontario law: a listing in
    // another province does not ask for it (2026-10-02 · no Ontario statutes outside Ontario).
    if (isOntario && registrant.loading) {
      setLoading(false)
      setError(zh ? '正在核对你的账号信息，请稍后再提交。' : 'Still checking your account — please submit again in a moment.')
      return
    }
    if (isOntario && registrant.profile && !disclosedRef.current && !createdAppIdRef.current) {
      setLoading(false)
      setDisclosure({ listingId: listing.id })
      return
    }

    // Resume-on-retry: if a previous attempt already created the application
    // row (e.g. an upload failed midway), reuse it instead of inserting a
    // second one — otherwise every retry leaves another orphaned application
    // and can trigger another landlord notification email.
    let inserted: { id: string } | null = createdAppIdRef.current ? { id: createdAppIdRef.current } : null
    // Signed in and already applied to this listing: point to that application
    // instead of creating a second one (sweep 2026-10-01).
    if (!inserted && auth.user && !(auth.user as { is_anonymous?: boolean }).is_anonymous) {
      const prior = await findExistingApplication(listing.id)
      if (prior) {
        setExistingApp(prior)
        setLoading(false)
        setError(zh ? '你已经申请过这套房源（页面上方有入口查看进度），这次没有重复提交。' : 'You have already applied to this listing (see its progress at the top of the page); nothing was submitted twice.')
        return
      }
    }
    if (!inserted) {
      // Review 2026-09-14: anonymous applicants have no SELECT policy on
      // applications and Postgres applies SELECT policies to
      // INSERT … RETURNING, so `.insert().select('id')` was refused as an
      // RLS violation on every submission since 2026-05 (the phantom
      // `full_name` column would have failed it too). Generate the id here
      // and insert without RETURNING.
      const newId = crypto.randomUUID()
      // Blank optional inputs arrive as '' — and '' is not a date. Every
      // submission failed with 22007 "invalid input syntax for type date"
      // because prev_move_in / prev_move_out have no input at all and the
      // other three date fields are optional (review 2026-09-19; the last
      // blocker behind production's 0 applications).
      const cleaned: Record<string, unknown> = { ...form, phone: form.phone.trim() }
      for (const k of Object.keys(cleaned)) if (cleaned[k] === '') cleaned[k] = null
      const { error: insertError } = await supabase
        .from('applications')
        .insert({
          id: newId,
          listing_id: listing.id,
          ...cleaned,
          monthly_income: parseInt(form.monthly_income) || null,
          prev_rent: parseInt(form.prev_rent) || null,
          num_occupants: parseInt(form.num_occupants) || 1,
          has_pets: form.has_pets === 'true',
          is_smoker: form.is_smoker === 'true',
          files: [],
        })
      const created = insertError ? null : { id: newId }
      if (insertError || !created) {
        setLoading(false)
        const msg = insertError?.message || ''
        // The insert policy checks the listing, email, phone, consent and a 30-a-day cap per listing.
        const rls = insertError?.code === '42501' || /row-level security/i.test(msg)
        setError(msg.includes('own_listing')
          ? (zh ? '不能向自己发布的房源提交申请。' : 'You cannot apply to your own listing.')
          : rls
            ? (!phoneLooksValid(form.phone)
              ? (zh ? '请填写电话号码——没有电话无法提交。' : 'Please enter a phone number — the application cannot be submitted without one.')
              : !form.email.trim()
                ? (zh ? '请填写邮箱。' : 'Please enter your email.')
                : (zh ? '提交被拒绝：这套房源可能已下架，或 24 小时内收到的申请已达上限。请稍后再试。' : 'The submission was refused: this listing may have been taken down, or it has reached its limit of applications for the past 24 hours. Please try again later.'))
            : (zh ? '提交失败,请稍后再试。' : 'Submission failed, please try again.'))
        return
      }
      inserted = created
      createdAppIdRef.current = created.id
      setCreatedAppId(created.id)
    }

    // Upload files
    const uploaded: ApplicationFile[] = []
    const allEntries: { kind: FileKind; file: File }[] = []
    ;(Object.keys(files) as FileKind[]).filter((k) => collected.has(k)).forEach((k) =>
      files[k].forEach((f) => allEntries.push({ kind: k, file: f }))
    )

    for (let i = 0; i < allEntries.length; i++) {
      const { kind, file: raw } = allEntries[i]
      const already = uploadedRef.current.get(raw)
      if (already) { uploaded.push(...already); continue }
      setUploadProgress(zh ? `正在上传 ${i + 1} / ${allEntries.length}: ${raw.name}` : `Uploading ${i + 1} / ${allEntries.length}: ${raw.name}`)
      // Same preparation as the screening upload: big photos are downscaled
      // before they go to the bucket (and later to the models), one at a time
      // so the kind stays attached to its file.
      const prep = await prepareUploads([raw])
      if (!prep.accepted.length && prep.rejected[0]) {
        setLoading(false)
        setUploadProgress(null)
        setError(zh ? `${raw.name} 无法处理到 25 MB 以内（PDF 不重编码），请换一份。` : `${raw.name} cannot be brought under 25 MB (PDFs are not re-encoded) — please use a smaller file.`)
        return
      }
      // Every prepared file is uploaded — an oversize PDF comes back as one image per page (review 2026-09-25: only the first was kept).
      const outFiles = prep.accepted.length ? prep.accepted.map((a) => a.file) : [raw]
      const forThis: ApplicationFile[] = []
      for (const [n, file] of outFiles.entries()) {
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
        const path = `${inserted.id}/${kind}/${Date.now()}_${n}_${safeName}`
        const { error: upErr } = await supabase.storage
          .from('tenant-files')
          .upload(path, file, { contentType: file.type, upsert: false })
        if (upErr) {
          setLoading(false)
          setUploadProgress(null)
          setError(zh ? `${file.name} 上传失败: ${upErr.message}` : `${file.name} upload failed: ${upErr.message}`)
          return
        }
        forThis.push({
          kind,
          type: kind,
          path,
          name: file.name,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          uploaded_at: new Date().toISOString(),
        })
      }
      uploadedRef.current.set(raw, forThis)
      uploaded.push(...forThis)
    }

    // 乙 #7: then the files ticked from the applicant's pack. The server copies them and
    // returns their manifest entries; they are attached together with the files uploaded
    // above. If the copy fails the error is shown and the rest still goes through — the
    // applicant can add the pack files in the application conversation afterwards.
    if (packFileIds.length && !packAttachedRef.current && signedIn) {
      setUploadProgress(zh ? '正在从申请包复制文件…' : 'Copying files from your pack…')
      const r = await attachPackFiles(inserted.id, packFileIds)
      if (r.ok) { packAttachedRef.current = r.files; setPackError(null) }
      else setPackError(zh ? `申请包里勾选的文件没有附上（${r.error}）。其余文件已照常提交；可以在申请对话里补传。` : `The files ticked from your pack were not attached (${r.error}). Everything else was submitted; you can add them in the application conversation.`)
    }
    if (packAttachedRef.current) uploaded.push(...packAttachedRef.current)

    if (uploaded.length > MAX_FILES) {
      setLoading(false)
      setUploadProgress(null)
      setError(zh ? `大文件拆成页面后一共 ${uploaded.length} 个，超过 ${MAX_FILES} 个的上限，请移除一些再提交。` : `Large files split into ${uploaded.length} pages in total, over the limit of ${MAX_FILES} — please remove some and submit again.`)
      return
    }

    if (uploaded.length > 0) {
      // Anonymous applicants have no UPDATE policy on applications (the
      // direct update matched zero rows and the documents were orphaned —
      // review 2026-09-14). A SECURITY DEFINER RPC attaches the manifest
      // to a fresh, still-empty row only.
      const { data: attached, error: attachErr } = await supabase.rpc('attach_application_files', { p_application_id: inserted.id, p_files: uploaded })
      // The RPC returns false (no error) when the row is older than an hour,
      // already has files, or the manifest is too long (review 2026-09-17).
      if (attachErr || attached !== true) {
        setLoading(false)
        setError(zh ? '文件已上传，但未能附加到申请，请重试提交。' : 'Files uploaded but could not be attached to the application — please submit again.')
        return
      }
    }

    // 乙 #7: "save this application as my pack" — form fields only (the files uploaded
    // here are not copied: pack files get their fingerprint from the pack route). Consent
    // is not written: the applicant gives it on the pack page. Failure is reported, not fatal.
    if (saveAsPack && signedIn && auth.user && pack && !pack.hasProfile) {
      const ok = await saveFormAsPack(auth.user.id)
      setPackSaved(ok ? 'saved' : 'failed')
    }

    // Notify landlord (fire-and-forget)
    try {
      await fetch('/api/notify-landlord', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ application_id: inserted.id }),
      })
    } catch (err) {
      console.warn('notify-landlord failed', err)
    }

    setUploadProgress(null)
    setLoading(false)
    setSubmitted(true)
  }

  // Maps the flat form back to the applicant_profiles / applicant_profile_history columns
  // (design/applicant-pack-contract-2026-10.md). Empty strings become NULL (date columns).
  async function saveFormAsPack(uid: string): Promise<boolean> {
    const d = (v: string) => (v && v.trim() ? v.trim() : null)
    const n = (v: string) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : null }
    const { error: pErr } = await supabase.from('applicant_profiles').upsert({
      auth_id: uid,
      first_name: d(form.first_name), last_name: d(form.last_name), phone: d(form.phone), current_address: d(form.current_address),
      date_of_birth: d(form.date_of_birth),
      employment_status: toPackEmploymentStatus(form.employment_status), employer_name: d(form.employer_name), job_title: d(form.job_title),
      employment_start_date: d(form.employment_start_date), monthly_income: n(form.monthly_income),
      employer_phone: d(form.employer_phone), employer_email: d(form.employer_email),
      num_occupants: n(form.num_occupants) ?? 1, has_pets: form.has_pets === 'true', pet_details: d(form.pet_details),
      is_smoker: form.is_smoker === 'true', additional_notes: d(form.additional_notes),
    }, { onConflict: 'auth_id' })
    if (pErr) { console.warn('save as pack failed', pErr); return false }
    const hist = {
      prev_address: d(form.prev_address), prev_landlord_name: d(form.prev_landlord_name), prev_landlord_phone: d(form.prev_landlord_phone),
      prev_rent: n(form.prev_rent), prev_move_in: d(form.prev_move_in), prev_move_out: d(form.prev_move_out), reason_for_leaving: d(form.reason_for_leaving),
    }
    if (Object.values(hist).some((v) => v !== null)) {
      const { error: hErr } = await supabase.from('applicant_profile_history').insert({ auth_id: uid, position: 0, ...hist })
      if (hErr) { console.warn('save pack history failed', hErr); return false }
    }
    return true
  }

  if (listingCheck === 'notfound') {
    return (
      <>
        <Header />
        <main className="bg-surface">
          <div className="mx-auto flex min-h-[60vh] max-w-md items-center justify-center px-4 py-12">
            <div className="sl-card p-10 text-center">
              <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
                404
              </div>
              <h2 className="mt-3 text-[24px] font-bold tracking-tight">
                {zh ? '找不到对应房源' : 'Listing not found'}
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-body-2">
                {zh
                  ? '该房源可能已下架、未通过审核，或链接有误。'
                  : 'This listing may have been taken down, is not yet verified, or the link is incorrect.'}
              </p>
              <Link href="/listings" className="sl-btn-primary mt-6 inline-flex">
                {zh ? '浏览房源' : 'Browse listings'}
              </Link>
            </div>
          </div>
        </main>
        <Footer />
      </>
    )
  }

  if (listingCheck === 'realtor') {
    const where = summary ? listingTitle(summary.address, summary.unit) : ''
    return (
      <>
        <Header />
        <main className="bg-surface">
          <div className="mx-auto flex min-h-[60vh] max-w-md items-center justify-center px-4 py-12">
            <div className="sl-card p-10 text-center" data-testid="apply-realtor-refused">
              <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">REALTOR.CA</div>
              <h1 className="mt-3 text-[24px] font-bold tracking-tight">
                {zh ? '这套房源不能在 Stayloop 申请' : 'You can’t apply for this listing on Stayloop'}
              </h1>
              <p className="mt-2 text-[14px] leading-relaxed text-body-2">
                {zh
                  ? `${where ? `${where} ` : ''}来自 Realtor.ca，由挂牌经纪负责，不由 Stayloop 上的房东管理，申请不会送到房东手里。请从 Stayloop 认证（RECO 注册已核）的经纪中自选一位，由 TA 帮你约看和递交申请。Stayloop 不参与交易、不收费。`
                  : `${where ? `${where} ` : 'This listing '}comes from Realtor.ca and is handled by the listing brokerage, not by a landlord on Stayloop, so an application here would not reach the landlord. Pick a Stayloop-verified (RECO-checked) agent to arrange a viewing and submit your application. Stayloop takes no part in the trade and charges nothing.`}
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => setAgentPickerOpen(true)} className="sl-btn-primary inline-flex">
                  {zh ? '找认证经纪' : 'Find a verified agent'}
                </button>
                <Link href={`/listings/${params.slug}`} className="sl-btn-secondary inline-flex">
                  {zh ? '回到房源' : 'Back to the listing'}
                </Link>
              </div>
            </div>
          </div>
        </main>
        <Footer />
        {agentPickerOpen && (
          <AgentPicker zh={zh} listingAddress={where} onClose={() => setAgentPickerOpen(false)} excludeAuthIds={[auth.user?.id]} />
        )}
      </>
    )
  }

  if (submitted) {
    return (
      <>
        <Header />
        <main className="bg-surface">
          <div className="mx-auto flex min-h-[60vh] max-w-md items-center justify-center px-4 py-12">
            <div className="sl-card p-10 text-center">
              <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-brand/15 text-[28px] text-brand">
                ✓
              </span>
              <h2 className="mt-5 text-[24px] font-bold tracking-tight">{zh ? '申请已提交' : 'Application submitted'}</h2>
              <p className="mt-2 text-[14px] leading-relaxed text-body-2">
                {listedBy
                  ? (zh
                      ? '挂牌经纪会代表房东审阅你的申请并联系你，是否出租由房东决定。我们也会通过你的 AI 助理通知你进度。'
                      : 'The listing agent will review your application for the landlord and reach out; the landlord decides. Your AI Agent will also keep you posted on progress.')
                  : zh
                  ? '房东会尽快审阅你的申请并联系你。我们也会通过你的 AI 助理通知你进度。'
                  : 'The landlord will review your application and reach out soon. Your AI Agent will also keep you posted on progress.'}
              </p>
              {packSaved && (
                <p data-testid="apply-pack-saved" className="mt-3 text-[12.5px] leading-relaxed text-body-2">
                  {packSaved === 'saved'
                    ? (zh ? '这份申请的资料已存成你的申请包。文件可在申请包页另外上传。' : 'The details from this application are now your application pack. Files can be added on the pack page.')
                    : (zh ? '申请已提交，但资料没能存成申请包；可以稍后在申请包页填写。' : 'The application went through, but the details could not be saved as your pack; you can fill it in on the pack page later.')}{' '}
                  <Link href="/tenant/passport" className="font-semibold text-brand underline underline-offset-2">{zh ? '打开申请包 →' : 'Open my pack →'}</Link>
                </p>
              )}
              {packError && (
                <p data-testid="apply-pack-error" className="mt-3 text-[12.5px] leading-relaxed text-amber-800">{packError}</p>
              )}
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {createdAppId && auth.user && auth.user.email && auth.user.email.toLowerCase() === form.email.trim().toLowerCase() && (
                  <Link href={`/tenant/applications/${createdAppId}`} className="sl-btn-primary inline-flex">
                    {zh ? '查看申请进度 →' : 'See its progress →'}
                  </Link>
                )}
                <Link href="/listings" className="sl-btn-secondary inline-flex">
                  {zh ? '继续浏览房源' : 'Keep browsing listings'}
                </Link>
              </div>
            </div>
          </div>
        </main>
        <Footer />
      </>
    )
  }

  return (
    <>
      <Header />
      {disclosure && registrant.profile && (
        <RegistrantDisclosureModal
          profile={registrant.profile}
          context="application"
          listingId={disclosure.listingId}
          zh={zh}
          onDone={() => {
            disclosedRef.current = true
            setDisclosure(null)
            void handleSubmit({ preventDefault() {} } as unknown as React.FormEvent)
          }}
          onCancel={() => setDisclosure(null)}
        />
      )}
      <main className="bg-surface">
        <div className="mx-auto max-w-3xl px-5 py-12 sm:px-7">
          {ownListing && (
            <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] leading-relaxed text-amber-900">
              {zh ? '这是你自己发布的房源，不能向它提交申请。' : 'This is your own listing — you cannot apply to it.'}{' '}
              <Link href="/dashboard" className="font-semibold underline">{zh ? '去房东工作台' : 'Open the landlord workspace'}</Link>
            </div>
          )}
          <div className="text-center">
            <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
              {/* One language per page (2026-10-02): the Chinese UI gets a Chinese eyebrow; PIPEDA is a statute's name. */}
              {zh ? (showPipeda ? '租房申请 · 加密存储 · PIPEDA' : '租房申请 · 加密存储') : showPipeda ? 'RENTAL APPLICATION · ENCRYPTED · PIPEDA' : 'RENTAL APPLICATION · ENCRYPTED'}
            </div>
            <h1 className="mt-3 text-[32px] font-extrabold tracking-tight sm:text-[40px]">
              {zh ? '提交申请' : 'Submit application'}
            </h1>
            {isTestListing(summary as { is_test?: boolean | null; title?: string | null; address?: string | null } | null) && (
              <div className="mx-auto mt-3 max-w-[560px] rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] font-semibold text-amber-800" data-testid="test-listing-badge">
                {zh ? `${TEST_LISTING_LABEL.zh}：这套房源只用于演示，提交的申请不会促成真实租赁。` : `${TEST_LISTING_LABEL.en}: this listing is for demonstration only; an application here will not lead to a real tenancy.`}
              </div>
            )}
            <p className="mt-2 text-[14px] leading-relaxed text-body-2">
              {!provinceKnown
                ? (zh ? '所有字段都加密存储 · 房东只看到你授权的内容' : 'Every field is encrypted · landlords only see what you authorize')
                : isOntario && listedBy
                // A represented home: the listing agent is the one who reads it.
                ? (zh
                    ? '所有字段都加密存储 · 挂牌经纪和房东只看到你授权的内容 · Toronto / Ontario 合规'
                    : 'Every field is encrypted · the listing agent and the landlord only see what you authorize · Toronto / Ontario compliant')
                : isOntario
                ? (zh
                    ? '所有字段都加密存储 · 房东只看到你授权的内容 · Toronto / Ontario 合规'
                    : 'Every field is encrypted · landlords only see what you authorize · Toronto / Ontario compliant')
                // Outside Ontario: where the listing is, with no compliance claim.
                : [zh ? '所有字段都加密存储 · 房东只看到你授权的内容' : 'Every field is encrypted · landlords only see what you authorize', cityOnly(summary?.city), provinceName(province, zh)].filter(Boolean).join(' · ')}
            </p>
          </div>

          {summary && (
            <div data-testid="apply-listing-summary" className="mt-8 flex items-center gap-4 rounded-2xl border border-line-divider bg-white p-3 sm:p-4">
              {summary.images?.[0]
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={summary.images[0]} alt="" className="h-16 w-20 flex-none rounded-lg object-cover sm:h-20 sm:w-28" />
                : <div className="h-16 w-20 flex-none rounded-lg bg-surface-chip sm:h-20 sm:w-28" />}
              <div className="min-w-0">
                <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrow text-body-3">{zh ? '你在申请' : 'Applying for'}</div>
                <div className="truncate text-[15px] font-bold">{summary.address}{summary.unit ? ` #${summary.unit}` : ''}{summary.city && !summary.address.toLowerCase().includes(cityOnly(summary.city).toLowerCase()) ? ` · ${cityOnly(summary.city)}` : ''}</div>
                <div className="text-[13px] text-body-2">{summary.monthly_rent != null ? `$${Number(summary.monthly_rent).toLocaleString('en-CA')}/${zh ? '月' : 'mo'}` : ''}{summary.bedrooms != null ? ` · ${summary.bedrooms} ${zh ? '卧' : 'bd'}` : ''}{summary.bathrooms != null ? ` · ${Number(summary.bathrooms)} ${zh ? '卫' : 'ba'}` : ''}</div>
              </div>
            </div>
          )}

          {listedBy && (
            <div data-testid="apply-represented-note" className="mt-3 rounded-xl border border-line-divider bg-white px-4 py-3 text-[13px] leading-relaxed text-body-2">
              {representsLandlordNote(listedBy, zh)}
            </div>
          )}

          {existingApp && (
            <div data-testid="apply-existing" className="mt-6 rounded-xl border border-brand/30 bg-[#EAF6FD] px-4 py-3 text-[13px] leading-relaxed text-ink">
              {zh ? `你已经在 ${existingApp.created_at.slice(0, 10)} 申请过这套房源。` : `You already applied to this listing on ${existingApp.created_at.slice(0, 10)}.`}{' '}
              <Link href={`/tenant/applications/${existingApp.id}`} className="font-semibold text-brand underline underline-offset-2">{zh ? '查看申请进度 →' : 'See its progress →'}</Link>
              <div className="mt-1 text-[12px] text-body-2">{zh ? `要补充材料或说明，请在那份申请的对话里告诉${who}，不用再交一份。` : 'To add documents or context, use that application’s conversation — no need to apply again.'}</div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-5">
            {createdAppId && (
              <div data-testid="apply-locked" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] leading-relaxed text-amber-900">
                {zh
                  ? '你的申请已经建立，上面填写的资料已随第一次提交保存，现在不能再改。只需处理下面的文件后再点一次提交；已经传上去的文件不会重复上传。资料如有错误，提交后在申请对话里告诉房东。'
                  : 'Your application already exists: the details above were saved with your first submit and can no longer be changed. Just sort out the files below and submit again — files already uploaded are not sent twice. If a detail is wrong, tell the landlord in the application conversation after submitting.'}
              </div>
            )}
            {/* D-S3-2: submit is disabled for an already-applied listing, so ticking pack files has no exit. */}
            {signedIn && auth.user && !(existingApp && !createdAppId) && (
              <UseMyPack
                zh={zh}
                uid={auth.user.id}
                form={form}
                onFill={fillFromPack}
                onUndoFill={undoPackFill}
                autoFill={priorChecked}
                allowedKinds={fileKinds.map((k) => k.kind)}
                selected={packFileIds}
                onSelect={setPackFileIds}
                ownCount={ownFileCount}
                maxFiles={MAX_FILES}
                locked={!!createdAppId}
                onLoaded={setPack}
              />
            )}
            <fieldset disabled={!!createdAppId} className="m-0 min-w-0 space-y-5 border-0 p-0">
            <Section tag="01" title={zh ? '个人信息' : 'Personal info'}>
              <Grid>
                <Field label={zh ? '名 *' : 'First name *'}><Input required value={form.first_name} onChange={(e: any) => set('first_name', e.target.value)} /></Field>
                <Field label={zh ? '姓 *' : 'Last name *'}><Input required value={form.last_name} onChange={(e: any) => set('last_name', e.target.value)} /></Field>
                <Field label={zh ? '邮箱 *' : 'Email *'}><Input required type="email" value={form.email} onChange={(e: any) => set('email', e.target.value)} /></Field>
                <Field label={zh ? '电话 *' : 'Phone *'}><Input required type="tel" autoComplete="tel" value={form.phone} onChange={(e: any) => set('phone', e.target.value)} /></Field>
                <Field label={quebec ? (zh ? '出生日期（仅用于你同意的信用查询）' : 'Date of birth (only for a credit check you consent to)') : zh ? '出生日期' : 'Date of birth'}><Input type="date" value={form.date_of_birth} onChange={(e: any) => set('date_of_birth', e.target.value)} /></Field>
              </Grid>
              <div className="mt-4">
                <Field label={zh ? '现住地址' : 'Current address'}>
                  <Input value={form.current_address} onChange={(e: any) => set('current_address', e.target.value)} />
                </Field>
              </div>
            </Section>

            <Section tag="02" title={zh ? '工作 + 收入' : 'Employment + income'}>
              <Grid>
                <Field label={zh ? '状态' : 'Status'}>
                  <Select
                    value={form.employment_status}
                    onChange={(e: any) => set('employment_status', e.target.value)}
                    // Stored values stay English; the label follows the UI language (one language per page).
                    options={[...(quebec ? [{ value: '', label: zh ? '不提供' : 'Prefer not to say' }] : []), ...EMPLOYMENT_OPTIONS.map((o) => ({ value: o.value, label: zh ? o.zh : o.value }))]}
                  />
                </Field>
                {/* Quebec: employer and salary are not required and may only be volunteered (CAI guidance). */}
                <Field label={quebec ? (zh ? '雇主（可选）' : 'Employer (optional)') : zh ? '雇主 *' : 'Employer *'}><Input required={!quebec} value={form.employer_name} onChange={(e: any) => set('employer_name', e.target.value)} /></Field>
                <Field label={zh ? '职位' : 'Job title'}><Input value={form.job_title} onChange={(e: any) => set('job_title', e.target.value)} /></Field>
                <Field label={quebec ? (zh ? '月毛收入（加元，可选）' : 'Gross monthly income (CAD, optional)') : zh ? '月毛收入 (CAD) *' : 'Gross monthly income (CAD) *'}><Input required={!quebec} type="number" value={form.monthly_income} onChange={(e: any) => set('monthly_income', e.target.value)} /></Field>
                <Field label={zh ? '入职日期' : 'Start date'}><Input type="date" value={form.employment_start_date} onChange={(e: any) => set('employment_start_date', e.target.value)} /></Field>
                <Field label={zh ? '雇主电话' : 'Employer phone'}><Input type="tel" value={form.employer_phone} onChange={(e: any) => set('employer_phone', e.target.value)} /></Field>
              </Grid>
            </Section>

            <Section tag="03" title={zh ? '租房历史' : 'Rental history'}>
              <Grid>
                <Field label={zh ? '上家房东' : 'Previous landlord'}><Input value={form.prev_landlord_name} onChange={(e: any) => set('prev_landlord_name', e.target.value)} /></Field>
                <Field label={zh ? '上家电话' : 'Previous landlord phone'}><Input type="tel" value={form.prev_landlord_phone} onChange={(e: any) => set('prev_landlord_phone', e.target.value)} /></Field>
                <Field label={zh ? '上家月租 $' : 'Previous rent $'}><Input type="number" value={form.prev_rent} onChange={(e: any) => set('prev_rent', e.target.value)} /></Field>
                <Field label={zh ? '离开原因' : 'Reason for leaving'}><Input value={form.reason_for_leaving} onChange={(e: any) => set('reason_for_leaving', e.target.value)} /></Field>
              </Grid>
              <div className="mt-4">
                <Field label={zh ? '上家地址' : 'Previous address'}><Input value={form.prev_address} onChange={(e: any) => set('prev_address', e.target.value)} /></Field>
              </div>
            </Section>

            <Section tag="04" title={zh ? '家庭' : 'Household'}>
              <Grid cols="grid-cols-2 sm:grid-cols-3">
                <Field label={zh ? '入住人数' : 'Occupants'}><Input type="number" min="1" value={form.num_occupants} onChange={(e: any) => set('num_occupants', e.target.value)} /></Field>
                <Field label={zh ? '是否养宠物?' : 'Any pets?'}><Select value={form.has_pets} onChange={(e: any) => set('has_pets', e.target.value)} options={[{ value: 'false', label: zh ? '否' : 'No' }, { value: 'true', label: zh ? '是' : 'Yes' }]} /></Field>
                <Field label={zh ? '是否吸烟?' : 'Smoker?'}><Select value={form.is_smoker} onChange={(e: any) => set('is_smoker', e.target.value)} options={[{ value: 'false', label: zh ? '否' : 'No' }, { value: 'true', label: zh ? '是' : 'Yes' }]} /></Field>
                <Field label={zh ? '期望入住' : 'Desired move-in'}><Input type="date" value={form.move_in_date} onChange={(e: any) => set('move_in_date', e.target.value)} /></Field>
              </Grid>
            </Section>

            </fieldset>

            <Section tag="05" title={quebec ? (zh ? '证明文件（可选）' : 'Supporting documents (optional)') : zh ? '证明文件 (建议上传)' : 'Supporting documents (recommended)'}>
              <p className="mb-4 text-[12.5px] leading-relaxed text-body-2" data-testid={quebec ? 'apply-quebec-limits' : undefined}>
                {quebec
                  ? (zh
                      ? '这些文件都是可选的，只在你愿意时提供。房东可以查看你的身份证件，但不能复印、拍照或记录证件信息，所以这里不收证件文件（魁北克信息查阅委员会（CAI）指引）。PDF / JPG / PNG · 单个最大 25 MB（大照片会自动压缩）。'
                      : 'These documents are optional — provide them only if you want to. A landlord may look at your ID but may not copy, photograph or record its details, so no ID file is collected here (Commission d’accès à l’information (CAI) guidance). PDF / JPG / PNG · 25 MB max each (large photos are compressed automatically).')
                  : listedBy
                  ? (zh
                      ? '上传文件可让挂牌经纪用 AI 即时核验你的资料。没有附材料的申请无法筛查；提交后也可以在申请对话里补传。PDF / JPG / PNG · 单个最大 25 MB（大照片会自动压缩）。'
                      : 'Uploading documents lets the listing agent verify your details instantly with AI. An application without documents cannot be screened; you can also add them in the application conversation after submitting. PDF / JPG / PNG · 25 MB max each (large photos are compressed automatically).')
                  : zh
                  ? '上传文件可让房东用 AI 即时核验你的资料。没有附材料的申请，房东无法筛查；提交后也可以在申请对话里补传。PDF / JPG / PNG · 单个最大 25 MB（大照片会自动压缩）。'
                  : 'Uploading documents lets the landlord verify your details instantly with AI. An application without documents cannot be screened; you can also add them in the application conversation after submitting. PDF / JPG / PNG · 25 MB max each (large photos are compressed automatically).'}
              </p>
              <div className="space-y-3">
                {fileKinds.map(({ kind, label, hint }) => (
                  <div key={kind} className="rounded-xl border border-line-divider bg-white p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-[14px] font-bold">{label[lang]}</div>
                        <div className="font-mono text-[10.5px] text-body-3">{hint[lang]}</div>
                      </div>
                      <label className="cursor-pointer rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-brand hover:bg-brand/10">
                        {zh ? '+ 添加' : '+ Add'}
                        <input
                          type="file"
                          multiple
                          accept="application/pdf,image/png,image/jpeg,image/webp"
                          onChange={(e) => {
                            addFiles(kind, e.target.files)
                            e.target.value = ''
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                    {files[kind].length > 0 && (
                      <ul className="mt-3 space-y-1">
                        {files[kind].map((f, i) => (
                          <li
                            key={i}
                            className="flex items-center justify-between rounded-md bg-surface-chip px-2 py-1 font-mono text-[12px]"
                          >
                            <span className="truncate pr-2">
                              {f.name}{' '}
                              <span className="text-body-3">· {(f.size / 1024).toFixed(0)} KB</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => removeFile(kind, i)}
                              className="text-danger hover:underline"
                            >
                              {zh ? '移除' : 'Remove'}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </Section>

            <fieldset disabled={!!createdAppId} className="m-0 min-w-0 border-0 p-0">
            <div className="rounded-2xl border border-warning/40 bg-warning/5 p-5 sm:p-6">
              <div className="font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-warning">
                {zh ? (showPipeda ? '授权 · PIPEDA' : '授权') : showPipeda ? 'CONSENT · PIPEDA' : 'CONSENT'}
              </div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-body-2" data-province={provinceKnown ? province : undefined}>
                {!provinceKnown
                  ? null
                  : !isOntario
                  // The province's own wording (lib/provinces applyConsentText): its human-rights law, public records
                  // without Ontario courts, and for Quebec the CAI limits on what an application may ask for.
                  ? applyConsentText(province, zh ? 'zh' : 'en', { credit: 'if_checked', retentionDays: 90 })
                  : listedBy
                  // A represented listing (Ontario only): the agent receives and checks the application for the landlord, so the authorization names them.
                  ? (zh
                      ? `提交即代表你授权房东、代表房东的挂牌经纪（${listedByLine(listedBy, true)}）和 Stayloop 核实信息、联系上家、查询 Ontario 公开法庭记录，以及（如勾选）拉取你的信用报告。数据保留 90 天后销毁，遵守《安大略省人权法典》。`
                      : `By submitting, you authorize the landlord, the listing agent acting for the landlord (${listedByLine(listedBy, false)}) and Stayloop to verify your information, contact prior landlords, search Ontario public court records, and (if checked) pull your credit report. Data is deleted after 90 days, in compliance with the Ontario Human Rights Code.`)
                  : zh
                  ? '提交即代表你授权房东和 Stayloop 核实信息、联系上家、查询 Ontario 公开法庭记录，以及（如勾选）拉取你的信用报告。数据保留 90 天后销毁，遵守《安大略省人权法典》。'
                  : 'By submitting, you authorize the landlord and Stayloop to verify your information, contact prior landlords, search Ontario public court records, and (if checked) pull your credit report. Data is deleted after 90 days, in compliance with the Ontario Human Rights Code.'}
              </p>
              <label className="mt-4 flex cursor-pointer items-start gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={form.consent_screening}
                  onChange={(e) => set('consent_screening', e.target.checked)}
                  className="mt-[3px] h-4 w-4 accent-brand"
                />
                <span>{zh ? '我同意上述授权并确认所有信息真实准确。 *' : 'I agree to the authorization above and confirm all information is true and accurate. *'}</span>
              </label>
              <label className="mt-2 flex cursor-pointer items-start gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={form.consent_credit_check}
                  onChange={(e) => set('consent_credit_check', e.target.checked)}
                  className="mt-[3px] h-4 w-4 accent-brand"
                />
                <span>{listedBy ? (zh ? '我同意房东或代表房东的挂牌经纪对我进行信用查询。' : 'I consent to the landlord, or the listing agent acting for the landlord, running a credit check.') : zh ? '我同意房东对我进行信用查询。' : 'I consent to the landlord running a credit check.'}</span>
              </label>
            </div>
            </fieldset>

            {signedIn && pack && !pack.hasProfile && !createdAppId && (
              <label data-testid="apply-save-as-pack" className="flex cursor-pointer items-start gap-2 rounded-xl border border-line-divider bg-white px-4 py-3 text-[13px]">
                <input type="checkbox" checked={saveAsPack} onChange={(e) => setSaveAsPack(e.target.checked)} className="mt-[3px] h-4 w-4 accent-brand" />
                <span>
                  <span className="font-semibold">{zh ? '把这份申请存成我的申请包' : 'Save this application as my application pack'}</span>
                  <span className="mt-0.5 block text-[12px] leading-relaxed text-body-2">
                    {zh ? '下次申请一键填入，随时可改可删。这里上传的文件不会复制进包，文件可在申请包页另外上传。' : 'Next time, fill an application with one tap; edit or delete it any time. Files uploaded here are not copied into the pack — add files on the pack page.'}
                  </span>
                </span>
              </label>
            )}
            {error && (
              <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-[13px] text-danger">
                {error}
              </div>
            )}
            {packError && !submitted && (
              <div data-testid="apply-pack-error" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
                {packError}
              </div>
            )}
            {uploadProgress && (
              <div className="rounded-lg border border-info/30 bg-info/10 px-4 py-3 font-mono text-[12px] text-info">
                {uploadProgress}
              </div>
            )}

            <button type="submit" disabled={loading || (!!existingApp && !createdAppId)} className="sl-btn-primary w-full !py-[16px] !text-[15px] disabled:opacity-60">
              {loading ? (uploadProgress ? (zh ? '上传中…' : 'Uploading…') : (zh ? '提交中…' : 'Submitting…')) : (zh ? '提交申请 →' : 'Submit application →')}
            </button>
          </form>
        </div>
      </main>
      <Footer />
    </>
  )
}

function Section({ tag, title, children }: { tag: string; title: string; children: React.ReactNode }) {
  return (
    <section className="sl-card p-5 sm:p-7">
      <div className="mb-5 flex items-center gap-3">
        <span className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">
          {tag}
        </span>
        <h2 className="text-[18px] font-bold tracking-tight">{title}</h2>
      </div>
      {children}
    </section>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="sl-eyebrow">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  )
}

function Grid({ children, cols = 'grid-cols-1 sm:grid-cols-2' }: { children: React.ReactNode; cols?: string }) {
  return <div className={`grid gap-4 ${cols}`}>{children}</div>
}

function Input(props: any) {
  return <input {...props} className="sl-input" style={{ fontSize: 16 }} />
}

function Select({ value, onChange, options }: any) {
  // Options are strings or { value, label } — a boolean never reaches the screen as
  // "true / false" (external review 2026-09-26).
  return (
    <select value={value} onChange={onChange} className="sl-input" style={{ fontSize: 16 }}>
      {options.map((o: string | { value: string; label: string }) => (
        <option key={typeof o === 'string' ? o : o.value} value={typeof o === 'string' ? o : o.value}>
          {typeof o === 'string' ? o : o.label}
        </option>
      ))}
    </select>
  )
}
