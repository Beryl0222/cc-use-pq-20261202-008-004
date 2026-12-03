import { fields, integer, key, list, object, word } from './input.js';
import { analyse } from './analysis.js';
import { quotes } from './quotes.js';
import { choice } from './input.js';
import { makeShadow, normalize, original } from './shadow.js';
import { need, splitBoundary } from './model.js';
import type { Analysis, Document, Registry, Span, Voice, YearRange } from './model.js';
import type { QuoteResult } from './quotes.js';

/*
 * 残片底本与补读解释。
 *
 * 一条残片底本由若干页组成，页内保留录入员的原始记号（缺损区）。每个缺损区
 * 挂若干候选读法：补一个字、补好几个字，或留空（value === ''）。一套补读
 * 解释为每个缺损区选定一个候选；编译后得到确定的重建文本、沿页坐标的来源
 * 分段，并可直接送入既有的展陈言语分析。不同解释各自分析、各自留痕，绝不把
 * 候选简单合并成一条确定字符串。
 */

export type MaterialKind = 'paper' | 'photo' | 'rubbing' | 'transcript' | 'record';
export const materialKinds: readonly MaterialKind[] = ['paper', 'photo', 'rubbing', 'transcript', 'record'];

export type GapKind =
  | 'char'        // 折缝中缺失的字
  | 'quote'       // 页末是否有右引号
  | 'negation'    // 否定词
  | 'appellation' // 称谓中的一字
  | 'punctuation' // 标点
  | 'boundary'    // 跨页才看得出界线的昏暗处
  | 'other';
export const gapKinds: readonly GapKind[] =
  ['char', 'quote', 'negation', 'appellation', 'punctuation', 'boundary', 'other'];

export type SourceRole = 'visible' | 'reads' | 'confirms' | 'copies';
export const sourceRoles: readonly SourceRole[] = ['visible', 'reads', 'confirms', 'copies'];

export type ReadingLevel = 'confirmed' | 'corroborated' | 'suggested' | 'unsupported';
export const readingLevels: readonly ReadingLevel[] =
  ['confirmed', 'corroborated', 'suggested', 'unsupported'];

export interface FragmentMaterial {
  id: string;
  kind: MaterialKind;
  label?: string;
  digest?: string;
  note?: string;
}

export interface CandidateSource {
  material: string;
  role: SourceRole;
  note?: string;
}

export interface ReadingCandidate {
  id: string;
  /** 补出的文本；'' 表示留空的读法。 */
  value: string;
  note?: string;
  sources: CandidateSource[];
}

export interface DamageGap {
  id: string;
  page: number;
  /** 页内 UTF-16 偏移，左闭右开，覆盖原始记号。 */
  start: number;
  end: number;
  /** 原始记号字形，恒等于 page.text.slice(start,end)。 */
  marker: string;
  kind: GapKind;
  note?: string;
  /** 与本缺损界线相关的下一页页号（跨页标点），无则 null。 */
  crossPage: number | null;
  candidates: ReadingCandidate[];
}

export interface FragmentPage {
  page: number;
  text: string;
  /** 本页纸面/照片材料编号。 */
  material?: string;
}

export interface FragmentCue extends Span {
  speaker?: string;
  world?: Voice;
  anchor?: YearRange;
}

export interface FragmentBase {
  id: string;
  title: string;
  volume?: string;
  world: Voice;
  narrator?: string;
  anchor?: YearRange;
  pages: FragmentPage[];
  materials: FragmentMaterial[];
  gaps: DamageGap[];
  /** 引语标记，坐标针对各页直接拼接后的底本字符串。 */
  cues: FragmentCue[];
}

export interface ReadingChoice {
  gap: string;
  candidate: string;
}

export interface Confirmation {
  gap: string;
  candidate: string;
  material: string;
  note?: string;
}

export interface PageJoin {
  page: number;
  start: number;
  end: number;
}

export interface CompiledSegment extends Span {
  origin: 'visible' | 'restored';
  page: number;
  /** 页内原始坐标：可见段为纸面原文范围；补读段为缺损记号范围。 */
  pageStart: number;
  pageEnd: number;
  value: string;
  gap?: string;
  candidate?: string;
  level?: ReadingLevel;
}

