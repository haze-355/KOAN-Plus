# KOAN Plus 2.1.0 Chrome Web Store 掲載文案

Chrome 版 2.1.0 の提出用下書き。詳細説明は枠内のみを貼り付け、審査用の各欄には日本語または英語の文案を使う。

## 名前

```text
KOAN Plus
```

## 短い概要

```text
大阪大学のKOAN・CLEの課題、締切、休講・教室変更、連絡・掲示、成績をまとめて確認できる非公式の拡張機能です。
```

## 詳細説明

```text
今日の課題は何時まで？ 次の授業はどの教室？
KOAN Plusは、大阪大学のKOANとCLEに分かれた時間割、課題、連絡、成績を一つの画面にまとめる非公式のChrome拡張機能です。

ホームで今日の予定を確認
7日分の日付から授業を確認できます。休講や教室変更、今日・明日が締切の課題には目印が付きます。授業連絡とKOANの個別連絡はまとめて確認できるほか、未読があるときは未読だけに絞れます。

課題の提出状況を見分ける
期限前の未提出課題を締切順に表示します。提出状況を取得できなかった課題は「未確認」に分けます。ホームで「期限超過」や「未確認」を選び、そのまま「課題一覧」を開いて科目名や課題名で検索できます。期限のない課題や、提出済み・採点済みの課題も確認できます。

時間割から授業資料を開く
授業を選ぶと、時間割の横に教室や教員、課題、連絡、配布資料が表示されます。CLEの資料は前回の取得時と比べて「新着」「更新あり」がわかり、必要なファイルを選んでまとめて保存できます。

掲示
キーワードやジャンルで探し、「重要」「要確認」「未読」「特典・謝礼」で絞り込めます。「重要」は大学の指定です。「要確認」「特典・謝礼」は候補を探すための目安です。対象者や条件は公式の掲示本文で確認してください。

成績
修得単位数、通算GPA、学期ごとのGPAとその推移、科目別の成績や履修履歴を確認できます。科目小区分を選ぶと、修得単位の内訳が表示されます。

設定
表示言語は日本語・英語・中国語（簡体字／繁体字）・韓国語から選べます。ライト・ダーク表示の切り替えや、保存した学務データの書き出し・削除もできます。

KOANの掲示ページで行う表示変更は、日英併記の部分の表示切り替えだけです。日本語または英語を選ぶと、日英を判別できた部分は選んだ言語の原文だけを表示します。中国語・韓国語では日英両方を表示します。自動翻訳は行いません。

使い始めるには
拡張機能のアイコンを押して初回設定を済ませ、同じブラウザでKOANとCLEにログインします。右上の「更新」を押してください。

更新と同期の確認
前回取得した情報は次に開いたときも表示されます。手動で更新でき、自動ログインが有効なら、KOAN Plusを表示していてオンラインの間に古くなった情報を自動更新します。ホームの「更新」では、直近の休講・変更、新着掲示、CLEの課題とメッセージを再確認します。時間割などは有効期間内の保存データを使います。

右上の「同期の詳細」で、KOAN・CLE・掲示・成績の取得状況や項目ごとの確認時刻を確認できます。「未取得」「一部未取得」「取得失敗」は0件とは区別して表示します。更新に失敗した場合は、保存済みの情報を確認しながら再試行できます。

ログインとデータの扱い
自動ログインと二段階認証（MFA）の補助は任意です。ぽけはんでMFAを設定済みなら、ぽけはんに表示したQRコードをパソコンのカメラで読み取り、個人IDの一致を確認して認証設定を引き継げます。カメラの許可はQR読み取り時だけ求め、マイクは使いません。映像は端末内で一時的に処理し、録画・保存・外部送信は行いません。

学務情報と設定は利用中のブラウザに保存します。保存する認証情報は端末内で暗号化します。ログインする端末に二段階認証の情報も保存すると、認証による保護が弱まる場合があります。大学の規則と利用規約を確認し、ご自身で管理する端末でご利用ください。

情報の取得やログインには大阪大学のサービスと通信します。開発者のサーバーに学務情報や認証情報を送信しません。広告やアクセス解析はありません。設定画面の「お問い合わせ」を開くと、拡張機能のバージョンと、ブラウザやOSの情報を含むUser-AgentがGoogle Formsに送信されます。フォームの利用は任意です。

大阪大学が提供・承認するサービスではありません。課題の提出、履修登録、KOAN掲示やCLEメッセージの本文確認は公式サイトで行ってください。大学側の変更や通信状況により更新できない場合があります。重要な締切・提出状況・成績は公式画面でも確認してください。

掲載画面は合成データによる表示例です。

使い方・ソースコード（MITライセンス）
https://github.com/haze-355/KOAN-Plus
```

## Single Purpose（単一目的）

**日本語**

大阪大学の学生が、自分のKOANとCLEの授業、課題、締切、連絡・掲示、成績を一つのダッシュボードで確認できるようにします。

**English**

