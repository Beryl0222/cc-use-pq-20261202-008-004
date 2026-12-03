import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { exhibitServer } from '../src/http.js';
import {
  compileReading, enumerateReadings, fragmentBase, searchFragmentVisible,
} from '../src/fragments.js';
import { verifyFragmentPacket } from '../src/fragment-evidence.js';
import { catalog, era, failure, open } from './support.js';

/*
 * 场景：馆藏册《守简册》数字化残页。
 * 第七页折缝缺否定词、页末昏暗处可能是右引号；第八页开头的标点与第七页
 * 页末一起才显出跨页引语界线；第八页称谓“沈□书”缺一字，后由新拓片确认。
 */

const P7 = '一四七四年徐馆员修复木函。馆记载：“吾□登记卷册。□';
const P8 = '次年吾收藏拓片。”徐澄登记新册。沈□书修葺旧函。';

function fixture() {
  return {
    id: 'Frag008',
    title: '守简馆藏册·残页',
    volume: '守简册第七',
    world: 'narration',
    anchor: era,
    pages: [
      { page: 7, text: P7 },
      { page: 8, text: P8 },
    ],
    materials: [
      { id: 'photo-p7', kind: 'photo', label: '第七页折缝照片' },
      { id: 'photo-p8', kind: 'photo', label: '第八页照片' },
      { id: 'copy-jilu', kind: 'transcript', label: '《馆录》旧抄本' },
      { id: 'rubbing-gapp', kind: 'rubbing', label: '新拓片', digest: 'a'.repeat(64) },
    ],
    gaps: [
      {
        id: 'g-neg', page: 7,
        start: P7.indexOf('□'), end: P7.indexOf('□') + 1, marker: '□',
        kind: 'negation', note: '吾与登记之间折缝缺字',
        candidates: [
          { id: 'neg-wei', value: '未', sources: [{ material: 'copy-jilu', role: 'reads' }] },
          { id: 'neg-bu', value: '不', sources: [{ material: 'photo-p7', role: 'visible' }] },
          { id: 'neg-blank', value: '', sources: [] },
        ],
      },
      {
        id: 'g-quote', page: 7, start: P7.length - 1, end: P7.length, marker: '□',
        kind: 'quote', note: '页末昏暗，是否右引号', crossPage: 8,
        candidates: [
          { id: 'q-continue', value: '', sources: [{ material: 'photo-p7', role: 'visible' }] },
          { id: 'q-close', value: '”', sources: [{ material: 'photo-p7', role: 'reads' }] },
        ],
      },
      {
        id: 'g-app', page: 8,
        start: P8.indexOf('□'), end: P8.indexOf('□') + 1, marker: '□',
        kind: 'appellation', note: '称谓沈校书中缺字',
        candidates: [
          { id: 'app-jiao', value: '校', sources: [
            { material: 'copy-jilu', role: 'copies' }, { material: 'photo-p8', role: 'visible' }] },
          { id: 'app-shi', value: '氏', sources: [{ material: 'copy-jilu', role: 'copies' }] },
          { id: 'app-fei', value: '斐', sources: [{ material: 'copy-jilu', role: 'copies' }] },
        ],
      },
    ],
    cues: [
      {
        start: P7.indexOf('“') + 1, end: P7.length + P8.indexOf('”'),
        speaker: 'AncientXu', world: 'documented', anchor: era,
      },
    ],
  };
}

const CHOICES = [
  { gap: 'g-neg', candidate: 'neg-wei' },
  { gap: 'g-quote', candidate: 'q-continue' },
  { gap: 'g-app', candidate: 'app-jiao' },
];

const V1 = {
  id: 'NotesV1', base: 'Frag008', revision: 1, parent: null as number | null,
  choices: CHOICES, note: '编校据抄本与照片的初版说明', editor: 'Beryl',
};
const V2 = {
  id: 'NotesV2', base: 'Frag008', revision: 2, parent: 1,
  choices: CHOICES,
  confirmations: [{ gap: 'g-app', candidate: 'app-jiao', material: 'rubbing-gapp', note: '新拓片见字形' }],
  note: '新拓片确认沈校书之校，仅补出处',
};

function seedWithVersions() {
  const desk = open();
  desk.putFragment(fixture());
  desk.putReadingVersion(V1);
  desk.putReadingVersion(V2);
  return desk;
}

