import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const LOCALES_DIR = path.resolve(process.cwd(), 'src', 'locales');

function flattenKeys(obj, prefix = '', out = new Set()) {
  for (const [key, value] of Object.entries(obj || {})) {
    if (key === '_meta') continue;
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenKeys(value, full, out);
    } else {
      out.add(full);
    }
  }
  return out;
}

describe('i18n-completeness: DE & EN Synchronitaet & Scan-Button-Labels', () => {
  const de = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'de.json'), 'utf-8'));
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en.json'), 'utf-8'));

  it('haelt alle Schluessel in de.json und en.json 1:1 synchron ohne fehlende Uebersetzungen', () => {
    const deKeys = flattenKeys(de);
    const enKeys = flattenKeys(en);

    const missingInEn = [...deKeys].filter((k) => !enKeys.has(k));
    const missingInDe = [...enKeys].filter((k) => !deKeys.has(k));

    assert.deepEqual(missingInEn, [], `Keys fehlen in en.json: ${missingInEn.join(', ')}`);
    assert.deepEqual(missingInDe, [], `Keys fehlen in de.json: ${missingInDe.join(', ')}`);
  });

  it('enthaelt die neuen klaren Beschriftungen der 4 Haupt-Scan-Buttons in DE und EN', () => {
    assert.equal(de.toolbar.checkAllUpdates, 'Auf Updates prüfen');
    assert.equal(de.toolbar.checkOnline, 'Nur Online');
    assert.equal(de.toolbar.checkArchive, 'Nur Archiv');
    assert.equal(de.toolbar.checkLocal, 'Nur PC');

    assert.equal(en.toolbar.checkAllUpdates, 'Check for updates');
    assert.equal(en.toolbar.checkOnline, 'Online only');
    assert.equal(en.toolbar.checkArchive, 'Archive only');
    assert.equal(en.toolbar.checkLocal, 'PC only');
  });
});
