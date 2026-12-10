# Changelog

## [1.43.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.43.0...v1.43.1) (2026-12-10)

### 🐛 Bug Fixes

* **installer:** prevent inherited-handle hangs and add progress bar recovery controls ([10f0091](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/10f00915a80d700fc68a7c213f750099907a95b9))

### 🧹 Chore / Maintenance

* **deps:** specify Node.js and npm engine requirements ([330a943](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/330a9431f972d12e0949efc1fcafc9019f5098db))

## [1.43.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.42.0...v1.43.0) (2026-12-07)

### 🚀 Features

* **dev:** relocate backups to safe app folder and add project sorting, icons, and reusable types ([74b0342](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/74b0342fb16bd3d075c3a3f1da7d68d1e55a5a13))

## [1.42.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.41.0...v1.42.0) (2026-12-07)

### 🚀 Features

* **dev-graph:** add 600% cursor zoom, fullscreen overlay, and synchronized SVG legend ([a97e9ed](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a97e9ed7df65aeea23a9229ee600a2bda8589016))
* **dev:** add automatic manifest backups, 1-click rollback, update staging cart, and dry-run preview ([eaedb77](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/eaedb77feaf4861e1ab9cb0102bbf62b2167e36e))
* **dev:** add live console, manager filter, project actions, and Composer vendor sync audit ([d23e985](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d23e985f258e88eba33efff707c6965abafea692))
* **dev:** add manifest scripts runner, overrides editor, and scope advisor ([a067e85](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a067e858095295c41074c681021752ae857fc26e))

### 🐛 Bug Fixes

* **dev-console:** prevent false-positive error diagnostics on test and script output ([ad6bca7](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ad6bca7362b60b2e5f7395a59d181ce1db9d8dbd))

### 🧹 Chore / Maintenance

* update some node.js packages ([0ab28a5](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0ab28a5a5b4c567b2527a9ac25b02a0ba798785c))

## [1.41.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.40.3...v1.41.0) (2026-12-06)

### 🚀 Features

* **ui,config:** add action tooltips, fix winget matcher icon, make progress bars sticky, and make archive path optional ([b613d9f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b613d9f5a116c27789a7aef3537f62e51bbbc8ed))

## [1.40.3](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.40.2...v1.40.3) (2026-12-06)

### 🐛 Bug Fixes

* **matching,scan:** separate side-by-side architectures, prevent duplicate packageId updates, and refresh full PC inventory on update check ([9857cad](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9857cad2191e13b86d4039b8d576596e09a319da))
* **winget,archive:** support special-char Winget IDs and allow removing or editing archive bindings ([b1a5cb1](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b1a5cb1e66c0807312c30cec936e8fea40fc37a3))

## [1.40.2](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.40.1...v1.40.2) (2026-12-06)

### 🐛 Bug Fixes

* **updater:** reuse verified downloaded updates and wait for Windows file unlock before launching setup ([c52b05c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c52b05cbb84c537783cb43280fa3ea4f2a823a5f))

## [1.40.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.40.0...v1.40.1) (2026-12-06)

### 🐛 Bug Fixes

* **nsis:** resolve warning 6040, add 2s pre-wait loop, and shorten updater quit delay ([bea4738](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/bea473897f3676f4fab321a18186b10cf6ee7b44))

### ⚙️ Refactoring

* **updater:** replace PowerShell app updater with shell handover and harden NSIS running-app check ([6a80d9c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/6a80d9c8e2081da1e12a5a59fda1f28fbc8a5823))

## [1.40.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.39.0...v1.40.0) (2026-12-05)

### 🚀 Features

* **archive:** add safe automatic meta.json enrichment with read-only fallback ([87df92b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/87df92b5940c867caee92654d511fd8df9f82208))
* **onboarding:** add smart folder onboarding with providerPriority precedence and folder display name cleanup ([b4fc9b3](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b4fc9b3a0fe81ea9ec5b1d697287134c02c7464c))

### 🐛 Bug Fixes

* **core:** refine short registry versions, support 1805b/.7z/.rar and harden tray hibernate ([879017e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/879017eabc135535d440b29b3b24ecd4719578d9))
* **versions:** preserve revision letters like 2609b and stop Speccy archive zip update loop ([c76f347](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c76f347375e3febbb6cd3d5f0af525b6ecf023bb))

### ⚙️ Refactoring

* **backend:** complete strict TypeScript migration for dev-projects, elevated-worker, and scanner ([0e3df0f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0e3df0f0b456468f57c278c272e78dd38ab48766))

## [1.39.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.38.2...v1.39.0) (2026-12-03)

### 🚀 Features

* **updates:** fix renderer TS diagnostics and harden atomic uninstallFirst update queue ([ae03404](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ae03404db84db51d624968f62f713532c65d13b7))

## [1.38.2](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.38.1...v1.38.2) (2026-12-03)

### ⚙️ Refactoring

* **renderer:** migrate renderer state and core helpers to strict typescript ([c62aac2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c62aac276362733b1f7021a9094bbe2da94950ee))

## [1.38.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.38.0...v1.38.1) (2026-12-03)

### ⚙️ Refactoring

* **main:** migrate core main-process services and index entrypoint to strict TypeScript ([371d5de](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/371d5de7c7a81174dc9324039f4866502ada27cd))
* **main:** migrate providers and web-updater to strict TypeScript and split windows-tools into 4 modules ([a424cf2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a424cf2adc7c5fb667f4d06e28a24c83c0abf7e1))

## [1.38.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.37.0...v1.38.0) (2026-12-03)

### 🚀 Features

* **core:** add tray window hibernation, cache caps, and incremental TypeScript IPC contract ([c7afe14](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c7afe14c8e3a800f3e8d58e0aeac93a41cf103d1))