export interface ResolvedGap {
  id: string;
  page: number;
  kind: GapKind;
  marker: Span & { value: string };
  choice: { candidate: string; value: string; level: ReadingLevel };
  /** 候选文本在重建字符串中的范围；留空时为 null。 */
  replacement: Span | null;
  sources: CandidateSource[];
  confirmedBy?: string;
}

interface Edit {
  baseStart: number;
  baseEnd: number;
  compiledStart: number;
  compiledEnd: number;
  delta: number;
}

export interface CompiledReading {
  base: string;
  choices: ReadingChoice[];
  choiceKey: string;
  text: string;
  baseText: string;
  pageMap: PageJoin[];
  basePages: PageJoin[];
  segments: CompiledSegment[];
  gaps: ResolvedGap[];
  document: Document;
  quotation: QuoteResult;
  analysis: Analysis;
  coherent: boolean;
  structuralIssues: { code: string; start: number; end: number }[];
  mapBaseOffset: (offset: number) => number;
  mapCompiledOffset: (offset: number, edge?: 'start' | 'end') => number;
  mapBaseSpan: (span: Span) => Span;
  mapCompiledSpan: (span: Span) => Span;
}

/* ------------------------------------------------------------------ */
/* 输入校验                                                            */
/* ------------------------------------------------------------------ */

function pageText(raw: unknown, path: string): string {
  need(typeof raw === 'string' && raw.length > 0 && raw.length <= 100_000,
    'invalid-text', path + ' 须为非空且不超过 100000 字的页文');
  need(raw.isWellFormed(), 'invalid-unicode', path + ' 含不完整字符');
  return raw;
}

function yearRange(raw: unknown, path: string): YearRange {
  const data = object(raw, path);
  fields(data, ['first', 'last'], path);
  const first = integer(data.first, path + '.first', 1, 9999);
  return { first, last: integer(data.last, path + '.last', first, 9999) };
}

function material(raw: unknown, path: string): FragmentMaterial {
  const data = object(raw, path);
  fields(data, ['id', 'kind', 'label', 'digest', 'note'], path);
  return {
    id: key(data.id, path + '.id'),
    kind: choice(data.kind, materialKinds, path + '.kind'),
    label: data.label === undefined ? undefined : word(data.label, path + '.label', 80),
    digest: data.digest === undefined ? undefined : word(data.digest, path + '.digest', 128),
    note: data.note === undefined ? undefined : word(data.note, path + '.note', 500),
  };
}

function candidate(raw: unknown, path: string): ReadingCandidate {
  const data = object(raw, path);
  fields(data, ['id', 'value', 'note', 'sources'], path);
  need(typeof data.value === 'string' && data.value.length <= 32 && data.value.isWellFormed(),
    'invalid-reading', path + '.value 须为不超过 32 个 UTF-16 单元的完整字串，空串表示留空');
  const sources = list(data.sources ?? [], path + '.sources', 0, 12, (item, sp) => {
    const row = object(item, sp);
    fields(row, ['material', 'role', 'note'], sp);
    return {
      material: key(row.material, sp + '.material'),
      role: row.role === undefined ? 'reads' : choice(row.role, sourceRoles, sp + '.role'),
      note: row.note === undefined ? undefined : word(row.note, sp + '.note', 300),
    } satisfies CandidateSource;
  });
  return {
    id: key(data.id, path + '.id'),
    value: data.value,
    note: data.note === undefined ? undefined : word(data.note, path + '.note', 500),
    sources,
  };
}

function gap(raw: unknown, path: string, pages: Map<number, FragmentPage>): DamageGap {
  const data = object(raw, path);
  fields(data, ['id', 'page', 'start', 'end', 'marker', 'kind', 'note', 'crossPage', 'candidates'], path);
  const id = key(data.id, path + '.id');
  const pageNo = integer(data.page, path + '.page', 1, 9999);
  const page = pages.get(pageNo);
  need(page !== undefined, 'missing-page', path + ' 指向未登记的页号 ' + pageNo);
  const start = integer(data.start, path + '.start', 0, page.text.length - 1);
  const end = integer(data.end, path + '.end', start + 1, page.text.length);
  need(splitBoundary(page.text, start) && splitBoundary(page.text, end),
    'invalid-offset', path + ' 切断了 Unicode 字符');
  const marker = page.text.slice(start, end);
  if (data.marker !== undefined) {
    const declared = word(data.marker, path + '.marker', 32);
    need(declared === marker, 'marker-mismatch',
      path + ' 的原始记号与页文坐标处的字形不一致');
  }
  const crossPage = data.crossPage === null || data.crossPage === undefined
    ? null : integer(data.crossPage, path + '.crossPage', 1, 9999);
  if (crossPage !== null) need(pages.has(crossPage), 'missing-page',
    path + ' 的跨页参照页 ' + crossPage + ' 未登记');
  const candidates = uniqueCandidates(list(data.candidates, path + '.candidates', 1, 12, candidate));
  return {
    id, page: pageNo, start, end, marker,
    kind: choice(data.kind, gapKinds, path + '.kind'),
    note: data.note === undefined ? undefined : word(data.note, path + '.note', 500),
    crossPage, candidates,
  };
}