test('残片底本登记页号与原始记号，候选依据按材质分级并拒绝越界引用', () => {
  const base = fragmentBase(fixture());
  assert.deepEqual(base.pages.map(page => page.page), [7, 8]);
  assert.deepEqual(base.gaps.map(gap => gap.id), ['g-neg', 'g-quote', 'g-app']);
  const app = base.gaps.find(gap => gap.id === 'g-app')!;
  assert.equal(app.marker, '□');
  assert.equal(P8.slice(app.start, app.end), '□');

  const compiled = compileReading(base, CHOICES, { registry: catalog() });
  assert.equal(compiled.gaps.find(g => g.id === 'g-app')!.choice.level, 'corroborated');
  assert.equal(compiled.gaps.find(g => g.id === 'g-neg')!.choice.level, 'suggested');
  const quoteGap = compiled.gaps.find(g => g.id === 'g-quote')!;
  assert.equal(quoteGap.choice.value, '');
  assert.equal(quoteGap.replacement, null);

  const markerMismatch = structuredClone(fixture()) as Record<string, unknown>;
  (markerMismatch.gaps as Array<Record<string, unknown>>)[0].marker = '缺';
  failure(() => fragmentBase(markerMismatch), 'marker-mismatch');

  const unknownMaterial = structuredClone(fixture()) as Record<string, unknown>;
  const gaps = unknownMaterial.gaps as Array<Record<string, unknown>>;
  const negCandidates = (gaps[0] as { candidates: Array<{ sources: Array<{ material: string }> }> }).candidates;
  negCandidates[0].sources[0].material = 'ghost-material';
  failure(() => fragmentBase(unknownMaterial), 'missing-material');

  const duplicate = structuredClone(fixture()) as Record<string, unknown>;
  const dupGaps = duplicate.gaps as Array<Record<string, unknown>>;
  const dupCandidates = dupGaps[0].candidates as Array<Record<string, unknown>>;
  dupCandidates.push({ id: 'neg-wei', value: '其他', sources: [] });
  failure(() => fragmentBase(duplicate), 'duplicate-candidate');
});

test('一致的补读解释重建文本，确定字与补读字各有沿页来源并正确归属', () => {
  const base = fragmentBase(fixture());
  const compiled = compileReading(base, CHOICES, { registry: catalog() });
  assert.equal(
    compiled.text,
    '一四七四年徐馆员修复木函。馆记载：“吾未登记卷册。次年吾收藏拓片。”徐澄登记新册。沈校书修葺旧函。',
  );
  assert.equal(compiled.coherent, true);
  assert.deepEqual(compiled.structuralIssues, []);

  for (const segment of compiled.segments) {
    const page = base.pages.find(item => item.page === segment.page)!;
    assert.equal(compiled.text.slice(segment.start, segment.end), segment.value);
    if (segment.origin === 'visible') {
      assert.equal(page.text.slice(segment.pageStart, segment.pageEnd), segment.value);
    } else {
      const gap = base.gaps.find(item => item.id === segment.gap)!;
      const candidate = gap.candidates.find(item => item.id === segment.candidate)!;
      assert.equal(candidate.value, segment.value);
    }
  }
  assert.deepEqual(
    compiled.segments.filter(s => s.origin === 'restored').map(s => [s.gap, s.value, s.level]),
    [['g-neg', '未', 'suggested'], ['g-app', '校', 'corroborated']],
  );

  const statements = compiled.analysis.statements;
  const collect = statements.find(s => s.verb === 'collect')!;
  assert.equal(collect.voice, 'documented');
  assert.equal(collect.subject?.person, 'AncientXu');
  assert.equal(collect.years?.first, 1475);
  const quotedRegister = statements.find(s => s.verb === 'register' && s.voice === 'documented')!;
  assert.equal(quotedRegister.position, 'negated');
  assert.equal(quotedRegister.subject?.person, 'AncientXu');
  const narrationFix = statements.find(s => s.evidence.includes('木函'))!;
  assert.equal(narrationFix.subject?.person, 'AncientXu');
  const appellationFix = statements.find(s => s.evidence.includes('旧函'))!;
  assert.equal(appellationFix.verb, 'restore');
  assert.equal(appellationFix.subject?.person, 'Fei');

  // 远离缺损的确定内容仍可按页检索；补读字与记号不进入可见检索。
  const wood = searchFragmentVisible(base, '木函');
  assert.equal(wood.length, 1);
  assert.equal(wood[0].page, 7);
  assert.equal(P7.slice(wood[0].start, wood[0].end), '木函');
  assert.equal(searchFragmentVisible(base, '拓片').length, 1);
  assert.equal(searchFragmentVisible(base, '沈校').length, 0);
  assert.equal(searchFragmentVisible(base, '沈书').length, 0);
  const shen = searchFragmentVisible(base, '沈');
  assert.equal(shen.length, 1);
  assert.equal(shen[0].page, 8);
});

