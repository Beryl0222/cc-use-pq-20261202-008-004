import { fields, integer, key, list, object, word } from './input.js';
import { digest } from './evidence.js';
import { need } from './model.js';
import { quality } from './quality.js';
import type { Evidence } from './evidence.js';
import type {
  CompiledReading, Confirmation, FragmentBase, ReadingChoice, ReadingLevel,
} from './fragments.js';
import { choiceKey } from './fragments.js';

type QualityReport = ReturnType<typeof quality>;

/*
 * 残片证据包、补读版本对照与“猜读冒充原字”审计。
 * 证据包沿页保留原始记号坐标，并在重建文本上逐段标注 visible / restored；
 * 接收方只凭包内数据即可核对纸面可见与补读来源，并发现来源标签被人为升级。
 */

export interface ReadingVersionInput {
  id: string;
  base: string;
  revision: number;
  parent: number | null;
  choices: ReadingChoice[];
  confirmations: Confirmation[];
  note?: string;
  editor?: string;
}

export interface SealedReadingVersion extends ReadingVersionInput {
  fingerprint: string;
  choiceKey: string;
  textDigest: string;
}

export function readingVersionInput(raw: unknown, base: FragmentBase): ReadingVersionInput {
  const data = object(raw, 'reading version');
  fields(data, ['id', 'base', 'revision', 'parent', 'choices', 'confirmations', 'note', 'editor'],
    'reading version');
  const id = key(data.id, 'version.id');
  const baseId = key(data.base, 'version.base');
  need(baseId === base.id, 'fragment-mismatch', '说明版本不属于该残片底本');
  const revision = integer(data.revision, 'version.revision', 1, 10000);
  const expectedParent = revision === 1 ? null : revision - 1;
  need(data.parent === expectedParent, 'invalid-parent', '补读版本必须紧邻上一版');
  const choices = list(data.choices, 'version.choices', 1, base.gaps.length, (item, path) => {
    const row = object(item, path);
    fields(row, ['gap', 'candidate'], path);
    return { gap: key(row.gap, path + '.gap'), candidate: key(row.candidate, path + '.candidate') };
  });
  need(new Set(choices.map(c => c.gap)).size === choices.length, 'duplicate-choice',
    '同一缺损区在一版说明中只能选择一个读法');
  const confirmations = list(data.confirmations ?? [], 'version.confirmations', 0, base.gaps.length,
    (item, path): Confirmation => {
      const row = object(item, path);
      fields(row, ['gap', 'candidate', 'material', 'note'], path);
      const gap = key(row.gap, path + '.gap');
      const candidate = key(row.candidate, path + '.candidate');
      const materialId = key(row.material, path + '.material');
      const gapRow = base.gaps.find(g => g.id === gap);
      need(gapRow !== undefined, 'missing-gap', path + ' 确认了不存在的缺损区');
      need(gapRow!.candidates.some(c => c.id === candidate), 'missing-candidate',
        path + ' 确认了不存在的候选读法');
      const material = base.materials.find(m => m.id === materialId);
      need(material !== undefined, 'missing-material', path + ' 引用了未登记材质');
      need(material!.kind === 'rubbing', 'confirmation-needs-rubbing',
        '只有新拓片可以确认补读；照片或抄本只能支持候选');
      return { gap, candidate, material: materialId,
        note: row.note === undefined ? undefined : word(row.note, path + '.note', 300) };
    });
  for (const c of confirmations) {
    need(choices.some(ch => ch.gap === c.gap && ch.candidate === c.candidate),
      'confirmation-not-chosen', '拓片确认的读法必须是本版选定的读法');
  }
  return {
    id, base: baseId, revision, parent: expectedParent, choices, confirmations,
    note: data.note === undefined ? undefined : word(data.note, 'version.note', 1000),
    editor: data.editor === undefined ? undefined : word(data.editor, 'version.editor', 50),
  };
}