function uniqueCandidates(items: ReadingCandidate[]): ReadingCandidate[] {
  const ids = new Set<string>();
  const values = new Set<string>();
  let blanks = 0;
  for (const item of items) {
    need(!ids.has(item.id), 'duplicate-candidate', '缺损区候选编号重复 ' + item.id);
    ids.add(item.id);
    if (item.value === '') { blanks++; continue; }
    need(!values.has(item.value), 'duplicate-candidate', '同一缺损区不能重复登记相同读法');
    values.add(item.value);
  }
  need(blanks <= 1, 'duplicate-blank-reading', '同一缺损区至多一个留空读法');
  return items;
}

function fragmentCue(raw: unknown, path: string, baseText: string): FragmentCue {
  const data = object(raw, path);
  fields(data, ['start', 'end', 'speaker', 'world', 'anchor'], path);
  const start = integer(data.start, path + '.start', 0, baseText.length - 1);
  const end = integer(data.end, path + '.end', start + 1, baseText.length);
  need(splitBoundary(baseText, start) && splitBoundary(baseText, end),
    'invalid-offset', path + ' 切断了 Unicode 字符');
  return {
    start, end,
    speaker: data.speaker === undefined ? undefined : word(data.speaker, path + '.speaker', 50),
    world: data.world === undefined ? undefined : choice(data.world,
      ['narration', 'documented', 'tradition', 'visitor', 'reenactment', 'unclear'] as const,
      path + '.world'),
    anchor: data.anchor === undefined ? undefined : yearRange(data.anchor, path + '.anchor'),
  };
}

export function fragmentBase(raw: unknown): FragmentBase {
  const data = object(raw, 'fragment');
  fields(data, ['id', 'title', 'volume', 'world', 'narrator', 'anchor',
    'pages', 'materials', 'gaps', 'cues'], 'fragment');
  const id = key(data.id, 'fragment.id');
  const title = word(data.title, 'fragment.title', 120);
  const volume = data.volume === undefined ? undefined : word(data.volume, 'fragment.volume', 120);
  const world = choice(data.world ?? 'narration',
    ['narration', 'documented', 'tradition', 'visitor', 'reenactment', 'unclear'] as const,
    'fragment.world');
  const narrator = data.narrator === undefined ? undefined : key(data.narrator, 'fragment.narrator');
  const anchor = data.anchor === undefined ? undefined : yearRange(data.anchor, 'fragment.anchor');
  const materials = uniqueBy(list(data.materials ?? [], 'materials', 0, 100, material),
    item => item.id, 'materials');
  const materialIds = new Set(materials.map(item => item.id));
  const pages = list(data.pages, 'pages', 1, 200, (item, path) => {
    const row = object(item, path);
    fields(row, ['page', 'text', 'material'], path);
    const page = integer(row.page, path + '.page', 1, 9999);
    const text = pageText(row.text, path + '.text');
    const material = row.material === undefined ? undefined : key(row.material, path + '.material');
    if (material !== undefined) need(materialIds.has(material), 'missing-material',
      path + ' 引用了未登记的材质 ' + material);
    return { page, text, material } satisfies FragmentPage;
  });
  need(new Set(pages.map(p => p.page)).size === pages.length, 'duplicate-page', '页号不能重复');
  const pageMap = new Map(pages.map(p => [p.page, p]));
  const gaps = uniqueBy(list(data.gaps ?? [], 'gaps', 0, 200, (item, path) => gap(item, path, pageMap)),
    item => item.id, 'gaps');
  for (const gapRow of gaps) {
    const page = pageMap.get(gapRow.page)!;
    for (const span of gaps) {
      if (span.id === gapRow.id || span.page !== gapRow.page) continue;
      need(gapRow.end <= span.start || span.end <= gapRow.start, 'overlapping-gap',
        '同一页的缺损区不能重叠');
    }
    for (const candidate of gapRow.candidates) {
      for (const source of candidate.sources) {
        need(materialIds.has(source.material), 'missing-material',
          '候选 ' + candidate.id + ' 引用了未登记的材质 ' + source.material);
      }
    }
    if (gapRow.crossPage !== null) {
      // crossPage 只要求是已登记页；界线一致性由编译后的引号扫描判定。
    }
    void page;
  }
  const baseText = joinPages(pages).text;
  const cues = uniqueBy(list(data.cues ?? [], 'cues', 0, 400,
    (item, path) => fragmentCue(item, path, baseText)),
    item => item.start + '/' + item.end, 'cues');
  // 引语可以跨越页界：跨页标点正是界线核对的对象，坐标以拼接底本为准。
  return { id, title, volume, world, narrator, anchor, pages, materials, gaps, cues };
}