test('枚举全部解释：跨页引号一致的才是可成立解释，归属分歧被保留而非合并', () => {
  const base = fragmentBase(fixture());
  const enumeration = enumerateReadings(base, catalog());
  assert.equal(enumeration.total, 18); // 3 × 2 × 3
  assert.equal(enumeration.viable, 9); // 否定词 3 × 引号续读 1 × 称谓 3
  for (const reading of enumeration.readings) {
    assert.ok(!reading.text.includes('□'));
    if (!reading.coherent) {
      assert.ok(reading.issues.some(issue => issue.code === 'unexpected-quote-close'));
    }
  }
  const collectDivergence = enumeration.divergences.find(d => d.verb === 'collect')!;
  assert.equal(collectDivergence.variants.length, 18);
  assert.ok(collectDivergence.attributionDiverges);
  const people = new Set(collectDivergence.variants.map(v => v.person));
  assert.ok(people.has('AncientXu') && people.has(null));
  const voices = new Set(collectDivergence.variants.map(v => v.voice));
  assert.ok(voices.has('documented') && voices.has('narration'));

  const appellationDivergence = enumeration.divergences.find(d => d.verb === 'restore' && d.page === 8)!;
  assert.ok(appellationDivergence.attributionDiverges);
  const appPeople = new Set(appellationDivergence.variants.map(v => v.person));
  assert.ok(appPeople.has('Fei') && appPeople.has(null));
});

test('新拓片编下一版说明只补出处；旧展册与人工复核按当时读法永久回放', () => {
  const desk = open();
  try {
    assert.equal(desk.putFragment(fixture()).created, true);
    assert.equal(desk.putFragment(fixture()).created, false);
    assert.equal(desk.putReadingVersion(V1).created, true);
    assert.equal(desk.putReadingVersion(V1).created, false);

    const doc1 = desk.document('Frag008', 1);
    assert.equal(doc1.analysis.statements.length, 5);
    const collect = doc1.evidence.find(e => e.statement.verb === 'collect' && e.statement.voice === 'documented')!;
    const review = {
      id: 'RevOld1', document: 'Frag008', revision: 1, statement: collect.statement.id,
      basis: collect.basis, action: 'accept' as const, note: '旧展册按当时确认读法回看',
    };
    assert.equal(desk.putReview(review).created, true);
    const oldEdition = { id: 'OldNotes', documents: [{ id: 'Frag008', revision: 1 }], reviews: ['RevOld1'] };
    const oldPut = desk.putEdition(oldEdition);
    assert.equal(desk.replay('OldNotes').evidenceDigest, oldPut.evidenceDigest);

    assert.equal(desk.putReadingVersion(V2).created, true);
    const delta = desk.fragmentCompare('Frag008', 1, 2);
    assert.equal(delta.provenanceOnly, true);
    assert.equal(delta.counts.provenanceOnly, 1);
    assert.deepEqual(delta.choicesChanged, []);
    assert.equal(delta.confirmationsAdded.length, 1);
    assert.equal(delta.claimChanges.length, 0);
    assert.equal(delta.editionDelta.changed.length, 0);

    // 旧展册不被新版覆盖，复核依据仍与 v1 指纹一致。
    assert.equal(desk.replay('OldNotes').evidenceDigest, oldPut.evidenceDigest);
    const oldSearch = desk.query('OldNotes', { text: '拓片' });
    assert.equal(oldSearch.total, 1);
    assert.equal(oldSearch.matches[0].row.revision, 1);

    desk.putEdition({ id: 'NewNotes', documents: [{ id: 'Frag008', revision: 2 }], reviews: [] });
    const newSearch = desk.query('NewNotes', { text: '沈校书' });
    assert.equal(newSearch.total, 1);
    assert.equal(newSearch.matches[0].row.revision, 2);

    const version2 = desk.readingVersion('Frag008', 2);
    assert.equal(version2.version.confirmations[0]?.material, 'rubbing-gapp');
    assert.equal(version2.thisCompiled.gaps.find(g => g.id === 'g-app')!.choice.level, 'confirmed');

    failure(() => desk.putReadingVersion({ ...V2, id: 'BadChain', revision: 3, parent: 1 }), 'invalid-parent');
    failure(() => desk.putReadingVersion({
      ...V1, id: 'PhotoConfirm',
      confirmations: [{ gap: 'g-app', candidate: 'app-jiao', material: 'photo-p7' }],
    }), 'confirmation-needs-rubbing');
    failure(() => desk.fragmentCompare('Frag008', 1, 9), 'missing-reading-version');
    failure(() => desk.putReadingVersion({
      ...V2, id: 'Incomplete', revision: 3, parent: 2, choices: [CHOICES[0]], confirmations: [],
    }), 'incomplete-reading');
  } finally {
    desk.close();
  }
});