### 🐛 Bug Fixes

* **types:** annotate Record index types for providers-search and fetch-software-metadata ([e652d39](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/e652d39d0cb3184fbfb90575d50fcfac5097e84f))

### ⚙️ Refactoring

* **typescript:** migrate all src/shared modules and complete 100% typed IPC bridge (Etappe 2A) ([042ef00](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/042ef00629d4516e0068aa7d1b4432b1e20b6e39))

## [1.37.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.36.0...v1.37.0) (2026-12-02)

### 🚀 Features

* **core:** harden file storage, subprocesses, binary integrity, logging, and golden-file tests ([7664331](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/766433136d303a73627cb8e046bfa24479f00433))

### 🐛 Bug Fixes

* **perf:** eliminate UI freezes during PC scan and full update checks ([28d166a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/28d166ae675378542ce99dea0203f16a07cfc2e6))

## [1.36.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.35.0...v1.36.0) (2026-12-02)

### 🚀 Features

* **providers:** add multi-provider update resolution, priority strategy and automatic archive recognition ([4c24cd0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4c24cd0325a05cf01d374d4312d5c6edb0a7380e))

### 🐛 Bug Fixes

* **scan:** isolate PC-only scan from online checks, rename scan buttons and harden multi-provider execution ([97de9a0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/97de9a06990f41b8c8aca3a4f7998d05943b8ff6))

## [1.35.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.34.1...v1.35.0) (2026-12-02)

### 🚀 Features

* **ui:** add switchable table view for Updates, Installed and Archive tabs ([5856f6f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5856f6f60a9f49682885ea710889c1a03bdea332))
* **ui:** reorganize settings, add toolbar view toggle, cross-tab filters, and update mode prompts ([1c32717](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1c327171af975a04624c1d79a41eba552de3ecb5))
* **updates:** add uninstall and clean-reinstall options to updates context menu ([9921c46](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9921c46ac68dadbb71009a5e79fe28c13b21b223))

### 🐛 Bug Fixes

* **deps:** resolve high-severity vulnerability in tar via npm overrides ([a519ba0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a519ba0f966c8208542e4500227746a8c9bb9a85))
* **tray:** align background updater and tray tooltip update count with updates tab ([b9d24db](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b9d24dbdf5196d72eb1a9609dff2e4883245e0e1))

## [1.34.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.34.0...v1.34.1) (2026-11-30)

### 🐛 Bug Fixes

* **tray:** Sync system tray tooltip live with detected update count from main view ([2a1eee7](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2a1eee7ad775fa8c3e841bfaad4b6a8f9a050d74))

### 🧹 Chore / Maintenance

* update vite und node ([2c05303](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2c053033ed08bd5791c62f755dbd90a9eaaa8332))

## [1.34.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.33.0...v1.34.0) (2026-11-29)

### 🚀 Features

* **nsis,config:** Add optional user-data removal to uninstaller and automatic settings backup/restore ([fe369b1](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/fe369b16abe70e2613bf37b2914e11ef3dd7fc8d))

### 🐛 Bug Fixes

* **nsis:** Clean up temp/cache folders on uninstall and notify Start Menu shell refresh ([98aaab0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/98aaab0c9cb689a31bdc0c20d32e23d10124d2e4))
* **nsis:** Define custom shortcut page functions inside customPageAfterChangeDir macro ([6e4fa86](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/6e4fa867e487e4ff3db21fa7425ea7418d616888))
* **nsis:** Guard installer-only NSIS variables and macros from uninstaller pass ([ba7d1af](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ba7d1affef01d45856ccdc0438748ca37ebc9f15))
* **updater,nsis,icon,ui:** Add dismissible app update banner, fix detached self-updater, add NSIS shortcut checkboxes, and refresh Windows taskbar icon ([2ca5472](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2ca54726f771b8cd42c8fe758601af1b1b28862d))
* **updater,tests:** Fix TS2810 Promise typing in app-updater.js and update PowerShell script test assertions ([5b9082a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5b9082a78736407327a4d035d60f802ebddad891))

### ⚙️ Refactoring

