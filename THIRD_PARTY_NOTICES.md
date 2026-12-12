# Third-party notices

KOAN Plus source code is covered by the root [MIT license](./LICENSE). Third-party
code and artwork retain their own copyright and license terms.

## Runtime dependencies

`package-lock.json` records the exact dependency versions. `npm run build`
copies the project license into `dist/LICENSE` and collects the full license and
notice files from installed production dependencies into
`dist/THIRD_PARTY_NOTICES.txt`. Both files are included in `koan-plus.zip`.

The generated inventory includes transitive production dependencies, even if
tree shaking or browser-specific entry points leave some out of the final
JavaScript. Development-only tools are not included in the extension notices.
Missing license files or installed versions that differ from the lockfile stop
the build so they can be reviewed before distribution. Use `npm ci` first.

DOMPurify offers a choice of MPL-2.0 or Apache-2.0. KOAN Plus distributes the
unmodified npm dependency under the Apache-2.0 option; both license texts
supplied by the package are retained in the generated notices.

## Pokehan (ぽけはん)

The bilingual notice detection in `public/koan-notice-languages.js` adapts
Pokehan's `src/notices/koanNoticeLanguages.ts` (OUOS revision `fc691967`).
The author has authorized distribution of the included code under the
[KOAN Plus MIT license](./LICENSE). This permission covers only the code
included here and grants no license to the rest of Pokehan.

The course labels in `src/course-names.ts` follow Pokehan's display conventions.
KOAN Plus implements its own bracket parsing and course label shortening.

## Inline icons

The interface includes inline SVG icons from or adapted from
[Lucide](https://github.com/lucide-icons/lucide), including icons originating in
[Feather](https://github.com/feathericons/feather). These are embedded in
`src/App.tsx` and `src/ThemeToggle.tsx`, rather than installed as an npm package.
Their ISC and MIT notices are preserved in [licenses/lucide.txt](./licenses/lucide.txt)
and included in the generated distribution notices.

The notice was retrieved from the [upstream license](https://github.com/lucide-icons/lucide/blob/main/LICENSE)
on 2026-09-05. The upstream icon licenses apply to the icons; the project MIT
license does not replace them. When adding or updating third-party assets,
record their origin and preserve the corresponding notices here.

## 日本語

ぽけはん（OUOS）由来の掲示の言語判定は、作者の許諾によりKOAN Plusに含まれる部分に限り本体と同じMITライセンスで配布します。
科目名の表示はぽけはんの仕様を参考にし、括弧の解析と短縮処理はKOAN Plusで実装しています。

本体のMITライセンスと、依存ライブラリ・アイコンのライセンスを区別します。
ビルド時に各依存関係のライセンス原文を集め、配布用ディレクトリとZIPへ同梱します。
アイコンなどnpm以外から取り込む素材も、出典とライセンスをこの文書に記録してください。
