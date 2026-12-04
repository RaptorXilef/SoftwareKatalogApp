import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractBetweenAll, extractLinkFromHtml, extractVersionFromHtml } from '../src/shared/web-scraper-logic.ts';

describe('web-scraper-logic: extractVersionFromHtml & extractLinkFromHtml', () => {
  it('prüft alle Präfix/Suffix-Vorkommen und überspringt irrelevante erste Treffer ohne Versionsnummer', () => {
    const html = `
      <html>
        <head><title>App</title></head>
        <body>
          <nav><span class="badge">Neu</span><span class="badge">Kostenlos</span></nav>
          <main><p>Aktuelle Version: <span class="badge">4.2.15</span> verfügbar</p></main>
        </body>
      </html>
    `;
    const candidates = extractBetweenAll(html, '<span class="badge">', '</span>');
    assert.deepEqual(candidates, ['Neu', 'Kostenlos', '4.2.15']);
    assert.equal(extractVersionFromHtml(html, '<span class="badge">', '</span>'), '4.2.15');
  });

  it('erkennt 1-, 2-, 3- und 4-stellige Versionen trotz Quotes-, Whitespace- und Attribut-Abweichungen', () => {
    const serverHtml = `
      <body>
        <div id='dl' class='ver-box'>Current&nbsp;Release:&nbsp;<strong>1.3.4.21</strong> (x64)</div>
      </body>
    `;
    const domPrefix = '<div class="ver-box" id="dl">Current Release: <strong>';
    const domSuffix = '</strong> (x64)</div>';
    assert.equal(extractVersionFromHtml(serverHtml, domPrefix, domSuffix), '1.3.4.21');

    const singleDigitHtml = '<body><p>Major Version: <b>5</b></p></body>';
    assert.equal(extractVersionFromHtml(singleDigitHtml, 'Major Version: <b>', '</b>'), '5');

    const twoPartHtml = '<body><a href="/release/2.10/download">Release 2.10</a></body>';
    assert.equal(extractVersionFromHtml(twoPartHtml, 'href="/release/2.9/download">Release ', '</a>'), '2.10');
  });

  it('extrahiert Download-Links sauber ohne Anker oder javascript:-Links', () => {
    const html = `
      <body>
        <a class="dl" href="#top">Top</a>
        <a class="dl" href="/files/setup-4.2.1.exe">Download</a>
      </body>
    `;
    assert.equal(extractLinkFromHtml(html, '<a class="dl" href="', '">'), '/files/setup-4.2.1.exe');
  });

  it('bewahrt Revisions-Buchstaben wie 2609b und 1805b in HTML, Tabellen und Download-Links vollstaendig', () => {
    // 1. Seite listet neuen Release 2609b ueber dem alten Release 2609; Praefix enthielt alte numerische Version 2512
    const dolphinHtml = `
      <body>
        <table>
          <tr>
            <td class="version">2609b</td>
            <td><a href="/releases/2609b/dolphin-2609b-x64.7z">Windows x64</a></td>
          </tr>
          <tr>
            <td class="version">2609</td>
            <td><a href="/releases/2609/dolphin-2609-x64.7z">Windows x64</a></td>
          </tr>
        </table>
      </body>
    `;
    assert.equal(extractVersionFromHtml(dolphinHtml, '<td class="version">', '</td>'), '2609b');
    assert.equal(extractVersionFromHtml(dolphinHtml, '/releases/2512/dolphin-', '-x64.7z'), '2609b');
    assert.equal(extractVersionFromHtml(dolphinHtml, '/releases/2609a/dolphin-', '-x64.7z'), '2609b');

    // 2. Leeres Suffix mit nachfolgendem Klartext / Datum darf 2609b nicht verwerfen oder abschneiden
    const releaseBannerHtml = '<body><div class="ver">Dolphin 2609b (released 2026-09-12)</div></body>';
    assert.equal(extractVersionFromHtml(releaseBannerHtml, 'Dolphin ', ''), '2609b');

    // 3. Firmware-Webseite mit 1805b im Link und Text
    const firmwareHtml = '<body><a href="/fw/EOS_R6_1805b.7z">Firmware 1805b</a></body>';
    assert.equal(extractVersionFromHtml(firmwareHtml, 'Firmware ', '</a>'), '1805b');
    assert.equal(extractVersionFromHtml(firmwareHtml, 'href="/fw/EOS_R6_', '.7z"'), '1805b');
  });
});