* **providers:** Replace redundant dynamic imports with static imports in npm and PyPI providers ([472d311](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/472d3116f4bdd95bcec496dabc034b11a85f628b)), closes [#7](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/7)
* **shared:** Replace node:path imports with pure-JS path helpers for browser compatibility ([7de9e4f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7de9e4f723b8d86017e48662a9877b603c61a47b))

### 📚 Dokumentation

* Add GUI screenshot to README ([ea8bf51](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ea8bf51d649e3bb614240026a419decd9707969c))

## [1.33.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.32.0...v1.33.0) (2026-11-28)

### 🚀 Features

* **ignore-list:** Split ignored updates into personal (%APPDATA%) and global Admin (data/) lists ([a455d0c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a455d0c9839bb577a92eaa1ff84fe2789d4dab49))
* **startup,settings:** Add scanOnStartup toggle and restore cached PC update snapshot on startup ([d0ba99d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d0ba99d6f9806f803678e5b09e10b7efb33167ba))
* **startup,storage:** Persist PC-specific installed/update snapshot in AppData and add scanOnStartup setting ([98f9c3f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/98f9c3f7e9f3ca3f21f4d951feedbc0ba18a62b5))
* **storage,cache:** Move user-specific data to AppData and add resized local archive icon cache ([f7c1b09](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f7c1b09a8f216277224b7861e8ddb094e28156f2))

### 🐛 Bug Fixes

* **tests,types,lint:** Fix mock-electron nativeImage import, Biome optional chain warning, and JSDoc type narrowing ([60b86ea](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/60b86ead41813839186738e5d74f37bcb45ac0a5))

## [1.32.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.31.3...v1.32.0) (2026-11-27)

### 🚀 Features

* **detail,bundles,icons:** Add update source selector in Detail modal and display package icons across Bundle Editor and Discover ([9b2e01a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9b2e01a4610328471adb47f26ac3bc82a3f6b430)), closes [#1](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/1) [#2](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/2)
* **edit-modal:** Display package manager icons in Online-Updates search results ([f4ba793](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f4ba7932eb3566ccea47d04ae4e197216bd7abcb))
* **icons:** Display package manager icons in Discover results and Bundle Runner ([1e916c4](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1e916c481cf763effe6fa05b8a27227c0573721b)), references [#2](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/2) [#1](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/1)
* **updates,web-scraper:** Add Updates tab scope switcher and harden webpage version extraction ([759a792](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/759a79267c78a8ed12d13518009a9cf39d7db1a9)), closes [#5](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/5), references [#6](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/6)

### 🐛 Bug Fixes

* **cache,dialogs,types:** persist icon cache in data dir, default archive folder picker, and fix TS checks ([2c6af30](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2c6af30f6fe90cb5c43d52151775ccb8299c2478)), closes [#4](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/4) [#3](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/3)
* **cache,updates,sort:** Persist icon cache in data dir, prevent false Winget/MS Store updates, and sort versions numerically ([bf953c0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/bf953c0ee80b4e16d7fdb1882214e22e3fad2b33)), closes [#6](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/6), references [#4](https://github.com/RaptorXilef/SoftwareKatalogApp/issues/4)
* **icon:** Decode PNG frame from icon.ico for Windows taskbar icon and isolate dev AppUserModelId ([c8a8028](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c8a80280a35c9f0ab82bb7fcf633fd38c95fa261))
* **version,nvm:** Support 1-4 segment versions and sort NVM versions numerically ([d045354](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d045354c366192d08ddf54629d994d0a68e97cae))

## [1.31.3](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.31.2...v1.31.3) (2026-11-25)

### 🧹 Chore / Maintenance

* fix som formats ([525ebcb](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/525ebcb96f9c5a5faf35308ea77590d3aa0fc670))
* URL zur englischen Fassung der README in der deutschen Fassung korrigiert ([c169d1c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c169d1c3bd16a3a08911a95fc1d688a3dfc66c9b))

## [1.31.2](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.31.1...v1.31.2) (2026-11-25)

### 📚 Dokumentation

* **readme,license:** Overhaul documentation and adopt PolyForm Noncommercial dual-licensing ([00528da](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/00528da4ac5c32beb41e0f4cc747e8a566416ac4))

## [1.31.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.31.0...v1.31.1) (2026-11-25)

### 🐛 Bug Fixes

* **deps:** Resolve minimatch vulnerability via overrides and upgrade electron-builder ([69ffb7b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/69ffb7bf00763a0722b18a3d73bf97c63603914b))

## [1.31.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.30.0...v1.31.0) (2026-11-25)

### 🚀 Features

* **dev,detail,icons:** add DEV dependency views & SemVer tiers, fix version selection & taskbar icon, persist icon cache ([989548a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/989548aa60843cfd45462fae376249177e3cba7d))

## [1.30.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.29.0...v1.30.0) (2026-11-25)

### 🚀 Features

* **dev-projects:** add backend for local dev project and package management ([c0834d5](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c0834d5cc6116c01785fa94d33f16c48bb503c44))
* **dev:** Add DEV main tab, project overview cards, and 5-tab project workspace UI ([f1b7e53](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f1b7e53575cdf33311c6789d60d43cd9bbc4e796))
* **dev:** add DEV main tab, project overview cards, and workspace UI ([f9eae82](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f9eae82d6cb2717daed37cd5568370a8eaa17243))
* **dev:** add project-local dev bundles and header quick actions ([9f9c4aa](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9f9c4aaf04dc00ca9758e618365407f746d5356d))

## [1.29.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.28.1...v1.29.0) (2026-11-24)

### 🚀 Features

* **i18n:** add multi-language core, wave 1 UI migration, and fix Windows taskbar icon ([ea8dc22](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ea8dc2252736601e47ca87c95752cd0a1d8c59ef))
* **i18n:** complete app-wide localization, live switching, contributor guide, and strict i18n tests ([a345f03](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a345f030be9d9f9e36972fceebb2694f60fc63d8))

## [1.28.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.28.0...v1.28.1) (2026-11-24)

### 🐛 Bug Fixes

* **build:** bundle scanner.mjs as standalone ESM for packaged builds ([d8ed49e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d8ed49e9434cd18320619e5b7cadcc895756de6d))

## [1.28.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.27.0...v1.28.0) (2026-11-24)

### 🚀 Features

* **background:** add system tray, dual autostart, notifications, and elevated silent auto-updates ([15c6f8e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/15c6f8e1545373e6d41f823da2e535769343a964))

### 🐛 Bug Fixes

* **tray:** minimize to tray by default, add tray version/settings menu, and configurable tab sort defaults ([18664e2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/18664e20474608a11246fe10279b595fa17431ff))

## [1.27.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.26.0...v1.27.0) (2026-11-24)

### 🚀 Features

* **installer:** add Windows NSIS installer, install-mode data path fallback and arch-aware self-updater ([24d47a0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/24d47a0a6a1eb45f95108b34aea896c41efaf80a))
* **policy:** implement whitelist/blacklist and silent-only access policies ([9b436dc](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9b436dc40cf265d7ac43ad4cbde1b197fbc1836d))
* **updates,settings:** show live provider scan progress and save policies from settings footer ([46e8ed4](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/46e8ed483ae527071101d7f4fd383219216fac90))

## [1.26.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.25.0...v1.26.0) (2026-11-24)

### 🚀 Features

* **auth:** add optional scrypt admin authentication and HKLM policy protection ([7c57841](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7c57841ec265d6d42da69176cb4c41ce88b40a02))

## [1.25.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.24.1...v1.25.0) (2026-11-24)

### 🚀 Features

* **admin:** add session-based elevated helper mode to avoid repeated UAC prompts ([78feff6](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/78feff612830d9cd8405e4bf9de9f3fe8122e9ba))
* **providers:** generalize archive linking and add per-provider source management ([e033725](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/e033725c8dfdc5aec76bb1d3b170fe864baa22e1))
* **updates:** add persistent update ignore list and updates-tab context menu ([828ab93](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/828ab93e2908db19a49049db60390b7df00432db))

### 🐛 Bug Fixes

* **admin:** replace missing ps1 worker with node elevated worker and eliminate DEP0190 warnings ([9933a78](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9933a780bd4ab41b77b35bc1e1cfe6e4ae12abd6))

### ⚙️ Refactoring

* **settings:** organize settings modal into 6 tabs and defer provider toggle saving ([24b9c99](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/24b9c9988e3504e752cb9b84e4fdad73e3e246c9))

## [1.24.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.24.0...v1.24.1) (2026-11-24)

### 🐛 Bug Fixes

* **providers:** resolve NVM/MS-Store updates, app display names, and live card icons ([c95394d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c95394d387116742d7eee48b898027a7439edf1f))

## [1.24.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.23.0...v1.24.0) (2026-11-24)

### 🚀 Features

* **providers:** add npm, bun, nvm, pnpm and composer providers with full update and bundle support ([a4e27d4](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a4e27d470dd8451ddfb649f27c614631903b7a4a))
* **providers:** add pip, uv, cargo, vcpkg, dotnet, pwsh7 and pwsh5 providers ([897226f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/897226f4f5a7cd3384c46f65e74e5d045112e4ee))
* **providers:** add provider lifecycle management, cli runner and settings UI ([ac9f6f9](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ac9f6f9d98ab3cd8536fe48fbcda5e40152e42b1))
* **providers:** add Scoop, Chocolatey, MS Store and MSI Windows providers ([de44c58](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/de44c58c7c9770fbfae39bc0f75658525c585068))

### 🧹 Chore / Maintenance

* add GEMINI.md and Antigravity (test work with KI) ([22c3ef6](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/22c3ef63332128702fa805924558eb3dd6bc8b7b))

## [1.23.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.22.0...v1.23.0) (2026-11-24)

### 🚀 Features

* **archive:** support prioritized multi-root archive paths and fix reported diagnostics ([a45b17c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a45b17c7ebad0aa459c7a0c37d6ecd0bcb5fff90))
* **bundles:** implement software bundles service, PC snapshot, and execution queue ([6dffaed](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/6dffaed072078354ccf870d4f2c8ad714768c3d1))
* **installer:** add installer type detection, opt-in silent install and adware protection ([2dbcf0d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2dbcf0d4198decb14bf0ba75d3abe357193db3e1))
* **modals:** unify detail modal across origins and add archive collision & provider settings ([c3bc757](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c3bc757e55044b864faef8c5a42180d19d4cbb2d))
* **power-tools:** add winget archive matcher, batch updates, and manual archive cleaner ([2b98e29](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2b98e294882f2db39d9ca7bfa1742e6721e67e29))
* **providers:** add provider registry, winget offline cache, PC scanner and archive linker ([f4eb8ce](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f4eb8cec63ac82ce512fa37f440a8b22f13f1aa8))
* **queue:** add sequential visual update queue in main process and Updates tab ([f832088](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f83208888b99149c508594e2fd5f49b8bf4b2648))
* **renderer:** implement 5-tab navigation, unified package state, and Archive terminology ([27d4eee](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/27d4eee73bcd57a5ad79ea3912af0ac0d4be97fd))
* **search,metadata:** Add weighted relevance search, auto-fill details, and live changelogs ([12bcba8](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/12bcba86afe8907d3f9bdeb7369ff6830566e3ad))
* **ux:** add configurable startTab, detail-modal silent/interactive toggle, and additive Winget + meta.json display ([0a43b19](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0a43b19a7a031409570a3e794f31bbbb065c777e))

### 🐛 Bug Fixes

* **bundles:** harden IPC registration, show all archive & winget packages in editor, and complete export/import ([1a0f1f5](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1a0f1f54872f4961e3b07389e75434560197ee0c))
* **icons:** enforce strict registry matching, collision-free icon cache, multi-stage extraction, and archive icon priority ([de7ce68](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/de7ce6872700eaf787c12f14a40f30a92b76dd13))
* **main:** Import missing fetchSoftwareMetadata and fetchChangelog IPC handlers ([8886b3c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/8886b3c2c91ad80c2de6b41c5e14f03cefe0a648))
* **renderer:** resolve audit findings, modal listener leaks, and dev bundles-load lock ([5ae8515](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5ae851520d3441a4458aefbbee896f8f546f7e34))
* **tooling:** resolve ESM warnings and all 181 typecheck errors ([4af958d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4af958ddf86bdcca06ea4722073df69d9eb29fbc))

### ⚙️ Refactoring

* **cleanup:** remove unused internal exports, test provider registry, and fix JSDoc types ([aeb5713](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/aeb5713082a648fb07cc4e8b245d626f23123769))

### 🧪 Tests

* **suite:** add comprehensive node:test integration suite and enable dev --watch ([b56d096](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b56d0966ee6ce0ef0850acbf147a7d4a3ad47fe9))

### 🧹 Chore / Maintenance

* **tooling:** Add TypeScript checkJs typechecking, Knip dead-code analysis, and pre-commit checks ([29ae241](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/29ae2418a6d4541f87de9335cca81472bbc3ebf9))
* **tooling:** Tune jsconfig for ESNext/checkJs, fix local Knip schema, and activate Husky pre-commit ([152a790](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/152a790d8eb424e36375ad04987f2fb2cc1871ba))

## [1.22.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.21.0...v1.22.0) (2026-11-19)

### 🚀 Features

* **main:** Implement modular backend, smart archive scanner, winget support, and job cancellation ([eaf373c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/eaf373cbf82f24d30618c432bffb68ba640debd7))
* **modals:** Implement redesigned detail modal, 4-tab editor with Winget wizard, and settings modal ([6ba1182](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/6ba11822e3009a335967ece533576f61a3c33c9f))
* **ui:** Build redesigned main catalog UI, parallel job bars, toast system, and modular CSS ([6e7b03e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/6e7b03e084fec84ce24c218985ed8a9175b35e11))

### 🐛 Bug Fixes

* **build:** Resolve Electron binary install error and CSS Biome lint warnings ([31e1170](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/31e117049ecd26deebb89f73c7efe163b604fc83))

### ⚙️ Refactoring

* **core:** Migrate to electron-vite architecture and separate runtime data from project root ([f91d3b3](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f91d3b38c36942e505bc77a47dc19b808f460a8a))
* **core:** Migrate to electron-vite architecture and separate runtime data from project root ([5f1be40](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5f1be40e59d9e7aeb80ddaa8fd2c782c237880b2))

### 🧪 Tests

* **shared:** Add unit tests for version helpers and fix CSS specificity in modals.css ([f09b5bf](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f09b5bf7c27c2570a86256607fc17c39698f8bb5))

## [1.21.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.20.1...v1.21.0) (2026-11-18)

### 🚀 Features

* **ui:** Add sticky badge legend, compact card icons, edit-modal backdrop lock, and enriched detail view ([0be9dee](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0be9deeab4ac218be41647afd67e7b6362f92a95))

### 🐛 Bug Fixes

* **catalog/web:** Decouple visual link picker (URL2) from version URL (URL1) ([10e0a7b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/10e0a7be244125d6694ee7aff32768fdb928716e))

## [1.20.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.20.0...v1.20.1) (2026-11-18)

### 🐛 Bug Fixes

* **catalog/web:** Fix empty suffix extraction on nested tags and add resilient HTML matching ([07f6195](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/07f6195ca0c9568df60ffed469adb948da842621))

## [1.20.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.19.0...v1.20.0) (2026-11-18)

### 🚀 Features

* **catalog/web:** Add GitHub URL auto-fill and visual link picker ([7b0cc01](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7b0cc01b44ec8b721416bc39ce070c09dd22d08b))
* **catalog/web:** Add granular sorting, URL badges, and targeted single-item web checks ([b1c14bf](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b1c14bf99da09308391d0a0bf770c51206c94557))
* **catalog/web:** Implement Phase 1 of Web Versioning (GitHub API & Native NAS Downloads) ([186f013](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/186f01310745ecbe95784f5c629e4871e377b88f))
* **catalog/web:** Implement Phase 2 Web Scraper and Download Interceptor ([51d2082](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/51d208295dd58a23cea4088617384f2b31e5f506))
* **catalog/web:** Implement Visual Text Highlighter for effortless web scraping ([5accf44](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5accf44f722b785491a9fa0bab9eafd25925c75f))

### 🐛 Bug Fixes

* **catalog/web:** Enhance visual scrapers, fix single-check UI state, and add dynamic download extraction ([f1c059d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f1c059d2a24065e49b13b2f9d175f5816707d364))

### ⚙️ Refactoring

* **catalog/web:** Implement concurrent processing for web version checks ([20f45e8](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/20f45e8623d6fbddbb8a5010875c3b519cc8228c))
* **launcher:** Fix Biome optional chain lint warning ([2df7a34](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2df7a34c0b9352e06778ab2ebe34b055b36d3e7b))
* **launcher:** Fix unused function parameters in Web Download Interceptor ([13dc156](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/13dc15637a5ca52d60cd2f8fe23156b1b34ff88e))

## [1.19.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.18.0...v1.19.0) (2026-11-17)

### 🚀 Features

* **catalog/ui:** Introduce software types (Portable/Driver) to bypass path requirements ([c1e7027](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c1e7027b2cf12cbc66260d185ebb26cd7a0cf303))

## [1.18.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.17.0...v1.18.0) (2026-11-17)

### 🚀 Features

* **launcher/ui:** Add dynamic installed apps list to populate search names ([0c01c3a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0c01c3a413055d6d69a8ef97ab5a8bcf793d29e0))

### 🐛 Bug Fixes

* **launcher:** Enforce UTF-8 encoding for Auto-Detect output to support paths with umlauts ([777005e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/777005e9f4c8abb47f587e20ac66273c9b084735))
* **launcher:** Fix character encoding for umlauts in installed apps list ([db1cf84](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/db1cf84c82352bd99c1d6e48afcad0e16d8caba8))

### ⚙️ Refactoring

* Fix Biome linter warnings and implement proper error handling ([bb6b9ea](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/bb6b9ea2dfab6fe561bb08fd45c7f80ec778ec56))

## [1.17.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.16.0...v1.17.0) (2026-11-17)

### 🚀 Features

* **launcher:** Prioritize Registry DisplayVersion over executable metadata during local version scans ([a2f5856](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/a2f58560a45d25eb8ae0edda3209d05d78f53b52))
* **settings/debug:** Add comprehensive Debug & Backup utilities ([689c3cf](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/689c3cf286c2282751b63fa47a5903d7e28a9e2d))
* **ui:** Organize toolbar with collapsible advanced actions menu ([7823cdb](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7823cdb0f8c2a1ab7070d8dff98e22badd167f51))

### 🐛 Bug Fixes

* **launcher:** Prevent PWA false positives by enforcing dynamic length thresholds on reverse name matches ([2af3f6f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2af3f6fad4093c8aebd5075b7fd91e228afeb91c))

## [1.16.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.15.0...v1.16.0) (2026-11-17)

### 🚀 Features

* **launcher/ui:** Split manual and auto-detected install paths with configurable origin badges ([dacc0fe](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/dacc0fe66c17368c6a41e7615917e8c337265090))
* **launcher:** Global Auto-Detect, native EXE icon extraction, and missing path badges ([f254d4b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f254d4be9824dd8e802e0ae94dab619f51e43d06))

### 🐛 Bug Fixes

* **launcher/ui:** Improve Auto-Detect accuracy via Start Menu shortcuts and fix Linter warning ([52e231d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/52e231de96c24d0b9d2cba90d586431b9036b743))
* **launcher:** Enhance Start Menu shortcut detection to resolve parallel folder structures ([e810626](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/e8106265d5f3a14d04613e18e4d691b3a4f4b03f))
* **launcher:** Implement smart Start Menu shortcut ranking to resolve ambiguous targets ([cfd3263](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/cfd32638d16b409a3eddec6b872162d0c038b2f8))
* **launcher:** Improve Auto-Detect path precision with smart Start Menu shortcut ranking and direct EXE search ([f1d7bb6](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f1d7bb6d0892d03399e521fa9765316db80c9d77))
* **launcher:** Resolve 8GadgetPack detection and add dedicated icon extraction button ([4bb3a68](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4bb3a68a56e64d6bb471c64d337d868c40cda2ce))

## [1.15.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.14.0...v1.15.0) (2026-11-17)

### 🚀 Features

* **launcher:** Add alternative search names for registry auto-detection ([1ff89c2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1ff89c24b665756de6b7d47515ea0236ea4c8d52))
* **launcher:** Add Auto-Detect for local installation paths via Registry parsing ([faf216c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/faf216c20a146f5ca211220f4e66fe9f947617c8))

### 🐛 Bug Fixes

* **launcher:** Bulletproof Auto-Detect utilizing two-way regex matching, uninstaller fallback, and EncodedCommand ([893e9ee](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/893e9eee86842e1b81ca8f18b4b203a9fa3ab081))
* **ui:** Restore missing Auto-Detect button in the edit modal ([2621ca7](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2621ca721f8d8cf92da4d1edfe1ee08a02496f30))

## [1.14.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.13.3...v1.14.0) (2026-11-16)

### 🚀 Features

* **launcher:** Read local executable file versions via PowerShell ([96a2535](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/96a25351422b987ba475eadd23ff3bdc2d840765))
* **ui:** Add status card coloring, install/update sorting, and version display ([9da7c0e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9da7c0ebd1d25bac26ec216f9a4afd3bbf77d375))

### 🐛 Bug Fixes

* **core/ui:** Resolve unused variable linter warning and add version comparison depth setting ([2fcadae](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2fcadaef12d7ab0a8c2ba9e2cc8063db7f21fb85))
* **ui:** Restore version display on cards, fix lightbox triggers, and resolve linter errors ([b2e0e86](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b2e0e86baad932621e9c1b70443b69f26750f7d2))

## [1.13.3](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.13.2...v1.13.3) (2026-11-15)

### 🐛 Bug Fixes

* **core/ui:** Fix explorer path parsing and ensure reliable detached PowerShell execution ([fcd7fce](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/fcd7fce104caa89baa7b7a3b53dd0acc4d73f4b1))

### ⚡ Performance

* **build:** Optimize Electron compression to reduce GitHub Actions build time ([d91f2e5](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d91f2e56e01114e94fd2cc2833a4a8a8b10c9843))

## [1.13.2](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.13.1...v1.13.2) (2026-11-15)

### 🐛 Bug Fixes

* **updater/ui:** Fix explorer button, persistent update progress, and robust zip extraction ([c7a39d0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c7a39d0e43375e563e489ce4c13dea4a40320f8f))

## [1.13.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.13.0...v1.13.1) (2026-11-15)

### 🐛 Bug Fixes

* **updater:** Implement in-app download with progress bar and clean ZIP extraction ([16e1c54](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/16e1c546d7936f41e1f760e4657956a410abc722))
* **updater:** Switch update script to safe copy-overwrite to protect NAS data ([e568694](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/e568694dd80827ace83e6c20265e0f5d57556df9))

## [1.13.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.12.0...v1.13.0) (2026-11-15)

### 🚀 Features

* **core:** Implement 'Installed' status, version tracking, and update badges ([4114aaa](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4114aaaa1d6e7aef11555f7496ea7d913984e0ac))

### 🐛 Bug Fixes

* **core/ui:** Resolve remaining Biome linter warnings ([f29ff4a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/f29ff4afa07958b850bd478859a1c462bcd480d1))
* **core:** Refine version extraction regex and enable natural numeric sorting ([0608009](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0608009684bcbe9a974d94754fdcd25168db6cda))

## [1.12.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.11.0...v1.12.0) (2026-11-15)

### 🚀 Features

* /fix(backend): Enforce security boundaries, SMB concurrency limits, and atomic catalog writes ([1f53172](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1f53172c7ba334e936beafad4b9424924be41144))
* /fix(ui): Polish search UX, handle empty states, and fix global event propagation ([c58eae9](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c58eae9328bd1f16174e52f87a76fd6640c0d9e5))
* /fix(ui): Resolve Biome linter issues, remove artifacts, and implement drag & drop ([c33e7d4](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c33e7d4939f76191408edd38bf6be68b07a384ee))
* /refactor(media): Move favorites to state.json, add file explorer shortcut, and implement media drag-and-drop ([0709e74](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0709e743ca7e11936bfe7cbdbfa9b17f4e8f2017))
* **frontend:** Implement auto-update engine, favorites system, and XSS protection ([3f81c59](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/3f81c59e04a451895fb87740d28eb016dff9da9a))
* **ui/media:** Add dedicated dropzone for automatic icon extraction and renaming ([29b56f7](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/29b56f75dc129208305c4348ef4179d3443bad76))
* **ui/scanner:** Add sorting, 'NEW' badges, smart settings reload, version select, and shortcuts ([7bd47f3](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7bd47f38d8b28264bca2514fc1662ecceb0dd64e))
* **ui/settings:** Make 'NEW' badge duration configurable ([9a9da3e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9a9da3e76e602b476cb4f6925a7ab3b2ce4fed31))

### 🐛 Bug Fixes

* /feat(ui): Fix save logic crash and add native offline rich text editor ([b918b4d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/b918b4d6f3024a439ab2031e7650b1a044e1cf44))
* **core:** Resolve Biome linter warnings for template literals and async promise executor ([5a376dd](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5a376dd0f09da2d6e619514bce2075c8658fa640))
* **core:** Resolve CSP errors, optimize save, fix modal buttons, and safely execute installers via temp folder ([c305d03](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c305d039aee869d1957c074f57e911acfba6d63e))
* **ui/scanner:** Resolve Biome optional chain warning and fix version sorting ([1304758](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/130475809699a73fbdb64272d3de10f03879ffcd))

### ⚙️ Refactoring

* **ui:** Split index.html into dedicated HTML, CSS, and JS files ([bd2afb2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/bd2afb28ad14de90f452c76e953798b4d8962b1b))

## [1.11.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.10.0...v1.11.0) (2026-11-14)

### 🚀 Features

* **core:** add native AVIF image format support to metadata scanner ([4494b19](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4494b194409847ab915c9a813c046ff8b3479a38))
* **media:** add native playback for videos in metadata scanner and lightbox UI ([7435889](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7435889422a18080db1b1fe970165ea7af7bd0ce))

## [1.10.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.9.0...v1.10.0) (2026-11-14)

### 🚀 Features

* **core:** implement automatic fallback file discovery and direct execution UI ([4aa028d](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4aa028d179f5d8d2071114bd12997c29fb4f1ce4))
* **ui:** add real-time catalog item counter to the main toolbar ([ed5a0ac](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ed5a0ac682c0781d226a98c9b4cd17582d077112))

### 💎 Styling

* apply ES6 template literals to string concatenations to satisfy Biome linter ([7c8aadc](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7c8aadccbbcc22b898ef9b6d889749ef8088870b))
* **ui:** reformat catalog item counter to a two-line layout matching button heights ([e266979](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/e266979c05afdad7adeea02f2eb43dc696b6b66e))

## [1.9.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.8.1...v1.9.0) (2026-11-14)

### 🚀 Features

* **ui:** implement non-blocking scan execution, sticky toolbar, and scroll retention ([25cf0db](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/25cf0db84b688894ee4d9a268ecdccd87db63eb3))
* **ui:** implement smart historical progress bar and resolve CSS specificity linter warnings ([0e52e21](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0e52e212134506fd2d1d456fe77d9cde9bf0d26a))

### 🐛 Bug Fixes

* entfernt weißes Aufblitzen ([5204bb0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5204bb0ae8ea7e529c41771549e5f1e1627ea115))
* **ui:** separate progress bar expectations by scan mode and resolve CSS linting order ([423a79f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/423a79ffda05eb858cf9ac6b41c9c0910673b0c5))

## [1.8.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.8.0...v1.8.1) (2026-11-12)

### 🐛 Bug Fixes

* **core:** disable hardware acceleration and sandbox for SMB execution stability ([ed08604](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/ed0860497424833a417ec4f4670e28184df35070))
* **core:** resolve native image load warnings and GPU overlay probing errors ([2c4786b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2c4786bbc3485e4eeb7d49a28c9667d9cd1cb613))

## [1.8.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.7.0...v1.8.0) (2026-11-12)

### 🚀 Features

* **ui:** add native UI to add and edit software metadata ([4152a2a](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/4152a2a64a28b43043c5a044a01523df90f125dc))

### 🐛 Bug Fixes

* **core,ui:** resolve Dawn GPU cache collisions and apply Biome string template fixes ([9b2ef88](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9b2ef8842be5b8badf126b6185fbd53880fc610f))

### 🏗️ Build System

* include scanner script in release archive via extraFiles ([19834a9](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/19834a933ca8a4110599d51a791735dd8c894c7d))

### 👷 CI/CD Configuration

* update github actions release workflow for dual-target deployment ([549901e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/549901e410d55a7eff5791b946b3357b29394be7))

### 📚 Dokumentation

* rewrite README to reflect current architecture and update package license ([720c1f0](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/720c1f0a1ac3f13eb20707196624d98da151e025))

### 🧹 Chore / Maintenance

* **build:** configure multiple deployment targets and project metadata ([aaca83c](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/aaca83cd1591304f461ac56b77855e19564ca400))

## [1.7.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.6.1...v1.7.0) (2026-11-12)

### 🚀 Features

* **core,ui:** add advanced scanner configurations, hidden categories, and UI improvements ([62c6050](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/62c6050d1aeda378c1738668473467b5d39038ee))
* **core,ui:** add configurable auto-update checker ([be3d1b1](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/be3d1b1dc3e0a5d05b48cf9212b88c1ea7240a83))
* **ui:** add 'About' section with dynamic GitHub update checker ([d27784b](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d27784b567e49224cae69f22ec1dea8cbcac5ee3))

### 🐛 Bug Fixes

* **core,ui:** improve error handling, resolve Biome warnings, and fix Electron cache error ([d95558e](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d95558e10ed86ad66b62e198976cf821a394166d))
* **core,ui:** resolve NAS performance bottlenecks and Electron runtime errors ([5d04de2](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/5d04de273c3387a5e6b269cc249c6b4c860f0b51))

## [1.6.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.6.0...v1.6.1) (2026-11-08)

### ⚙️ Refactoring

* **core:** store relative paths in catalog for true portability ([348a158](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/348a158ae16e4fe41c29442f66b98140d4fe270f))

## [1.6.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.5.0...v1.6.0) (2026-11-08)

### 🚀 Features

* **core,ui:** add automatic config generation, settings UI, and app branding ([98bc4ce](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/98bc4ceec35d07cf32927eb9c8f6adf4df8abee1))

### 🐛 Bug Fixes

* **ui:** add explicit type attribute to settings button ([53f6921](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/53f69215f802556fca9c88e593531d7282d597ef))

## [1.5.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.4.0...v1.5.0) (2026-11-08)

### 🚀 Features

* **core:** add 'formats' support to meta.json and update documentation ([0875742](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0875742883e99953e1920d2e27839a24274e7e6f))

## [1.4.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.3.0...v1.4.0) (2026-11-08)

### 🚀 Features

* **ui:** enhance modal layout, add image zoom and fuzzy multi-word search ([3dd8983](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/3dd898362992c91ba023a337843220e71bc57595))

### 🐛 Bug Fixes

* **a11y:** remove redundant tabindex attribute from lightbox overlay ([04d84bc](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/04d84bca2e6874d4913fcd5a21babf6aba3301d6))
* style biome ([fa70e81](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/fa70e818e808b4ae7cd29fdca03426b7810d9fe4))
* **ui:** resolve image zoom glitch by implementing a dedicated lightbox overlay ([d1ade68](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/d1ade689f64bb5b55707169b4638817b52485630))

### 🧹 Chore / Maintenance

* add meta.txt zu .gitignore ([3211d90](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/3211d903ea28dc3b3d56fde45400c9b6db61ac91))

## [1.3.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.2.4...v1.3.0) (2026-11-08)

### 🚀 Features

* **scanner:** add support for GIF, JPEG, SVG, and ICO image formats ([c2d6d92](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c2d6d92239a86ffcd3e33baaec19490993a1ffd6))
* **scanner:** support multiline descriptions and array format in meta.json ([2e8697f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/2e8697f150db116d170ee7a69d38a66c16cae60e))

### ⚙️ Refactoring

* **scanner:** consolidate metadata text files into a single meta.json ([68ef835](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/68ef8359c18ab8c200acbcdd24d76e8fd3b712ec))

## [1.2.4](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.2.3...v1.2.4) (2026-11-08)

### 🐛 Bug Fixes

* **core,ui:** fix portable executable path resolution and missing tags mapping ([0fb7570](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0fb7570ffe7e4afb4a2e2762b1158fa778113e45))
* **core:** utilize Electron's built-in Node engine via spawn for reliable scanning ([215b209](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/215b209bcc7908d06c9073d80116be78f69bfed2))

## [1.2.3](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.2.2...v1.2.3) (2026-11-08)

### 🐛 Bug Fixes

* main.mjs debug ([9cb74d6](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/9cb74d644dcd9d60667c7e010c812531b010fba6))

## [1.2.2](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.2.1...v1.2.2) (2026-11-08)

### 🐛 Bug Fixes

* **scanner,ui:** fix scan hanging state, improve real-time path streaming and optimize CI cache ([0ff7fa8](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/0ff7fa8a0df84cf22d9c764227045746d29406fa))

## [1.2.1](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.2.0...v1.2.1) (2026-11-08)

### 🐛 Bug Fixes

* **assets:** Resize application icon to meet 256x256 electron-builder requirement ([1b63d29](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/1b63d2989a39373d1f55d471b060c3c4da061e08))

## [1.2.0](https://github.com/RaptorXilef/SoftwareKatalogApp/compare/v1.1.0...v1.2.0) (2026-11-08)

### 🚀 Features

* **ui:** füge Live-Scan-Feedback, Spinner-Animation und App-Icon hinzu ([fa11345](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/fa1134556fd1206596b1d9973a41298ce1b0b920))

### 💎 Styling

* **assets:** Update application icon in build directory ([3babaf1](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/3babaf1e024d52f515b9aafc59d3fb3bb60a46cd))

### 📚 Dokumentation

* **core:** füge Projekt-Dokumentation, Lizenzen und Guidelines hinzu ([dd4e2b6](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/dd4e2b6f06a56124cd9d3f3e27ed27e225ed5e4f))

## 1.1.0 (2026-11-07)

### 🚀 Features

* Release-ready: Ordnerstruktur und Skripte finalisiert ([c16ad27](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/c16ad27c63fc87d29760713b4d53742864f0bc79))

### 💎 Styling

* behebe verbleibende Biome-Linter-Fehler und Warnungen ([7d4671f](https://github.com/RaptorXilef/SoftwareKatalogApp/commit/7d4671f4fe22d96d88d4ae67f8374a5a9233f9a0))