test('残片证据包沿页核对可见与补读，并发现猜读被换成确定原字', () => {
  const desk = seedWithVersions();
  try {
    const base = desk.fragment('Frag008').fragment;
    const packet = desk.fragmentPackets('Frag008', { revision: 2 }).packets[0];
    const check = verifyFragmentPacket(packet, base);
    assert.equal(check.valid, true);
    assert.deepEqual(check.promotions, []);
    assert.equal(desk.verifyFragment(packet).valid, true);

    const page8 = packet.pages.find(page => page.page === 8)!;
    const appMark = page8.marks.find(mark => mark.gap === 'g-app')!;
    assert.equal(P8.slice(appMark.start, appMark.end), '□');

    // 人工把候选字换成另一个字：指纹、坐标与来源核对同时失败。
    const tampered = structuredClone(packet);
    const range = tampered.ranges.find(item => item.gap === 'g-app')!;
    range.value = '氏';
    tampered.text = tampered.text.replace('校', '氏');
    const tamperedCheck = verifyFragmentPacket(tampered);
    assert.equal(tamperedCheck.valid, false);
    assert.ok(tamperedCheck.promotions.some(p => p.code === 'candidate-substituted'));

    // 把仅获抄本/照片支持的猜读伪标为拓片确认的确定原字。
    const packetV1 = desk.fragmentPackets('Frag008', { revision: 1 }).packets[0];
    const forged = structuredClone(packetV1);
    const forgedRange = forged.ranges.find(item => item.gap === 'g-app')!;
    forgedRange.level = 'confirmed';
    const forgedGap = forged.gaps.find(gap => gap.id === 'g-app')!;
    forgedGap.confirmedBy = 'photo-p8';
    const forgedCheck = verifyFragmentPacket(forged);
    assert.equal(forgedCheck.valid, false);
    assert.ok(forgedCheck.promotions.some(p => p.code === 'unauthorized-confirmation'));

    const labelAudit = desk.fragmentAudit('Frag008', {
      revision: 2,
      export: { text: packet.text, labels: [{ start: range.start, end: range.end, origin: 'visible' }] },
    }) as unknown as { findings: Array<{ code: string }> };
    assert.ok(labelAudit.findings.some(f => f.code === 'guess-as-visible'));

    const textAudit = desk.fragmentAudit('Frag008', {
      revision: 2, export: { text: packet.text.replace('校', '斐') },
    }) as unknown as { findings: Array<{ code: string }> };
    assert.ok(textAudit.findings.some(f => f.code === 'candidate-substituted'));
  } finally {
    desk.close();
  }
});

test('缺损区上的人工标注计为 lacuna，不被当作底本漏检', () => {
  const desk = seedWithVersions();
  try {
    const packet = desk.fragmentPackets('Frag008', { revision: 2 }).packets[0];
    const jiaoStart = packet.text.indexOf('沈校书') + 1;
    const fixStart = packet.text.indexOf('修复');
    const report = desk.fragmentQuality('Frag008', {
      revision: 2,
      documents: [{ id: 'Frag008', revision: 2 }],
      marks: [
        {
          id: 'GoodFix', document: 'Frag008', revision: 2,
          trigger: { start: fixStart, end: fixStart + 2 },
          verb: 'restore', voice: 'narration', position: 'affirmed', person: 'AncientXu', years: era,
        },
        {
          id: 'LacunaJiao', document: 'Frag008', revision: 2,
          trigger: { start: jiaoStart, end: jiaoStart + 1 },
          verb: 'restore', voice: 'narration', position: 'affirmed', person: 'Fei', years: era,
        },
      ],
    });
    assert.deepEqual(report.missed.map(mark => mark.id), ['LacunaJiao']);
    assert.equal(report.lacuna.length, 1);
    assert.equal(report.lacuna[0]!.gap, 'g-app');
    assert.equal(report.adjusted.recall.denominator, 1);
    assert.equal(report.adjusted.recall.fraction, 1);
    assert.deepEqual(report.adjusted.missedAfterLacuna, []);
  } finally {
    desk.close();
  }
});

