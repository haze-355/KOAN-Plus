# KOAN Plus 2.0 ストア画像

[Chrome Web Store 掲載文案](listing.md) · [アイコンとタイル](preview.png) · [スクリーンショット一覧](screenshots.png)

`upload/` にショップアイコン（128×128、四辺16px透過）、小タイル（440×280）、マーキー（1400×560）、スクリーンショット5枚（1280×800）を収録。画像のZIPは配布用拡張機能とは別に管理する。

2026-12-13に2.0.0の配布用ビルドと[合成データ](../../../scripts/store-demo/README.md)を使い、ホーム・授業・課題・掲示・学期GPAの5画面を撮影。ホームの画像をマーキーにも反映した。Chrome Web Storeに画像8点を下書き保存し、再読み込み後に順序を確認。審査未提出。

`source/` は編集用SVG。アプリのヘッダーと同じ Georgia Bold で「KOAN」を、Georgia Bold Italic で「Plus」を組んだ。K＋の輪郭はパスで作成。16px版のみ小さな表示に合わせて線幅を調整した。濃紺（#35365f）、赤茶（#bd4d32）、薄紫（#efedf8）はライトテーマの `--text-strong`、`--accent-strong`、`--bg-brand` に対応する。

マーキーは `upload/screenshots/01-home.png` をSVGに埋め込み、枠線に `--border-strong`（#c9c5dd）を使用。タイルは透過なしの24ビットRGBで書き出す。`icons/` は余白なしのサイズ別アイコン。拡張機能本体（`public/`）には、16・32・48px版を `icons/` から、128px版を `upload/icon-128.png` から反映済み。

[Chrome Web Store 画像ガイド](https://developer.chrome.com/docs/webstore/images)
