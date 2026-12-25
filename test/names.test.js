import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SidecarMatcher, dateFromName, knownYearFolder, parseArchiveName, safeName } from '../src/core/names.js';

const cases = [
  // file, sidecar, should match
  ['IMG_1.jpg', 'IMG_1.jpg.json', true],
  ['IMG_1.jpg', 'IMG_1.jpg.supplemental-metadata.json', true],
  ['MVIMG_20191230_232926.jpg', 'MVIMG_20191230_232926.jpg.supplemental-metadat.json', true],
  ['Screenshot_20231027_123303_Facebook.jpg', 'Screenshot_20231027_123303_Facebook.jpg.supple.json', true],
  ['Screenshot_20231027_123303_Facebook(1).jpg', 'Screenshot_20231027_123303_Facebook.jpg.supple(1).json', true],
  ['Screenshot_20231027_123303_Facebook-edited.jpg', 'Screenshot_20231027_123303_Facebook.jpg.supple.json', true],
  ['Screenshot_2024-08-31-00-53-48-647_com.snapchat.jpg', 'Screenshot_2024-08-31-00-53-48-647_com.snapcha.json', true],
  ['original_1d4caa6f-16c6-4c3d-901b-9387de10e528_P.jpg', 'original_1d4caa6f-16c6-4c3d-901b-9387de10e528_.json', true],
  ['05yqt21kruxwwlhhgrwrdyb6chhwszi9bqmzu16w0 2.jpg', '05yqt21kruxwwlhhgrwrdyb6chhwszi9bqmzu16w0 2.jp.json', true],
  ['Backyard_ceremony_wedding_photography_xxxxxxx_m(494).jpg', 'Backyard_ceremony_wedding_photography_xxxxxxx_(494).json', true],
  ['Backyard_ceremony_wedding_photography_xxxxxxx_m(185).jpg', 'Backyard_ceremony_wedding_photography_xxxxxxx_(494).json', false],
  ['DSC_1(1).JPG', 'DSC_1.JPG(1).json', true],
  ['DSC_1(1).JPG', 'DSC_1.JPG.supplemental-metadata(1).json', true],
  ['DSC_1(1).JPG', 'DSC_1.JPG.json', false],
  ['DSC_1.JPG', 'DSC_1.JPG(1).json', false],
  ['PXL_1(1).jpg', 'PXL_1(1).jpg.supplemental-metadata.json', true],
  ['IMG_2.MP4', 'IMG_2.HEIC.supplemental-metadata.json', true],
  ['IMG_2(1).MP4', 'IMG_2.HEIC.supplemental-metadata(1).json', true],
  ['IMG_2(1).MP4', 'IMG_2.HEIC.supplemental-metadata(2).json', false],
  ['PXL_3.MP', 'PXL_3.MP.jpg.supplemental-metadata.json', true],
  ['X-modifié.jpg', 'X.jpg.supplemental-metadata.json', true],
  ['X-編集済み.jpg', 'X.jpg.supplemental-metadata.json', true],
  ['X-edited(1).jpg', 'X.jpg.supplemental-metadata(1).json', true],
  ['223408930-edited.jpg', '223408930.supplemental-metadata.json', true],
  ['IMG_10.jpg', 'IMG_1.jpg.json', false],
];
for (const [file, json, want] of cases) {
  test(`${file} ${want ? 'uses' : 'ignores'} ${json}`, () => {
    assert.equal(new SidecarMatcher([json]).match(file), want ? json : null);
  });
}

test('a video keeps its own sidecar when it has one', () => {
  assert.equal(new SidecarMatcher(['A.HEIC.json', 'A.MP4.json']).match('A.MP4'), 'A.MP4.json');
});

test('year folders are told apart from albums, in several languages', () => {
  assert.equal(knownYearFolder('Photos from 2019'), 2019);
  assert.equal(knownYearFolder('Photos de 2019'), 2019);
  assert.equal(knownYearFolder('Fotos von 2019'), 2019);
  assert.equal(knownYearFolder('Summer 2019'), null);
});

test('zip names', () => {
  assert.deepEqual(parseArchiveName('takeout-20260102T030405Z-001.zip'), { set: '20260102T030405Z', exportId: '20260102T030405Z', part: 1 });
  assert.equal(parseArchiveName('takeout-20260102T030405Z-3-012 (1).zip').part, 12);
  assert.equal(parseArchiveName('holiday.zip'), null);
});

test('dates in names', () => {
  assert.equal(dateFromName('IMG_20190704_153012.jpg').getHours(), 15);
  assert.equal(dateFromName('IMG-20190704-WA0001.jpg').getMonth(), 6);
  assert.equal(dateFromName('Screenshot 2024-08-31 at 10.20.30.png').getSeconds(), 30);
  assert.equal(dateFromName('IMG_4488.jpg'), null);
  assert.equal(dateFromName('912019070412345.jpg'), null);
});

test('names are safe on every system', () => {
  assert.equal(safeName('a:b?.jpg'), 'a_b_.jpg');
  assert.equal(safeName('CON.jpg'), '_CON.jpg');
  assert.equal(safeName('..'), 'unnamed');
  assert.equal(safeName('../../x'), '_.._.._x');
  assert.ok(Buffer.byteLength(safeName(`${'é'.repeat(300)}.jpg`)) < 200);
});