export function sealVersion(base: FragmentBase, input: ReadingVersionInput, compiled: CompiledReading): SealedReadingVersion {
  const record = { ...input, choiceKey: choiceKey(input.choices), textDigest: digest(compiled.text) };
  return { ...record, fingerprint: digest(record) };
}

/* ------------------------------------------------------------------ */
/* 证据包                                                              */
/* ------------------------------------------------------------------ */

export interface PromotionFinding {
  code: 'guess-as-visible' | 'unauthorized-confirmation' | 'candidate-substituted' | 'provenance-gap';
  gap?: string;
  page?: number;
  range?: { start: number; end: number };
  detail: string;
}

export interface FragmentPacket {
  schema: 'fragment-packet-1';
  id: string;
  base: string;
  baseDigest: string;
  version: { id: string; revision: number; parent: number | null; choiceKey: string; fingerprint: string };
  document: string;
  documentRevision: number;
  text: string;
  materials: FragmentBase['materials'];
  pages: {
    page: number;
    text: string;
    marks: { gap: string; kind: string; start: number; end: number; value: string }[];
  }[];
  gaps: CompiledReading['gaps'];
  ranges: CompiledReading['segments'];
  fingerprint: string;
}

export function buildFragmentPacket(base: FragmentBase, version: SealedReadingVersion,
  compiled: CompiledReading, documentRevision = version.revision): FragmentPacket {
  const pages = [...base.pages].sort((a, b) => a.page - b.page).map(page => ({
    page: page.page,
    text: page.text,
    marks: base.gaps.filter(g => g.page === page.page)
      .sort((a, b) => a.start - b.start)
      .map(g => ({ gap: g.id, kind: g.kind, start: g.start, end: g.end, value: g.marker })),
  }));
  const body = {
    schema: 'fragment-packet-1' as const,
    id: version.id,
    base: base.id,
    baseDigest: digest(base),
    version: { id: version.id, revision: version.revision, parent: version.parent,
      choiceKey: version.choiceKey, fingerprint: version.fingerprint },
    document: base.id,
    documentRevision,
    text: compiled.text,
    materials: base.materials,
    pages,
    gaps: compiled.gaps,
    ranges: compiled.segments,
  };
  return { ...body, fingerprint: digest(body) };
}

function asObject(raw: unknown, label: string): Record<string, unknown> {
  need(raw !== null && typeof raw === 'object' && !Array.isArray(raw), 'invalid-packet', label + ' 须为对象');
  return raw as Record<string, unknown>;
}