KOAN Plus lets University of Osaka students check their courses, assignments, deadlines, announcements, notices and grades from KOAN and CLE in one dashboard.

## Permissions Justification（権限の用途）

| 権限 | 日本語 | English |
| --- | --- | --- |
| `scripting` | ログイン済みのKOAN・CLEタブで拡張機能に同梱した処理を実行し、学務情報を取得して対象の授業や掲示を開きます。 | Run bundled scripts in signed-in KOAN and CLE tabs to retrieve academic information and open the requested course or notice. |
| `storage` | セッション中のタブや更新処理、一括保存の状態を管理します。表示言語を保存してKOAN掲示ページ上の拡張機能と共有し、サーバーの待機指示や認証の重複送信を防ぐための状態も保存します。 | Coordinate tabs, refreshes and batch downloads within a session. Persist the display language for the dashboard and the extension script on KOAN bulletin pages, server wait times and state needed to prevent duplicate authentication submissions. |
| `tabs` | URLから対象の大学サービスや認証のタブを見つけて再利用し、必要に応じてタブを開き、遷移を確認して処理用タブを閉じます。 | Identify and reuse university service and sign-in tabs by URL, open tabs when needed, monitor navigation and close temporary tabs after use. |
| `downloads` | 利用者が選んだCLEの配布資料を個別または一括でダウンロードフォルダに保存し、一括保存の進行を確認します。 | Save CLE materials selected by the user to the Downloads folder individually or in batches and track batch download progress. |
| `downloads.ui` | 一括保存中にファイルごとに表示が点滅するのを防ぐため、対応するChromeでダウンロード表示を一時的に隠し、処理後に再表示します。 | Temporarily hide Chrome’s download UI during batch saves where supported to avoid repeated flashes for each file, then re-enable it. |

### Host permissions（接続先ごとの用途）

| 対象 | 日本語 | English |
| --- | --- | --- |
| `https://koan.osaka-u.ac.jp/*` | 時間割、休講・教室変更、アンケート、掲示一覧、成績を取得し、公式掲示ページで日英併記部分の表示を切り替えます。 | Retrieve timetables, class changes, surveys, notice listings and grades. Show the selected original language in bilingual passages on KOAN bulletin pages. |
| `https://www.cle.osaka-u.ac.jp/*` | CLEへのログインを補助し、科目、課題、締切、提出状況、授業連絡、未読件数、配布資料を取得します。 | Assist CLE sign-in and retrieve courses, assignments, deadlines, submission status, course announcements, unread counts and course materials. |
| `https://ou-idp.auth.osaka-u.ac.jp/*` | 大学の認証画面への遷移を検出し、自動ログインを有効にした場合に個人IDとパスワードを大学へ送信します。 | Detect the university sign-in page and submit the student’s university ID and password to the university when auto-login is enabled. |
| `https://auth-mfa.auth.osaka-u.ac.jp/*` | 利用者が希望する場合に大学のMFA登録を補助し、端末で生成した認証コードを大学の認証画面に入力します。 | Assist with optional MFA enrollment and enter locally generated verification codes on the university’s MFA page. |

## プライバシー申告・関連リンクの確認メモ

提出時に [Chrome用マニフェスト](../../../public/manifest.json) と [プライバシーポリシー](../../../PRIVACY.md) を申告欄と照合する。

- 個人識別情報・認証情報について、個人ID、パスワード、MFAの秘密鍵と認証コードを区別する。保存する認証情報は端末内で暗号化する。自動ログイン時はID・パスワード、MFA認証時は生成したコードを大学へ送信する。QR読み取り用のカメラ映像は端末内でのみ一時処理する。
- ウェブサイトのコンテンツ・個人的なコミュニケーションについて、学務情報、掲示の一覧情報、授業連絡の本文、未読件数、資料の取得と保存を確認する。KOAN掲示とCLEメッセージの本文は事前取得しない。日英の切り替えは開いた掲示上で行う。
- 任意の「お問い合わせ」を開いた時点で、バージョンとUser-AgentがGoogle Formsに送られる。フォームに入力して送信する内容とは分けて確認する。開発者への学務情報・認証情報の自動送信、広告、解析、自動クラッシュ報告はない。
- 単一目的以外の利用、第三者への販売、信用評価への利用がないこと、実行コードが配布物に同梱されていることを提出版で確認する。
- 掲載言語は日本語、カテゴリは教育を想定。画像は[2.1用素材](README.md)と最終ビルドを照合する。以下のリンクが公開状態で読めること、特に規約とポリシーが2.1.0の内容に更新されていることを提出前に確認する。

| 欄 | URL |
| --- | --- |
| ホームページ | https://github.com/haze-355/KOAN-Plus |
| サポート | https://github.com/haze-355/KOAN-Plus/issues |
| プライバシーポリシー | https://github.com/haze-355/KOAN-Plus/blob/main/PRIVACY.md |
| 利用規約 | https://github.com/haze-355/KOAN-Plus/blob/main/TERMS.md |
