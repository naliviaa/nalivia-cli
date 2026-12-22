import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { setup } from './helpers.js';

const zip = (files) => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
function pdf(text) {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj${body}endobj\n`; return at; });
  const xref = out.length;
  return `${out}xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
}
const cases = {
  'a.pdf': [pdf('Contrato numero 42'), /página 1 de 1[\s\S]*Contrato numero 42/],
  'a.docx': [zip({ 'word/document.xml': '<w:p><w:r><w:t>Olá &amp; tchau</w:t></w:r></w:p><w:p><w:t>Fim</w:t></w:p>' }), /1\tOlá & tchau\n2\tFim/],
  'a.xlsx': [zip({
    'xl/workbook.xml': '<sheets><sheet name="Vendas" sheetId="1"/></sheets>',
    'xl/sharedStrings.xml': '<sst><si><t>Total</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"/><c r="C1"><f>SUM(1,2)</f><v>3</v></c></row>',
  }), /Vendas[\s\S]*A1: Total \| C1: 3 \(=SUM\(1,2\)\)/],
  'a.pptx': [zip({ 'ppt/slides/slide10.xml': '<a:p><a:t>dez</a:t></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:t>dois</a:t></a:p>' }), /slide 1\]\n2\tdois[\s\S]*dez/],
  'a.zip': [zip({ 'foto.txt': 'abc' }), /foto\.txt \(3 bytes\)/],
  'a.bin': [Buffer.concat([Buffer.from([1, 0, 255, 3]), Buffer.from('versao secreta'), Buffer.from([0, 0])]), /01 00 ff 03[\s\S]*versao secreta/],
  'latin.txt': [Buffer.from('linha um\nação', 'latin1'), /1\tlinha um\n2\tação/],
  'utf16.txt': [Buffer.from('\ufeffação', 'utf16le'), /1\tação/],
};
for (const [name, [content, expected]] of Object.entries(cases)) {
  test(`lê ${name}`, async (t) => {
    const { app, project } = setup(t);
    fs.writeFileSync(path.join(project, name), content);
    const r = await app.registry.execute('read_file', { path: name });
    assert.ok(r.ok, r.content);
    assert.match(r.content, expected);
  });
}
test('imagem vai para o modelo de visão uma vez só', async (t) => {
  const { app, project, llm } = setup(t);
  let calls = 0;
  llm.describeImage = async (data, question) => { calls += 1; assert.equal(question, 'cor?'); return `gato ${data.length}`; };
  fs.writeFileSync(path.join(project, 'a.png'), Buffer.from('\u0089PNG\r\n', 'latin1'));
  for (let i = 0; i < 2; i += 1) assert.match((await app.registry.execute('read_file', { path: 'a.png', question: 'cor?' })).content, /gato 8/);
  assert.equal(calls, 1);
});
test('pesquisa dentro de um documento indicado', async (t) => {
  const { app, project } = setup(t);
  fs.writeFileSync(path.join(project, 'a.docx'), cases['a.docx'][0]);
  assert.match((await app.registry.execute('search_text', { text: 'tchau', path: 'a.docx' })).content, /a\.docx:1: Olá & tchau/);
});
test('binário não pode ser sobrescrito como texto', async (t) => {
  const { app, project } = setup(t, { confirm: async () => 'yes' });
  fs.writeFileSync(path.join(project, 'a.zip'), cases['a.zip'][0]);
  assert.match((await app.registry.execute('write_file', { path: 'a.zip', content: 'x' })).content, /binário/);
  assert.deepEqual(fs.readFileSync(path.join(project, 'a.zip')), Buffer.from(cases['a.zip'][0]));
});