/** 只凭证据包自洽核对；若给出底本则额外比对底本摘要与授权读法。 */
export function verifyFragmentPacket(raw: unknown, base?: FragmentBase): {
  valid: boolean;
  checksumMatches: boolean;
  coordinatesMatch: boolean;
  promotions: PromotionFinding[];
  document: string;
  base: string;
} {
  const p = asObject(raw, 'fragment packet');
  need(p.schema === 'fragment-packet-1', 'invalid-packet', '残片证据包版本或类型错误');
  const fingerprint = word(p.fingerprint, 'fingerprint', 64);
  need(/^[0-9a-f]{64}$/.test(fingerprint), 'invalid-packet', '证据包指纹格式错误');
  const { fingerprint: _fp, ...body } = p;
  const checksumMatches = digest(body) === fingerprint;

  const packet = p as unknown as FragmentPacket;
  const promotions: PromotionFinding[] = [];
  let coordinatesMatch = true;

  const pageByNo = new Map(packet.pages?.map(page => [page.page, page]));
  const gapById = new Map(packet.gaps?.map(g => [g.id, g]));
  const materialById = new Map(packet.materials?.map(m => [m.id, m]));

  // 1) 页内原始记号坐标必须与页文一致。
  for (const page of packet.pages ?? []) {
    for (const mark of page.marks ?? []) {
      if (page.text.slice(mark.start, mark.end) !== mark.value) {
        coordinatesMatch = false;
        promotions.push({ code: 'candidate-substituted', gap: mark.gap, page: page.page,
          range: { start: mark.start, end: mark.end },
          detail: '页 ' + page.page + ' 的原始记号坐标与页文不符' });
      }
    }
  }

  // 2) 来源分段必须能拼回重建文本，且每段坐标/取值自洽。
  let joined = '';
  let cursor = 0;
  for (const range of packet.ranges ?? []) {
    if (range.start !== cursor) coordinatesMatch = false;
    if (packet.text.slice(range.start, range.end) !== range.value) coordinatesMatch = false;
    joined += range.value;
    cursor = range.end;
    const page = pageByNo.get(range.page);
    if (range.origin === 'visible') {
      if (!page || page.text.slice(range.pageStart, range.pageEnd) !== range.value) {
        coordinatesMatch = false;
        promotions.push({ code: 'guess-as-visible', page: range.page,
          range: { start: range.start, end: range.end },
          detail: '重建文本中标记为纸面可见的片段在底本页文中不存在' });
      }
    } else if (range.origin === 'restored') {
      const gap = gapById.get(range.gap!);
      if (!gap || gap.choice.value !== range.value || gap.choice.candidate !== range.candidate) {
        coordinatesMatch = false;
        promotions.push({ code: 'candidate-substituted', gap: range.gap, page: range.page,
          range: { start: range.start, end: range.end },
          detail: '补读段与登记候选读法不一致' });
      }
      if (range.level === 'confirmed') {
        const confirmedBy = gap?.confirmedBy;
        const material = confirmedBy ? materialById.get(confirmedBy) : undefined;
        if (!confirmedBy || material?.kind !== 'rubbing') {
          coordinatesMatch = false;
          promotions.push({ code: 'unauthorized-confirmation', gap: range.gap, page: range.page,
            range: { start: range.start, end: range.end },
            detail: '候选被标为已确认，但没有新拓片确认记录' });
        }
      }
    }
  }
  if (joined !== packet.text || cursor !== packet.text.length) coordinatesMatch = false;

  // 3) 包内每个缺损区都必须有选定读法与来源说明。
  for (const gap of packet.gaps ?? []) {
    if (!gap.choice || !gap.choice.candidate || gap.choice.level === undefined) {
      coordinatesMatch = false;
      promotions.push({ code: 'provenance-gap', gap: gap.id, page: gap.page,
        detail: '缺损区缺少选定读法或来源等级' });
    }
    if ((gap.sources ?? []).length === 0 && gap.choice.level !== 'confirmed') {
      promotions.push({ code: 'provenance-gap', gap: gap.id, page: gap.page,
        detail: '候选读法没有任何材质来源说明' });
    }
  }

  // 4) 与登记底本/授权版本比对：发现把猜读值塞进可见区或换掉授权候选。
  if (base) {
    if (digest(base) !== packet.baseDigest) {
      coordinatesMatch = false;
      promotions.push({ code: 'candidate-substituted',
        detail: '证据包的底本摘要与当前登记残片底本不一致' });
    }
    const basePage = new Map(base.pages.map(pg => [pg.page, pg]));
    for (const page of packet.pages ?? []) {
      const original = basePage.get(page.page);
      if (!original || original.text !== page.text) {
        coordinatesMatch = false;
        promotions.push({ code: 'candidate-substituted', page: page.page,
          detail: '证据包页文与登记底本页文不同' });
      }
    }
    for (const range of packet.ranges ?? []) {
      if (range.origin !== 'restored') continue;
      const gap = base.gaps.find(g => g.id === range.gap);
      const candidate = gap?.candidates.find(c => c.id === range.candidate);
      if (!gap || !candidate) {
        promotions.push({ code: 'candidate-substituted', gap: range.gap, page: range.page,
          detail: '补读段引用了底本未登记的候选 ' + range.candidate });
        continue;
      }
      if (candidate.value !== range.value) {
        promotions.push({ code: 'candidate-substituted', gap: range.gap, page: range.page,
          range: { start: range.start, end: range.end },
          detail: '导出的补读字与登记候选值不同，疑似人工改换猜读' });
      }
    }
  }

  const valid = checksumMatches && coordinatesMatch && promotions.length === 0;
  return { valid, checksumMatches, coordinatesMatch, promotions,
    document: word(packet.document ?? 'unknown', 'document', 64), base: String(packet.base ?? '') };
}