function uniqueBy<T>(items: T[], fn: (item: T) => string, path: string): T[] {
  const seen = new Set<string>();
  for (const item of items) {
    const id = fn(item);
    need(!seen.has(id), 'duplicate-key', path + ' 含重复项 ' + id);
    seen.add(id);
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* 页拼接与来源评估                                                    */
/* ------------------------------------------------------------------ */

export function joinPages(pages: FragmentPage[]): { text: string; ranges: PageJoin[] } {
  const ordered = [...pages].sort((a, b) => a.page - b.page);
  let text = '';
  const ranges: PageJoin[] = [];
  for (const page of ordered) {
    const start = text.length;
    text += page.text;
    ranges.push({ page: page.page, start, end: text.length });
  }
  return { text, ranges };
}

export function assessCandidate(candidate: ReadingCandidate, materials: FragmentMaterial[]): ReadingLevel {
  const kinds = new Map(materials.map(m => [m.id, m.kind]));
  const used = candidate.sources
    .map(s => kinds.get(s.material))
    .filter((k): k is MaterialKind => k !== undefined);
  const confirms = candidate.sources.some(s => s.role === 'confirms' && kinds.get(s.material) === 'rubbing');
  if (confirms) return 'confirmed';
  if (used.includes('rubbing')) return 'corroborated';
  if (new Set(used).size >= 2) return 'corroborated';
  if (used.length > 0) return 'suggested';
  return 'unsupported';
}

/** 版本中的拓片确认可以把对应候选提升为 confirmed。 */
export function confirmationMap(confirmations: Confirmation[] | undefined) {
  const map = new Map<string, Confirmation>();
  for (const c of confirmations ?? []) map.set(c.gap + '/' + c.candidate, c);
  return map;
}

/* ------------------------------------------------------------------ */
/* 编译一套解释                                                        */
/* ------------------------------------------------------------------ */

export function normalizeChoices(choices: ReadingChoice[] | Record<string, string>): ReadingChoice[] {
  if (Array.isArray(choices)) return choices.map(c => ({ gap: c.gap, candidate: c.candidate }));
  return Object.entries(choices).map(([gap, candidate]) => ({ gap, candidate }));
}

export function choiceKey(choices: ReadingChoice[]): string {
  return [...choices]
    .map(c => c.gap + '=' + c.candidate)
    .sort()
    .join('|');
}

export interface CompileOptions {
  registry?: Registry;
  confirmations?: Confirmation[];
  revision?: number;
}

export function compileReading(base: FragmentBase, rawChoices: ReadingChoice[] | Record<string, string>,
  options: CompileOptions = {}): CompiledReading {
  const choices = normalizeChoices(rawChoices);
  const chosen = new Map<string, ReadingCandidate>();
  const byGap = new Map(base.gaps.map(g => [g.id, g]));
  const seenGap = new Set<string>();
  for (const choice of choices) {
    const gap = byGap.get(choice.gap);
    need(gap, 'missing-gap', '解释选择了不存在的缺损区 ' + choice.gap);
    need(!seenGap.has(choice.gap), 'duplicate-choice', '同一缺损区在一套解释中只能选择一个候选');
    seenGap.add(choice.gap);
    const candidate = gap.candidates.find(c => c.id === choice.candidate);
    need(candidate, 'missing-candidate',
      '缺损区 ' + gap.id + ' 没有候选读法 ' + choice.candidate);
    chosen.set(gap.id, candidate);
  }
  for (const gap of base.gaps) {
    need(seenGap.has(gap.id), 'incomplete-reading', '一套补读解释必须为每个缺损区选定读法（含留空）');
  }
  const confirms = confirmationMap(options.confirmations);

  const { text: baseText, ranges: basePages } = joinPages(base.pages);
  const gapsByPage = new Map<number, DamageGap[]>();
  for (const gap of base.gaps) {
    const list = gapsByPage.get(gap.page) ?? [];
    list.push(gap);
    gapsByPage.set(gap.page, list);
  }

  let text = '';
  const segments: CompiledSegment[] = [];
  const resolved: ResolvedGap[] = [];
  const edits: Edit[] = [];
  const pageMap: PageJoin[] = [];
  let baseCursor = 0; // 已处理的拼接底本偏移

  for (const page of [...base.pages].sort((a, b) => a.page - b.page)) {
    const pageBaseStart = basePages.find(r => r.page === page.page)!.start;
    const pageCompiledStart = text.length;
    const pageGaps = (gapsByPage.get(page.page) ?? []).sort((a, b) => a.start - b.start);
    let cursor = 0;
    const pushVisible = (runStart: number, runEnd: number) => {
      if (runEnd <= runStart) return;
      const start = text.length;
      text += page.text.slice(runStart, runEnd);
      segments.push({ start, end: text.length, origin: 'visible', page: page.page,
        pageStart: runStart, pageEnd: runEnd, value: page.text.slice(runStart, runEnd) });
    };
    for (const gap of pageGaps) {
      pushVisible(cursor, gap.start);
      const candidate = chosen.get(gap.id)!;
      const baseStart = pageBaseStart + gap.start;
      const baseEnd = pageBaseStart + gap.end;
      const compiledStart = text.length;
      text += candidate.value;
      const compiledEnd = text.length;
      const edit: Edit = { baseStart, baseEnd, compiledStart, compiledEnd,
        delta: candidate.value.length - (gap.end - gap.start) };
      edits.push(edit);
      const confirm = confirms.get(gap.id + '/' + candidate.id);
      const level: ReadingLevel = confirm ? 'confirmed' : assessCandidate(candidate, base.materials);
      if (candidate.value.length > 0) {
        segments.push({ start: compiledStart, end: compiledEnd, origin: 'restored', page: page.page,
          pageStart: gap.start, pageEnd: gap.end, value: candidate.value,
          gap: gap.id, candidate: candidate.id, level });
      }
      resolved.push({
        id: gap.id, page: gap.page, kind: gap.kind,
        marker: { start: gap.start, end: gap.end, value: gap.marker },
        choice: { candidate: candidate.id, value: candidate.value, level },
        replacement: candidate.value.length > 0 ? { start: compiledStart, end: compiledEnd } : null,
        sources: candidate.sources, confirmedBy: confirm?.material,
      });
      cursor = gap.end;
    }
    pushVisible(cursor, page.text.length);
    pageMap.push({ page: page.page, start: pageCompiledStart, end: text.length });
    baseCursor = pageBaseStart + page.text.length;
  }
  void baseCursor;

  const mapBaseOffset = (offset: number): number => {
    let shift = 0;
    for (const e of edits) {
      if (offset <= e.baseStart) return offset + shift;
      if (offset < e.baseEnd) return e.compiledStart;
      shift += e.delta;
    }
    return offset + shift;
  };
  // 逆映射以来源分段为准：可见段按页内坐标线性换算；补读段映射回缺损记号。
  const mapCompiledOffset = (offset: number, edge: 'start' | 'end' = 'start'): number => {
    if (offset <= 0) return 0;
    if (offset >= text.length) return baseText.length;
    const seg = edge === 'start'
      ? segments.find(s => s.start <= offset && offset < s.end) ??
        segments.find(s => s.start <= offset && offset <= s.end)
      : [...segments].reverse().find(s => s.start < offset && offset <= s.end) ??
        segments.find(s => s.start <= offset && offset <= s.end);
    if (!seg) return offset;
    const pageJoin = basePages.find(r => r.page === seg.page)!;
    if (seg.origin === 'visible') {
      return pageJoin.start + seg.pageStart + (offset - seg.start);
    }
    const gap = base.gaps.find(g => g.id === seg.gap)!;
    const gapJoin = basePages.find(r => r.page === gap.page)!;
    const gBaseStart = gapJoin.start + gap.start;
    const gBaseEnd = gapJoin.start + gap.end;
    return edge === 'end' && offset >= seg.end ? gBaseEnd : gBaseStart;
  };
  const mapBaseSpan = (span: Span): Span => ({ start: mapBaseOffset(span.start), end: mapBaseOffset(span.end) });
  const mapCompiledSpan = (span: Span): Span => ({
    start: mapCompiledOffset(span.start, 'start'),
    end: mapCompiledOffset(span.end, 'end'),
  });

  const cues = base.cues.map(cue => ({ ...cue, ...mapBaseSpan(cue) }));
  const document: Document = {
    id: base.id, revision: options.revision ?? 1, parent: null,
    title: base.title, text, kind: 'archive', lineage: base.id,
    passages: [{ id: 'reading', start: 0, end: text.length, world: base.world,
      anchor: base.anchor, narrator: base.narrator }],
    cues,
  };
  const quotation = quotes(document);
  const structuralIssues = quotation.issues.filter(i => i.code !== 'cue-not-exact-quote');
  const coherent = structuralIssues.length === 0;
  const analysis = options.registry ? analyse(document, options.registry) : analyse(document,
    // 没有词表时仍给出结构分析；调用方应传入登记词表。
    { id: 'empty', people: [], predicates: [] });

  return {
    base: base.id, choices, choiceKey: choiceKey(choices), text, baseText,
    pageMap, basePages, segments, gaps: resolved, document, quotation, analysis,
    coherent, structuralIssues,
    mapBaseOffset, mapCompiledOffset, mapBaseSpan, mapCompiledSpan,
  };
}

/* ------------------------------------------------------------------ */
/* 枚举可成立的解释                                                    */
/* ------------------------------------------------------------------ */

export interface ReadingSummary {
  choiceKey: string;
  choices: ReadingChoice[];
  text: string;
  coherent: boolean;
  issues: { code: string; start: number; end: number }[];
  levels: Record<string, ReadingLevel>;
  statements: Analysis['statements'];
  scopes: Analysis['scopes'];
  baseTriggerKeys: { statement: string; key: string; page: number | null; origin: 'visible' | 'restored' }[];
}

export interface Enumeration {
  base: string;
  total: number;
  viable: number;
  truncated: boolean;
  readings: ReadingSummary[];
  divergences: ClaimDivergence[];
}

export const ENUMERATION_LIMIT = 20_000;

export function enumerateReadings(base: FragmentBase, registry: Registry,
  options: { limit?: number; confirmations?: Confirmation[] } = {}): Enumeration {
  const cap = options.limit ?? ENUMERATION_LIMIT;
  const combos: ReadingChoice[][] = [];
  const build = (index: number, current: ReadingChoice[]) => {
    if (combos.length >= cap) return;
    if (index === base.gaps.length) { combos.push([...current]); return; }
    const gap = base.gaps[index];
    for (const candidate of gap.candidates) {
      current.push({ gap: gap.id, candidate: candidate.id });
      build(index + 1, current);
      current.pop();
      if (combos.length >= cap) return;
    }
  };
  build(0, []);
  const truncated = combos.length >= cap && base.gaps.reduce((n, g) => n * g.candidates.length, 1) > cap;
  const readings: ReadingSummary[] = combos.map(choices => {
    const compiled = compileReading(base, choices, { registry, confirmations: options.confirmations });
    const basePages = compiled.basePages;
    const pageAt = (offset: number) => basePages.find(r => r.start <= offset && offset <= r.end)?.page ?? null;
    const baseTriggerKeys = compiled.analysis.statements.map(s => {
      const bt = compiled.mapCompiledSpan(s.trigger);
      const seg = compiled.segments.find(seg => seg.origin === 'restored' &&
        s.trigger.start < seg.end && seg.start < s.trigger.end);
      return {
        statement: s.id,
        key: s.verb + '@' + bt.start + ':' + bt.end,
        page: pageAt(bt.start),
        origin: seg ? 'restored' as const : 'visible' as const,
      };
    });
    return {
      choiceKey: compiled.choiceKey, choices: compiled.choices, text: compiled.text,
      coherent: compiled.coherent, issues: compiled.structuralIssues,
      levels: Object.fromEntries(compiled.gaps.map(g => [g.id, g.choice.level])),
      statements: compiled.analysis.statements, scopes: compiled.analysis.scopes,
      baseTriggerKeys,
    };
  });
  return { base: base.id, total: readings.length,
    viable: readings.filter(r => r.coherent).length, truncated,
    readings, divergences: readingDivergence(readings) };
}

/* ------------------------------------------------------------------ */
/* 跨解释主张分歧：防止把补读合并后错推说话人                           */
/* ------------------------------------------------------------------ */

export interface ClaimVariant {
  choiceKey: string;
  coherent: boolean;
  person: string | null;
  voice: Voice;
  position: string;
  page: number | null;
  origin: 'visible' | 'restored';
  text: string;
}

export interface ClaimDivergence {
  key: string;
  verb: string;
  page: number | null;
  origins: ('visible' | 'restored')[];
  variants: ClaimVariant[];
  attributionDiverges: boolean;
  kind: 'attribution' | 'position' | 'voice' | 'none';
}

export function readingDivergence(readings: ReadingSummary[]): ClaimDivergence[] {
  const groups = new Map<string, ClaimDivergence>();
  for (const reading of readings) {
    const keyOf = new Map(reading.baseTriggerKeys.map(k => [k.statement, k]));
    for (const statement of reading.statements) {
      const anchor = keyOf.get(statement.id)!;
      let group = groups.get(anchor.key);
      if (!group) {
        group = { key: anchor.key, verb: statement.verb, page: anchor.page, origins: [],
          variants: [], attributionDiverges: false, kind: 'none' };
        groups.set(anchor.key, group);
      }
      if (!group.origins.includes(anchor.origin)) group.origins.push(anchor.origin);
      group.variants.push({
        choiceKey: reading.choiceKey, coherent: reading.coherent,
        person: statement.subject?.person ?? null,
        voice: statement.voice, position: statement.position,
        page: anchor.page, origin: anchor.origin, text: statement.evidence,
      });
    }
  }
  const result: ClaimDivergence[] = [];
  for (const group of groups.values()) {
    const people = new Set(group.variants.map(v => v.person));
    const voices = new Set(group.variants.map(v => v.voice));
    const positions = new Set(group.variants.map(v => v.position));
    const attribution = people.size > 1 || voices.size > 1;
    group.attributionDiverges = attribution;
    group.kind = attribution ? 'attribution' : positions.size > 1 ? 'position' : 'none';
    if (attribution || positions.size > 1) result.push(group);
  }
  return result.sort((a, b) => compareKey(a.key, b.key));
}

function compareKey(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* 只检索纸面可见内容：缺损记号与候选补读都不参与，远离缺损的确定字可查 */
/* ------------------------------------------------------------------ */

export interface FragmentTextHit extends Span {
  page: number;
  value: string;
}

export function searchFragmentVisible(base: FragmentBase, keyword: string): FragmentTextHit[] {
  const phrase = normalize(keyword);
  need(phrase.length > 0, 'empty-search', '检索词缺少可索引字符');
  const edgesOf = (shadow: ReturnType<typeof makeShadow>) => new Set(shadow.first);
  const hits: FragmentTextHit[] = [];
  for (const page of [...base.pages].sort((a, b) => a.page - b.page)) {
    const pageGaps = base.gaps.filter(g => g.page === page.page).sort((a, b) => a.start - b.start);
    const runs: Span[] = [];
    let cursor = 0;
    for (const gap of pageGaps) {
      if (gap.start > cursor) runs.push({ start: cursor, end: gap.start });
      cursor = Math.max(cursor, gap.end);
    }
    if (cursor < page.text.length) runs.push({ start: cursor, end: page.text.length });
    for (const run of runs) {
      const raw = page.text.slice(run.start, run.end);
      const shadow = makeShadow(raw, run.start);
      const edges = edgesOf(shadow);
      for (let at = shadow.value.indexOf(phrase); at >= 0;
        at = shadow.value.indexOf(phrase, at + phrase.length)) {
        const end = at + phrase.length;
        if (!edges.has(at) || !edges.has(end)) continue;
        const span = original(shadow, at, end);
        hits.push({ page: page.page, start: span.start, end: span.end,
          value: page.text.slice(span.start, span.end) });
      }
    }
  }
  return hits.sort((a, b) => a.page - b.page || a.start - b.start);
}
