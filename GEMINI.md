# Projektregeln: Software Katalog & Paketmanager

## Tech-Stack & Architektur

- Electron 45 + electron-vite + natives JavaScript (ES-Module) sowie striktes TypeScript (`.ts` mit `erasableSyntaxOnly: true`, ohne `any`) in `src/shared/`, `src/preload/`, `src/main/` und `src/renderer/` (KEIN React/Vue/SCSS).
- Natives CSS mit `@layer base, layout, components, modals;`, CSS-Nesting und `color-mix()`.
- KEIN `!important` in CSS und keine absteigende Selektor-Spezifität (`noDescendingSpecificity`).
- Laufzeitdaten liegen ausschließlich in `data/` (`config.json`, `catalog.json`, `bundles.json`, `scan.lock`), niemals im Projektstamm.
- Lokaler PC-State und Provider-Cache liegen in `app.getPath('userData')`.
- Medien im Renderer werden ausschließlich über das `catalog-media://`-Protokoll geladen.
- Drag & Drop nutzt `window.electronAPI.getFilePath(file)` (via `webUtils.getPathForFile`).
- Statische Hintergrundprüfung erfolgt über `tsconfig.json` (`checkJs: true` für Bestands-`.js`), `tsconfig.strict.json` (striktes Node/Main/Preload/Shared/Tests ohne DOM) und `tsconfig.renderer.json` (strikter DOM-Renderer inkl. `src/renderer/global.d.ts` ohne Node-Globals).
- **Boy-Scout-Regel für TypeScript:** Neue Dateien in `src/shared/`, `src/main/`, `src/preload/` und `src/renderer/` immer direkt in striktem `.ts` anlegen (`erasableSyntaxOnly: true`, kein `any`). Große Bestands-`.js`-Dateien im Renderer (`detail-modal.js`, `settings-modal.js`, `main.js` etc.) schrittweise nach `.ts` migrieren, wenn sie für ein größeres Feature oder Refactoring angefasst werden - oder neue Teil-Logik direkt als `.ts`-Modul auslagern.

## Sicherheit & UX

- Strikte CSP: niemals Inline-Event-Handler (`onclick=`, `oninput=`) in HTML-Templates verwenden.
- HTML aus Rich-Text oder Markdown immer mit `DOMPurify` (`src/renderer/utils/sanitize.ts`) bereinigen.
- Keine blockierenden `alert()`, `confirm()` oder `prompt()` verwenden - nutze `showToast()` oder In-App-Modals.
- Begrifflichkeit im gesamten UI: Konsequent **"Archiv"** statt "NAS" verwenden.
- **Konsequente Mehrsprachigkeit (i18n):** Alle neuen sichtbaren UI-Texte muessen zwingend ueber `t(...)` (bzw. `data-i18n*`) laufen und immer gleichzeitig in `src/locales/en.json` und `src/locales/de.json` gepflegt werden (keine hartcodierten UI-Texte).
- Alle langlaufenden Vorgänge über `src/main/jobs.ts` (parallele, abbrechbare Jobs) abwickeln.
- Silent-Install ist IMMER opt-in. Standard bleibt interaktiv (Adware-Schutz).
- Der Archiv-Aufräumer läuft niemals automatisch und fasst weder `_last`-Ordner noch Programme mit `keepAllVersions: true` an.

## Paketmanager, CLI & Windows-Spezifika

- **Sichere Prozess-Ausführung:** Verwende für CLI-Aufrufe immer `execFile` oder `spawn` mit explizitem Argument-Array (`shell: false`, `windowsHide: true`) - niemals `exec()` mit zusammengesetzten Strings (Schutz vor Command-Injection und Leerzeichen-Fehlern in Windows-Pfaden).
- **UTF-8-Encoding erzwingen:** Stelle bei PowerShell- und CLI-Aufrufen unter Windows sicher, dass die Ausgabe sauber als UTF-8 gelesen wird (`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`).
- **Tests ohne System-Seiteneffekte:** Unit-Tests in `tests/` dürfen niemals echte Paketmanager auf dem Host-System installieren, deinstallieren oder UAC-Dialoge auslösen - CLI-Aufrufe und Dateisystem-Checks müssen über Dependency Injection oder Mocks getestet werden.
- **IPC-Grenze einhalten:** Neue Backend-Funktionen immer sauber über `ipcMain.handle`, `src/shared/ipc-contract.ts` und `contextBridge` in `src/preload/index.ts` exponieren (`contextIsolation: true`, `nodeIntegration: false`).

## Qualitätssicherung nach jeder Aufgabe

- Nach jeder Codeänderung zwingend **einzeln nacheinander** `npm run fix:biome`, `npm run chk:biome`, `npm run typecheck`, `npm test` und `npm run build:vite` ausführen und alle Fehler/Warnungen beheben.
- Neue Logik in `src/shared/` und neue Provider-/Lifecycle-Logik immer mit Unit-Tests in `tests/` (`node:test`) absichern.
- Am Ende jeder Aufgabe eine Git-Commit-Message im Format `feat/fix/refactor(scope): ...` mit `[EN]`- und `[DE]`-Erklärung vorschlagen.
- Verwende in Code, Kommentaren, UI-Texten und Commit-Messages ausschließlich ASCII-Bindestriche (`-`) statt typografischer Gedankenstriche (En-Dash/Em-Dash).
- Verwende in Code, Kommentaren, UI-Texten und Commit-Messages ausschließlich gerade Anführungszeichen (`"` oder `'`) statt typografischer Anführungszeichen.

## Console und Terminal

- **Integrierte Tools bevorzugen:** Nutze für das Auflisten von Verzeichnissen, Lesen von Dateien und Durchsuchen von Code ausschließlich deine integrierten File-Search-, Read- und Grep-Tools - niemals PowerShell- oder Shell-Befehle (`Get-ChildItem`, `Select-String`, `Get-Content`, `cat`, `ls`).
- **Keine Befehlsverkettung:** Führe im Terminal immer nur **einen einzelnen Befehl pro Aufruf** aus. Verkette Befehle niemals mit `;`, `&&`, `||` oder Pipes (`|`), damit die Sicherheits-Allowlist zuverlässig greift.