/**
 * 审计一份外部导出（可能是去掉来源标签的确定字符串，或带标签的清单），
 * 找出把猜读换成确定原字的行为。labels 为导出方自行声明的来源分段。
 */
export function auditExportedReading(base: FragmentBase, compiled: CompiledReading,
  exported: { text: string; labels?: { start: number; end: number; origin: string; level?: string }[] }):
  PromotionFinding[] {
  const findings: PromotionFinding[] = [];
  const baseJoin = joinPagesLocal(base);
  const gapAtBaseOffset = (offset: number) => {
    const range = baseJoin.ranges.find(r => r.start <= offset && offset <= r.end);
    if (!range) return undefined;
    const local = offset - range.start;
    return base.gaps.find(g => g.page === range.page && g.start <= local && local < g.end);
  };
  if (exported.text !== compiled.text) {
    // 逐偏移找差异簇，映射回底本缺损区。
    let i = 0;
    while (i < Math.max(exported.text.length, compiled.text.length)) {
      if (exported.text[i] === compiled.text[i]) { i++; continue; }
      let j = i;
      while (j < Math.min(exported.text.length, compiled.text.length) &&
        exported.text[j] !== compiled.text[j]) j++;
      const anchor = compiled.mapCompiledOffset(i);
      const gap = gapAtBaseOffset(anchor);
      findings.push({ code: 'candidate-substituted', gap: gap?.id,
        range: { start: i, end: j },
        detail: '导出文本在补读位置附近与授权读法不一致：授权为「' +
          compiled.text.slice(i, j) + '」，导出为「' + exported.text.slice(i, j) + '」' });
      i = j;
    }
  }
  for (const label of exported.labels ?? []) {
    const overlapped = compiled.segments.filter(s => s.origin === 'restored' &&
      label.start < s.end && s.start < label.end);
    if (label.origin === 'visible' && overlapped.length) {
      findings.push({ code: 'guess-as-visible', gap: overlapped[0].gap,
        range: { start: label.start, end: label.end },
        detail: '导出标签把候选补读区声明为纸面可见原字' });
    }
    if ((label.level === 'confirmed' || label.origin === 'confirmed') && overlapped.length) {
      const seg = overlapped[0];
      const resolved = compiled.gaps.find(g => g.id === seg.gap);
      if (!resolved?.confirmedBy) {
        findings.push({ code: 'unauthorized-confirmation', gap: seg.gap,
          range: { start: label.start, end: label.end },
          detail: '导出把猜读标为确定原字，但没有新拓片确认记录' });
      }
    }
  }
  return findings;
}

function joinPagesLocal(base: FragmentBase) {
  let text = '';
  const ranges: { page: number; start: number; end: number }[] = [];
  for (const page of [...base.pages].sort((a, b) => a.page - b.page)) {
    const start = text.length;
    text += page.text;
    ranges.push({ page: page.page, start, end: text.length });
  }
  return { text, ranges };
}

/* ------------------------------------------------------------------ */
/* 新旧补读版本对照：文字内容 / 引语归属 / 仅补足出处                    */
/* ------------------------------------------------------------------ */

export interface ClaimChange {
  key: string;
  verb: string;
  page: number | null;
  fields: ('text' | 'person' | 'voice' | 'position' | 'years')[];
  before: { person: string | null; voice: string; position: string; years: { first: number; last: number } | null; text: string };
  after: { person: string | null; voice: string; position: string; years: { first: number; last: number } | null; text: string };
  classification: ('text' | 'attribution')[];
}

export interface ReadingDeltaReport {
  base: string;
  before: { id: string; revision: number; choiceKey: string; confirmed: number };
  after: { id: string; revision: number; choiceKey: string; confirmed: number };
  choicesChanged: { gap: string; kind: string; before: { candidate: string; value: string }; after: { candidate: string; value: string } }[];
  materialsAdded: string[];
  materialsRemoved: string[];
  confirmationsAdded: Confirmation[];
  claimChanges: ClaimChange[];
  counts: { text: number; attribution: number; provenanceOnly: number; unchangedClaims: number };
  provenanceOnly: boolean;
}