test('残片底本与补读版本可随原子 bundle 一次导入并直接进入展册检索', () => {
  const desk = open();
  try {
    const base = fragmentBase(fixture());
    const compiled = compileReading(base, CHOICES, { registry: catalog() });
    const fragDocument = {
      id: 'Frag008', revision: 1, parent: null, title: base.title,
      text: compiled.text, kind: 'archive' as const, lineage: 'Frag008',
      passages: [{ id: 'reading', start: 0, end: compiled.text.length,
        world: base.world, anchor: base.anchor, narrator: base.narrator }],
      cues: compiled.document.cues,
    };
    const bundle = {
      id: 'FragBundle',
      documents: [fragDocument],
      reviews: [],
      edition: { id: 'FragEdition', documents: [{ id: 'Frag008', revision: 1 }] },
      fragments: [fixture()],
      readingVersions: [V1],
    };
    const receipt = desk.import(bundle);
    assert.equal(receipt.created, true);
    assert.equal(receipt.evidence, 5);
    const again = desk.import(bundle);
    assert.equal(again.created, false);
    const found = desk.query('FragEdition', { text: '拓片' });
    assert.equal(found.total, 1);
    assert.equal(found.matches[0]!.row.document, 'Frag008');
    const packet = desk.fragmentPackets('Frag008', { revision: 1 }).packets[0];
    assert.equal(verifyFragmentPacket(packet, base).valid, true);
  } finally {
    desk.close();
  }
});

test('残片 HTTP 路由贯通登记、枚举、编译、版本、证据包与既有文稿读取', async t => {
  const desk = open();
  const server = exhibitServer(desk);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
    desk.close();
  });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const post = (path: string, payload: unknown) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });

  assert.equal((await post('/fragments', fixture())).status, 201);
  assert.equal((await post('/fragments', fixture())).status, 200);
  const read = await fetch(base + '/fragments/Frag008');
  assert.equal(read.status, 200);
  assert.equal((await read.json() as { fragment: { id: string } }).fragment.id, 'Frag008');

  const enumeration = await (await post('/fragments/Frag008/enumerate', {})).json() as { total: number; viable: number };
  assert.equal(enumeration.total, 18);
  assert.equal(enumeration.viable, 9);

  const compiled = await (await post('/fragments/Frag008/compile', { choices: CHOICES })).json() as { coherent: boolean };
  assert.equal(compiled.coherent, true);

  assert.equal((await post('/fragments/Frag008/search', { text: '木函' })).status, 200);
  const search = await (await post('/fragments/Frag008/search', { text: '木函' })).json() as { hits: Array<{ page: number }> };
  assert.equal(search.hits.length, 1);
  assert.equal(search.hits[0]!.page, 7);

  assert.equal((await post('/fragments/Frag008/versions', V1)).status, 201);
  assert.equal((await post('/fragments/Frag008/versions', V1)).status, 200);
  const versionRead = await fetch(base + '/fragments/Frag008/versions/1');
  assert.equal(versionRead.status, 200);

  const packets = await (await post('/fragments/Frag008/packets', { revision: 1 })).json() as {
    packets: Array<{ schema: string }>;
  };
  assert.equal(packets.packets[0]!.schema, 'fragment-packet-1');
  const verified = await post('/fragments/verify', packets.packets[0]);
  assert.equal(verified.status, 200);
  assert.equal((await verified.json() as { valid: boolean }).valid, true);
  const dispatched = await post('/verify', packets.packets[0]);
  assert.equal((await dispatched.json() as { valid: boolean }).valid, true);

  const document = await (await fetch(base + '/documents/Frag008/1')).json() as {
    analysis: { statements: unknown[] };
  };
  assert.equal(document.analysis.statements.length, 5);
});