function claimAnchors(compiled: CompiledReading) {
  const basePages = compiled.basePages;
  return new Map(compiled.analysis.statements.map(s => {
    const bt = compiled.mapCompiledSpan(s.trigger);
    const page = basePages.find(r => r.start <= bt.start && bt.start <= r.end)?.page ?? null;
    return [s.id, { key: s.verb + '@' + bt.start + ':' + bt.end, page, statement: s }];
  }));
}

export function fragmentReadingDelta(base: FragmentBase,
  beforeVersion: SealedReadingVersion, afterVersion: SealedReadingVersion,
  before: CompiledReading, after: CompiledReading): ReadingDeltaReport {
  const beforeAnchor = claimAnchors(before);
  const afterAnchor = claimAnchors(after);
  const afterByKey = new Map([...afterAnchor.values()].map(a => [a.key, a]));
  const claimChanges: ClaimChange[] = [];
  let textCount = 0;
  let attributionCount = 0;
  let unchangedClaims = 0;
  for (const [id, ba] of beforeAnchor) {
    const aa = afterByKey.get(ba.key);
    if (!aa) continue; // 触发点消失由版次证据对照的 added/removed 处理
    const b = ba.statement, a = aa.statement;
    const fields: ClaimChange['fields'] = [];
    if (b.evidence !== a.evidence) fields.push('text');
    const bp = b.subject?.person ?? null, ap = a.subject?.person ?? null;
    if (bp !== ap) fields.push('person');
    if (b.voice !== a.voice) fields.push('voice');
    if (b.position !== a.position) fields.push('position');
    if ((b.years?.first ?? null) !== (a.years?.first ?? null) ||
      (b.years?.last ?? null) !== (a.years?.last ?? null)) fields.push('years');
    if (!fields.length) { unchangedClaims++; continue; }
    const classification: ClaimChange['classification'] = [];
    if (fields.includes('text')) { classification.push('text'); textCount++; }
    if (fields.includes('person') || fields.includes('voice')) {
      classification.push('attribution'); attributionCount++;
    }
    claimChanges.push({
      key: ba.key, verb: b.verb, page: ba.page, fields, classification,
      before: { person: bp, voice: b.voice, position: b.position, years: b.years, text: b.evidence },
      after: { person: ap, voice: a.voice, position: a.position, years: a.years, text: a.evidence },
    });
    void id;
  }
  const beforeChoices = new Map(beforeVersion.choices.map(c => [c.gap, c.candidate]));
  const afterChoices = new Map(afterVersion.choices.map(c => [c.gap, c.candidate]));
  const choicesChanged: ReadingDeltaReport['choicesChanged'] = [];
  for (const gap of base.gaps) {
    const bc = beforeChoices.get(gap.id), ac = afterChoices.get(gap.id);
    if (bc === ac) continue;
    const bCand = gap.candidates.find(c => c.id === bc);
    const aCand = gap.candidates.find(c => c.id === ac);
    choicesChanged.push({ gap: gap.id, kind: gap.kind,
      before: { candidate: bc ?? '', value: bCand?.value ?? '' },
      after: { candidate: ac ?? '', value: aCand?.value ?? '' } });
  }
  const beforeConfirm = new Set(beforeVersion.confirmations.map(c => c.material + '/' + c.gap + '/' + c.candidate));
  const confirmationsAdded = afterVersion.confirmations.filter(c =>
    !beforeConfirm.has(c.material + '/' + c.gap + '/' + c.candidate));
  const provenanceOnly = choicesChanged.length === 0 && claimChanges.length === 0 &&
    confirmationsAdded.length > 0;
  return {
    base: base.id,
    before: { id: beforeVersion.id, revision: beforeVersion.revision,
      choiceKey: beforeVersion.choiceKey, confirmed: beforeVersion.confirmations.length },
    after: { id: afterVersion.id, revision: afterVersion.revision,
      choiceKey: afterVersion.choiceKey, confirmed: afterVersion.confirmations.length },
    choicesChanged, materialsAdded: [], materialsRemoved: [],
    confirmationsAdded, claimChanges,
    counts: { text: textCount, attribution: attributionCount,
      provenanceOnly: provenanceOnly ? 1 : 0, unchangedClaims },
    provenanceOnly,
  };
}

/* ------------------------------------------------------------------ */
/* 缺损区不计漏检：给既有质量报告加上残片来源标注                        */
/* ------------------------------------------------------------------ */

export interface LacunaAnnotation {
  markId: string;
  document: string;
  revision: number;
  trigger: { start: number; end: number };
  touched: 'restored' | 'marker';
  gap?: string;
  level?: ReadingLevel;
  detail: string;
}

export function lacunaAnnotations(base: FragmentBase, compiled: CompiledReading,
  marks: { id: string; document: string; revision: number; trigger: { start: number; end: number } }[]):
  LacunaAnnotation[] {
  const result: LacunaAnnotation[] = [];
  const baseJoin = joinPagesLocal(base);
  for (const mark of marks) {
    const hitRestored = compiled.segments.find(s => s.origin === 'restored' &&
      mark.trigger.start < s.end && s.start < mark.trigger.end);
    if (hitRestored) {
      const gap = compiled.gaps.find(g => g.id === hitRestored.gap);
      result.push({ markId: mark.id, document: mark.document, revision: mark.revision,
        trigger: mark.trigger, touched: 'restored', gap: hitRestored.gap, level: hitRestored.level,
        detail: '人工触发范围落在候选补读区（' + (gap?.choice.value ?? '') + '，来源等级 ' +
          (hitRestored.level ?? 'unknown') + '），底本缺损不是漏检' });
      continue;
    }
    // 把编译坐标逆映射回拼接底本，检查是否压在原始记号上。
    const bs = compiled.mapCompiledOffset(mark.trigger.start, 'start');
    const be = compiled.mapCompiledOffset(mark.trigger.end, 'end');
    const anchorRange = baseJoin.ranges.find(r => r.start <= bs && bs <= r.end);
    if (anchorRange) {
      const page = base.pages.find(p => p.page === anchorRange.page)!;
      const localStart = bs - anchorRange.start;
      const localEnd = be - anchorRange.start;
      const hitGap = base.gaps.find(g => g.page === page.page &&
        localStart < g.end && g.start < localEnd);
      if (hitGap) {
        result.push({ markId: mark.id, document: mark.document, revision: mark.revision,
          trigger: mark.trigger, touched: 'marker', gap: hitGap.id,
          detail: '人工触发范围对应页 ' + page.page + ' 的原始记号「' + hitGap.marker +
            '」缺损区，不应计为提取漏检' });
      }
    }
  }
  return result;
}

export interface FragmentQualityView extends QualityReport {
  lacuna: LacunaAnnotation[];
  adjusted: {
    recall: { numerator: number; denominator: number; fraction: number | null };
    missedAfterLacuna: QualityReport['missed'];
  };
}

export function fragmentQualityReport(base: FragmentBase, compiled: CompiledReading,
  entries: Evidence[], reference: Parameters<typeof quality>[1]): FragmentQualityView {
  const report = quality(entries, reference);
  const annotations = lacunaAnnotations(base, compiled, reference.marks);
  const lacunaIds = new Set(annotations.map(a => a.markId));
  const missedAfterLacuna = report.missed.filter(m => !lacunaIds.has(m.id));
  const denominator = reference.marks.length - annotations.length;
  const pairedCount = reference.marks.length - report.missed.length;
  return {
    ...report,
    lacuna: annotations,
    adjusted: {
      recall: { numerator: pairedCount, denominator,
        fraction: denominator ? pairedCount / denominator : null },
      missedAfterLacuna,
    },
  };
}
