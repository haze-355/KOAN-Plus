# Privacy Policy / プライバシーポリシー

Last updated / 最終更新日: 2026-12-13

## English

### Overview

KOAN Plus is a locally installed browser extension for Chrome and Firefox. It has no
developer-operated backend, analytics, advertising, or automatic crash
reporting. Academic and authentication data is processed on the user's device
and sent only to the services of the University of Osaka needed for the
requested operation, except for the optional Google Forms contact flow described below.

### Data Processed And Stored Locally

KOAN Plus may process and store:

- KOAN schedules, course registrations, class changes, survey titles,
  response states and periods, bulletin metadata, grades, credits, GPA data,
  and update timestamps;
- CLE course mappings, assignment titles, due dates, submission or grading
  status, unread message counts, course announcement titles, bodies and dates,
  course material file names and download
  URLs, any remaining download start history from earlier versions, and update timestamps;
- display preferences and refresh coordination timestamps;
- when auto-login or multi-factor authentication (MFA) assistance is configured,
  the university ID, password, secret used to generate time-based codes (TOTP
  secret), temporary cancellation code, and MFA consent state.

Course announcements are separate from CLE messages. Their bodies are retrieved
and cached for display; CLE message bodies and KOAN bulletin bodies are not
prefetched.

If you use the camera to scan a QR code for MFA transfer, KOAN Plus processes
the video temporarily on your device only. It does not record, save, or transmit the video.

Dashboard data and preferences are stored in the extension origin's
`localStorage`. Credentials and MFA data are encrypted with AES-GCM-256 and
stored in IndexedDB together with a non-extractable encryption key.
Short-lived tab and refresh coordination state is stored in
the browser's extension session storage (`chrome.storage.session`).
KOAN Plus uses `chrome.storage.local` to save the display language and share it
with the extension script on KOAN bulletin pages. It also stores the state used
to honor server wait times and limit authentication retries there.

The local encryption prevents casual plaintext inspection. Because the key and
ciphertext are available to the same extension runtime, it does not protect
against compromise of the device, browser profile, or extension runtime.

### Network Communications

The extension has host access to and communicates with these domains of the
University of Osaka:

- `https://koan.osaka-u.ac.jp` for KOAN data;
- `https://www.cle.osaka-u.ac.jp` for CLE data and login;
- `https://ou-idp.auth.osaka-u.ac.jp` for authentication;
- `https://auth-mfa.auth.osaka-u.ac.jp` for MFA setup and authentication.

Requests use the user's existing browser session. The browser manages the session
cookies; KOAN Plus does not request the cookies permission.

Auto-login sends the university ID and password to the required authentication
services of the University of Osaka. MFA assistance generates authentication codes locally
from the saved TOTP secret and sends those codes for authentication. In Firefox,
this transmission is performed only while the optional `authenticationInfo`
data permission is granted. If that permission is denied or revoked, KOAN Plus
does not provide the credentials or codes to authentication pages, while the
encrypted local data is retained.

When auto-login is enabled, a visible, online dashboard automatically refreshes
expired academic data, including grades and bulletin metadata. Cached results
are reused across tabs. Hidden or offline dashboards start no automatic sync.
Manual refresh remains available; disabling auto-login stops periodic sync.

The **Contact** link in **Settings** opens a Google Form at `docs.google.com`.
Opening the link always sends the KOAN Plus version to Google as a prefilled
URL parameter. In Firefox, the browser User-Agent is included only when the
optional `technicalAndInteraction` data permission is granted; otherwise the
User-Agent parameter is omitted. Chrome continues to include the User-Agent.
Any information the user enters and submits is processed by Google under
Google's applicable terms and privacy policy. The form is optional and is
never opened automatically.

### Data Not Collected By The Maintainer

KOAN Plus does not automatically send credentials, TOTP secrets, grades,
schedules, bulletin data, CLE data, browsing history, analytics events, or
crash reports to the maintainer. It does not prefetch bulletin bodies or CLE
message bodies for local storage.

### Retention And Deletion

Local dashboard data remains in the extension's storage until it is replaced,
cleared by the user or browser, or the extension is removed. Saved login and
MFA data remains until the corresponding delete action is used, the extension
storage is cleared, or the extension is removed.

Users can delete login credentials and MFA data separately from the extension
settings. Removing the extension or clearing its site data deletes its local
storage. Data submitted to Google Forms is controlled by the form operator and
Google and cannot be deleted through KOAN Plus.

### Permissions

KOAN Plus requests:

- `scripting` to run restricted fetches and page actions in KOAN/CLE tabs;
- `tabs` to find, open, update, and close authentication and CLE tabs;
- `storage` for tab and refresh coordination in `chrome.storage.session` and for
  saving and sharing the display language with the script on KOAN bulletin pages
  and tracking server wait times and authentication retries in `chrome.storage.local`;
- `downloads` to save CLE course materials to the user's download folder;
- `downloads.ui` (Chrome only) to temporarily hide Chrome's download bubble while a batch
  of materials is being saved, so it does not flash once per file;
- Firefox data collection permissions: optional `authenticationInfo` for
  authentication data and optional `technicalAndInteraction` for the browser
  User-Agent included in the contact form;
- host permissions for the four domains of the University of Osaka listed above.

## 日本語

### 概要

KOAN Plus は、ユーザーの端末にインストールする Chrome / Firefox 対応の
ブラウザ拡張機能です。
開発者が運営するバックエンド、アクセス解析、広告、自動クラッシュレポートは
ありません。学務情報と認証情報はユーザーの端末上で処理し、操作に必要な大阪大学の
サービスだけに送信します。ただし、利用者が任意のお問い合わせフォームに入力・送信する
情報は Google Forms でも処理されます。詳しくは後述の「ネットワーク通信」に記載しています。

### 端末上で処理・保存するデータ

KOAN Plus は、次のデータを処理・保存する場合があります。

- KOANの時間割、履修科目、休講・教室変更、アンケート名・回答状態・実施期間、
  掲示の件名・掲載日などの情報、成績、単位、GPA、更新日時
- CLEの科目対応、課題名、期限、提出・採点状態、未読メッセージ数、授業の連絡事項の件名・本文・日時、
  配布資料のファイル名・取得用URL、旧版で保存されたダウンロード開始履歴がある場合はその履歴、更新日時
- 表示設定、更新制御用のタイムスタンプ
- 自動ログインや多要素認証（MFA）の補助を設定した場合の大阪大学個人ID、パスワード、
  認証コードの生成に使う秘密鍵（TOTPシークレット）、一時解除コード、MFAの利用への同意状態

CLEの授業の連絡事項はメッセージとは別の情報で、表示のために本文も取得・保存します。
CLEメッセージ本文とKOAN掲示本文の事前取得は行いません。

MFAの引き継ぎでカメラを使ってQRコードを読み取る場合、映像は端末内でのみ一時的に処理します。
映像の録画・保存・外部送信は行いません。

ダッシュボードのデータと表示設定は、拡張機能専用の `localStorage` に保存されます。
認証情報とMFA情報は AES-GCM（256ビット）で暗号化し、書き出し不可の暗号鍵とともに
IndexedDB に保存します。タブと更新の制御に使う一時情報は、ブラウザ拡張機能の
セッションストレージ（`chrome.storage.session`）に保存されます。
`chrome.storage.local` には、KOAN掲示ページで動作する拡張機能のスクリプトと共有する表示言語設定と、
サーバーから指定された待機時間を守り、認証情報の再送を制御するための状態を保存します。

この暗号化は、保存データをそのまま開いて認証情報を読まれることを防ぐためのものです。
暗号鍵と暗号化したデータは同じ拡張機能から利用できるため、端末やブラウザプロファイル、
拡張機能の実行環境が侵害された場合の保護にはなりません。

### ネットワーク通信

本拡張機能は、次の大阪大学ドメインへのホスト権限を持ち、通信します。

- `https://koan.osaka-u.ac.jp`: KOANデータ
- `https://www.cle.osaka-u.ac.jp`: CLEデータとログイン
- `https://ou-idp.auth.osaka-u.ac.jp`: 認証
- `https://auth-mfa.auth.osaka-u.ac.jp`: MFA登録と認証

通信にはブラウザの既存セッションを利用します。セッションクッキーはブラウザが管理し、
KOAN Plus は Cookie API の権限を要求しません。

自動ログインでは、大阪大学個人IDとパスワードを大学の認証サービスへ送信します。
MFAの補助では、保存したTOTPシークレットから端末内で認証コードを生成し、そのコードを
認証に使います。Firefoxでは、任意のデータ権限 `authenticationInfo` が許可されている間だけ
認証情報やコードを送信します。許可が拒否または取り消された場合、KOAN Plusは認証ページへ認証情報や
コードを渡しません。暗号化済みのローカルデータは保持されます。

自動ログインが有効な場合、ダッシュボードを表示していてオンラインの間に、成績や掲示の
一覧情報を含む古くなった学務情報を自動更新します。取得結果はタブ間で
再利用します。非表示・オフライン中は新しい自動同期を開始しません。手動更新も
利用でき、自動ログインを停止すると定期的な自動同期も停止します。

設定画面の「お問い合わせ」は `docs.google.com` の Google Forms を開きます。
リンクを開くと、KOAN Plusのバージョンが常にフォームの事前入力用URLパラメータとして
Googleに送信されます。ブラウザやOSの情報を含むUser-Agentは、Firefoxでは任意のデータ権限
`technicalAndInteraction` が許可されている場合だけ付加します。許可されていない場合や、許可を確認できない場合は、
User-Agentパラメータは付加しません。Chromeでは従来どおりUser-Agentを付加します。ユーザーが
フォームに入力して送信した情報も、Googleの規約とプライバシーポリシーに基づいて
処理されます。
お問い合わせの利用は任意で、フォームが自動的に開くことはありません。

### メンテナーが自動収集しないデータ

KOAN Plus は、認証情報、TOTPシークレット、成績、時間割、掲示データ、CLEデータ、
閲覧履歴、アクセス解析イベント、クラッシュレポートをメンテナーへ自動送信しません。
また、掲示本文やCLEメッセージ本文をローカル保存するための事前取得は行いません。

### 保存期間と削除

ローカルのダッシュボードデータは、新しいデータで置き換えられるか、ユーザーまたは
ブラウザによって消去されるか、拡張機能が削除されるまで保存されます。ログイン情報と
MFA情報は、対応する削除操作、拡張機能データの消去、または拡張機能の削除まで保存されます。

ログイン情報とMFA情報は、拡張機能の設定から個別に削除できます。拡張機能の削除または
サイトデータの消去によって、ローカル保存データを削除できます。Google Forms に送信した
データはフォーム運営者と Google が管理し、KOAN Plus からは削除できません。

### 権限

KOAN Plus は次の権限を要求します。

- `scripting`: KOAN/CLEタブ内で、制限された取得処理とページ操作を行うため
- `tabs`: 認証タブやCLEタブを検索、作成、更新、終了するため
- `storage`: タブと更新の一時的な制御情報を `chrome.storage.session` に保存し、KOAN掲示ページと共有する
  表示言語設定と、サーバー待機・認証再送の制御に必要な状態を `chrome.storage.local` に保存するため
- `downloads`: CLEの配布資料をユーザーのダウンロードフォルダへ保存するため
- `downloads.ui`（Chromeのみ）: 一括保存中に Chrome のダウンロード表示を一時的に非表示にし、
  ファイルごとの点滅を防ぐため
- Firefoxの任意のデータ収集権限: 認証情報用の `authenticationInfo` と、
  お問い合わせフォームへUser-Agentを付加するための `technicalAndInteraction`
- 上記4つの大阪大学ドメインに対するホスト権限

## 简体中文

本译文仅供参考，如有出入，以日文版和英文版为准。

### 概述

KOAN Plus 是安装在用户设备上的浏览器扩展程序，支持 Chrome 和 Firefox。它没有由开发者运营的后端服务，也没有访问统计、广告或自动崩溃报告功能。教务信息和身份验证信息在用户设备上处理，仅发送至执行相应操作所需的大阪大学服务。用户自愿在联系表单中填写并提交的信息也会由 Google Forms 处理，详见下文“网络通信”。

### 在本地处理和存储的数据

KOAN Plus 可能会处理和存储以下数据：

- KOAN 的课表、选课记录、停课和教室变更信息、问卷名称、作答状态和开放时间段、公告标题及发布日期等元数据、成绩、学分、GPA 和更新时间；
- CLE 的课程对应关系、作业标题、截止时间、提交和批改状态、未读消息数、课程通知的标题、正文和日期时间、课程资料的文件名及下载 URL、本地下载开始记录（最多 2,000 个文件版本标识符）、更新时间；
- 显示设置和用于协调更新的时间戳；
- 在设置了自动登录或多重身份验证（MFA）辅助功能的情况下，大阪大学个人ID、密码、用于生成基于时间的验证码的密钥（TOTP 密钥）、临时解除码以及用户是否同意使用 MFA 的记录。

CLE 的课程通知和消息是两类不同的信息。为显示课程通知，扩展程序会获取并缓存其正文，但不会预先获取 CLE 消息正文或 KOAN 公告正文。

迁移 MFA 设置时，如果您使用摄像头扫描二维码，KOAN Plus 只会在本机临时处理视频画面，不会录制、保存或对外传输这些画面。

仪表板数据和显示设置存储在扩展程序专用的 `localStorage` 中。登录凭据和 MFA 数据使用 AES-GCM（256 位）加密，并与不可导出的加密密钥一同存储在 IndexedDB 中。用于协调标签页和更新的临时信息存储在浏览器的扩展程序会话存储空间（`chrome.storage.session`）中。
扩展程序使用 `chrome.storage.local` 保存显示语言设置，供 KOAN 公告页面上的扩展程序脚本读取，同时保存用于遵守服务器指定的等待时间和控制身份验证信息重发的状态。

本地加密旨在防止他人直接打开存储的数据就能以明文查看登录凭据。由于同一扩展程序运行环境可以访问密钥和密文，因此一旦设备、浏览器用户配置文件或扩展程序运行环境遭到入侵，这种加密就无法提供保护。

### 网络通信

本扩展程序拥有以下大阪大学域名的主机访问权限，并与这些域名通信：

- `https://koan.osaka-u.ac.jp`：KOAN 数据
- `https://www.cle.osaka-u.ac.jp`：CLE 数据和登录
- `https://ou-idp.auth.osaka-u.ac.jp`：身份验证
- `https://auth-mfa.auth.osaka-u.ac.jp`：MFA 注册和身份验证

请求使用用户现有的浏览器会话。会话 Cookie 由浏览器管理，KOAN Plus 不申请 Cookie API 的 cookies 权限。

自动登录会将大阪大学个人ID和密码发送至所需的大阪大学身份验证服务。MFA 辅助功能使用已保存的 TOTP 密钥在本机生成验证码，并发送验证码以完成身份验证。在 Firefox 中，仅在用户授予的可选数据权限 `authenticationInfo` 有效期间，才会发送登录凭据或验证码。如果该权限被拒绝或撤销，KOAN Plus 不会向身份验证页面提供登录凭据或验证码，但会保留已加密的本地数据。

启用自动登录后，仪表板在可见且联网时会自动更新已过期的教务信息，包括成绩和公告列表中的元数据。各标签页会复用缓存的结果。仪表板处于隐藏或离线状态时，不会启动新的自动同步。用户仍可手动更新。停用自动登录后，定期自动同步也会停止。

设置页面的“联系我们”链接会打开位于 `docs.google.com` 的 Google Forms 表单。每次打开链接时，KOAN Plus 的版本号都会作为用于预填表单的 URL 参数发送给 Google。User-Agent 包含浏览器和操作系统信息。在 Firefox 中，只有在已授予可选数据权限 `technicalAndInteraction` 时才会附加 User-Agent。如果未授予或无法确认该权限，则不会附加 User-Agent 参数。Chrome 仍会附加 User-Agent。用户在表单中填写并提交的信息由 Google 根据其适用的条款和隐私政策处理。是否使用联系表单由用户自行决定，表单绝不会自动打开。

### 维护者不会自动收集的数据

KOAN Plus 不会自动向维护者发送登录凭据、TOTP 密钥、成绩、课表、公告数据、CLE 数据、浏览历史记录、访问统计事件或崩溃报告。扩展程序也不会为了在本地存储而预先获取公告正文或 CLE 消息正文。

### 数据保留期限与删除

本地仪表板数据会保留在扩展程序的存储空间中，直至被新数据替换、被用户或浏览器清除，或扩展程序被卸载。已保存的登录信息和 MFA 数据会保留至用户执行相应的删除操作、扩展程序的存储空间被清空或扩展程序被卸载。

用户可以在扩展程序设置中分别删除登录凭据和 MFA 数据。卸载扩展程序或清除其网站数据会删除本地存储的数据。提交至 Google Forms 的数据由表单运营方和 Google 管理，无法通过 KOAN Plus 删除。

### 权限

KOAN Plus 申请以下权限：

- `scripting`：在 KOAN/CLE 标签页中执行受限的数据获取和页面操作；
- `tabs`：查找、打开、更新和关闭身份验证及 CLE 标签页；
- `storage`：使用 `chrome.storage.session` 临时存储协调更新和标签页所需的信息，使用 `chrome.storage.local` 保存与 KOAN 公告页面共享的显示语言设置，以及管理服务器等待时间和身份验证信息重发所需的状态；
- `downloads`：将 CLE 课程资料保存到用户的下载文件夹；
- `downloads.ui`（仅限 Chrome）：在批量保存资料时暂时隐藏 Chrome 的下载气泡，避免每保存一个文件就闪现一次；
- Firefox 的可选数据收集权限：用于身份验证信息的 `authenticationInfo`，以及用于在联系表单中附加浏览器 User-Agent 的 `technicalAndInteraction`；
- 上述四个大阪大学域名的主机访问权限。

## 繁體中文

本譯文僅供參考，如有歧異，以日文版及英文版為準。

### 概述

KOAN Plus 是安裝在使用者裝置上的瀏覽器擴充功能，支援 Chrome 和 Firefox。開發者並未營運任何後端服務，本擴充功能也沒有網站流量分析、廣告或自動回報當機情形的功能。學務資料與驗證資訊均在使用者的裝置上處理，且僅傳送至執行該項操作所需的大阪大學服務。不過，使用者自行在聯絡表單填寫並送出的資訊，也會由 Google Forms 處理。詳見下方的「網路通訊」。

### 在裝置上處理及儲存的資料

KOAN Plus 可能會處理及儲存下列資料：

- KOAN 的課表、選課紀錄、停課及教室異動資訊、問卷名稱、填答狀態及開放期間、公告主旨及發布日期等中繼資料、成績、學分、GPA 與更新時間；
- CLE 的課程對應關係、作業名稱、繳交期限、繳交及評分狀態、未讀訊息數、課程通知的主旨、內文及日期時間、教材的檔名及下載 URL、本機下載開始紀錄（最多 2,000 個檔案版本識別碼），以及更新時間；
- 顯示設定及協調更新作業所用的時間戳記；
- 若已設定自動登入或多重要素驗證（MFA）輔助功能，則包括大阪大學個人ID、密碼、用來依時間產生驗證碼的密鑰（TOTP 密鑰）、暫時解除碼，以及使用者是否同意使用 MFA 的紀錄。

CLE 的課程通知與訊息分屬不同類型的資料。為了顯示課程通知，擴充功能會取得並快取通知內文，但不會預先擷取 CLE 訊息或 KOAN 公告的內文。

移轉 MFA 設定時，若您使用攝影機掃描 QR 碼，KOAN Plus 只會在裝置上暫時處理影像，不會錄影、儲存影像或將影像傳送至外部。

儀表板資料與顯示設定會儲存在擴充功能專屬的 `localStorage`。登入憑證及 MFA 資料會以 AES-GCM（256 位元）加密，並與無法匯出的加密金鑰一併儲存在 IndexedDB。用於協調分頁及更新作業的暫存資訊會儲存在瀏覽器擴充功能的工作階段儲存空間（`chrome.storage.session`）。
擴充功能使用 `chrome.storage.local` 儲存顯示語言設定，供 KOAN 公告頁面上的擴充功能指令碼讀取，並儲存用來遵守伺服器指定的等候時間及控制驗證資訊重送的狀態。

在裝置上加密的目的，是避免他人直接開啟儲存的資料就能以明文讀取登入憑證。由於同一個擴充功能執行環境可以存取金鑰及密文，一旦裝置、瀏覽器使用者設定檔或擴充功能執行環境遭入侵，這項加密措施便無法提供保護。

### 網路通訊

本擴充功能具備下列大阪大學網域的主機存取權限，並會與這些網域通訊：

- `https://koan.osaka-u.ac.jp`：KOAN 資料
- `https://www.cle.osaka-u.ac.jp`：CLE 資料及登入
- `https://ou-idp.auth.osaka-u.ac.jp`：身分驗證
- `https://auth-mfa.auth.osaka-u.ac.jp`：MFA 註冊及驗證

發送請求時會沿用使用者現有的瀏覽器工作階段。工作階段 Cookie 由瀏覽器管理，KOAN Plus 不會要求 Cookie API 的 cookies 權限。

自動登入功能會將大阪大學個人ID及密碼傳送至所需的大阪大學身分驗證服務。MFA 輔助功能會在裝置上使用已儲存的 TOTP 密鑰產生驗證碼，並傳送驗證碼以進行驗證。在 Firefox 中，僅在使用者授予的選用資料權限 `authenticationInfo` 有效期間，才會傳送登入憑證或驗證碼。若使用者拒絕授權或撤銷權限，KOAN Plus 就不會將登入憑證或驗證碼提供給驗證頁面，裝置上已加密的資料則會保留。

啟用自動登入後，當儀表板顯示於畫面上且裝置已連上網路時，系統會自動更新已過期的學務資料，包括成績及公告列表的中繼資料。不同分頁會重複使用快取的結果。儀表板隱藏或裝置離線時，不會啟動新的自動同步作業。使用者仍可手動更新。停用自動登入後，定期自動同步也會停止。

設定頁面的「聯絡我們」連結會開啟 `docs.google.com` 上的 Google Forms 表單。每次開啟連結時，KOAN Plus 的版本號都會以預先填入表單的 URL 參數傳送給 Google。User-Agent 包含瀏覽器及作業系統資訊。在 Firefox 中，只有在已授予選用資料權限 `technicalAndInteraction` 時，才會附加 User-Agent。若未授權或無法確認授權狀態，就不會附加 User-Agent 參數。Chrome 則會照常附加 User-Agent。使用者在表單中填寫並送出的資訊，由 Google 依其適用的條款及隱私權政策處理。使用者可自行決定是否使用聯絡表單，表單絕不會自動開啟。

### 維護者不會自動蒐集的資料

KOAN Plus 不會自動將登入憑證、TOTP 密鑰、成績、課表、公告資料、CLE 資料、瀏覽紀錄、流量分析事件或當機報告傳送給維護者。本擴充功能也不會為了將資料儲存在裝置上而預先擷取公告或 CLE 訊息的內文。

### 資料保留期間及刪除方式

儀表板資料會保留在裝置上的擴充功能儲存空間，直到資料被新資料取代、由使用者或瀏覽器清除，或擴充功能遭移除為止。已儲存的登入資訊及 MFA 資料會保留到使用者執行相應的刪除操作、擴充功能儲存空間遭清除，或擴充功能遭移除為止。

使用者可在擴充功能設定中分別刪除登入憑證及 MFA 資料。移除擴充功能或清除其網站資料，即會刪除儲存在裝置上的資料。送至 Google Forms 的資料由表單管理者及 Google 管理，無法透過 KOAN Plus 刪除。

### 權限

KOAN Plus 會要求下列權限：

- `scripting`：在 KOAN/CLE 分頁中執行受限的資料擷取及頁面操作；
- `tabs`：尋找、開啟、更新及關閉驗證分頁和 CLE 分頁；
- `storage`：使用 `chrome.storage.session` 暫存協調更新作業及分頁所需的資訊，使用 `chrome.storage.local` 儲存與 KOAN 公告頁面共用的顯示語言設定，以及管理伺服器等候時間及驗證資訊重送所需的狀態；
- `downloads`：將 CLE 教材儲存至使用者的下載資料夾；
- `downloads.ui`（僅限 Chrome）：批次儲存教材時暫時隱藏 Chrome 的下載提示泡泡，避免每儲存一個檔案就閃現一次；
- Firefox 的選用資料蒐集權限：用於驗證資訊的 `authenticationInfo`，以及用於在聯絡表單中附加瀏覽器 User-Agent 的 `technicalAndInteraction`；
- 上述四個大阪大學網域的主機存取權限。

## 한국어

이 번역문은 참고용이며, 내용이 서로 다를 경우 일본어판과 영어판이 우선합니다.

### 개요

KOAN Plus는 사용자의 기기에 설치하는 Chrome 및 Firefox용 브라우저 확장 프로그램입니다. 개발자가 운영하는 백엔드가 없으며, 접속 통계 분석, 광고, 비정상 종료 자동 보고 기능도 없습니다. 학사 정보와 인증 정보는 사용자 기기에서 처리하며, 요청한 작업에 필요한 오사카대학 서비스로만 전송합니다. 다만 사용자가 선택 사항인 문의 양식에 입력하여 제출한 정보는 Google Forms에서도 처리합니다. 자세한 내용은 아래 ‘네트워크 통신’ 항목을 참조하세요.

### 기기에서 처리하고 저장하는 데이터

KOAN Plus는 다음 데이터를 처리하고 저장할 수 있습니다.

- KOAN 시간표, 수강 신청 과목, 휴강 및 강의실 변경 정보, 설문 제목·응답 상태·실시 기간, 공지 제목과 게시일 등의 메타데이터, 성적, 학점, GPA, 업데이트 일시
- CLE 과목 연결 정보, 과제 제목, 제출 기한, 제출 및 채점 상태, 읽지 않은 메시지 수, 수업 공지의 제목·본문·일시, 수업 자료의 파일 이름 및 다운로드 URL, 기기 내 다운로드 시작 기록(파일 버전 식별자 최대 2,000개), 업데이트 일시
- 표시 설정 및 업데이트 조정에 사용하는 타임스탬프
- 자동 로그인 또는 다단계 인증(MFA) 지원 기능을 설정한 경우 오사카대학 개인 ID, 비밀번호, 시간 기반 인증 코드 생성에 사용하는 비밀 키(TOTP 비밀 키), 임시 해제 코드, MFA 사용 동의 여부

CLE 수업 공지와 메시지는 서로 다른 정보입니다. 수업 공지는 화면에 표시하기 위해 본문도 불러와 캐시에 저장합니다. CLE 메시지 본문과 KOAN 공지 본문은 미리 불러오지 않습니다.

MFA 설정을 이전할 때 카메라로 QR 코드를 스캔하는 경우, KOAN Plus는 기기 내에서만 영상을 일시적으로 처리합니다. 영상을 녹화하거나 저장하거나 외부로 전송하지 않습니다.

대시보드 데이터와 표시 설정은 확장 프로그램 전용 `localStorage`에 저장합니다. 로그인 인증 정보와 MFA 데이터는 AES-GCM(256비트)으로 암호화한 후 내보낼 수 없는 암호화 키와 함께 IndexedDB에 저장합니다. 탭과 업데이트를 조정하는 데 사용하는 임시 정보는 브라우저 확장 프로그램의 세션 저장소(`chrome.storage.session`)에 저장합니다.
`chrome.storage.local`에는 KOAN 공지 페이지에서 실행되는 확장 프로그램 스크립트와 공유할 표시 언어 설정을 저장합니다. 서버가 지정한 대기 시간을 지키고 인증 정보 재전송을 제어하는 데 필요한 상태도 여기에 저장합니다.

기기에서 데이터를 암호화하는 목적은 저장된 데이터를 열어 인증 정보를 평문으로 바로 읽을 수 없도록 하는 것입니다. 같은 확장 프로그램 실행 환경에서 암호화 키와 암호문에 모두 접근할 수 있으므로 기기, 브라우저 프로필 또는 확장 프로그램 실행 환경이 침해된 경우에는 이러한 암호화로 데이터를 보호할 수 없습니다.

### 네트워크 통신

이 확장 프로그램은 다음 오사카대학 도메인에 대한 호스트 접근 권한을 보유하며 해당 도메인과 통신합니다.

- `https://koan.osaka-u.ac.jp` — KOAN 데이터
- `https://www.cle.osaka-u.ac.jp` — CLE 데이터 및 로그인
- `https://ou-idp.auth.osaka-u.ac.jp` — 인증
- `https://auth-mfa.auth.osaka-u.ac.jp` — MFA 등록 및 인증

요청에는 사용자의 기존 브라우저 세션을 사용합니다. 세션 쿠키는 브라우저에서 관리하며 KOAN Plus는 Cookie API의 cookies 권한을 요청하지 않습니다.

자동 로그인 기능은 오사카대학 개인 ID와 비밀번호를 로그인에 필요한 오사카대학 인증 서비스로 전송합니다. MFA 지원 기능은 저장된 TOTP 비밀 키로 기기에서 인증 코드를 생성하고 인증을 위해 이 코드를 전송합니다. Firefox에서는 선택적 데이터 권한인 `authenticationInfo`가 허용된 동안에만 인증 정보와 코드를 전송합니다. 권한이 거부되거나 철회되면 KOAN Plus는 인증 페이지에 인증 정보나 코드를 제공하지 않습니다. 기기에 암호화하여 저장한 데이터는 유지됩니다.

자동 로그인이 켜져 있으면 대시보드가 화면에 표시되고 기기가 온라인 상태인 동안 성적과 공지 목록의 메타데이터를 비롯한 오래된 학사 정보를 자동으로 업데이트합니다. 캐시에 저장된 결과는 여러 탭에서 재사용합니다. 대시보드가 보이지 않거나 기기가 오프라인 상태이면 새 자동 동기화를 시작하지 않습니다. 수동 업데이트도 가능합니다. 자동 로그인을 끄면 주기적인 자동 동기화도 중지됩니다.

설정 화면의 ‘문의’ 링크를 열면 `docs.google.com`의 Google Forms 양식이 열립니다. 링크를 열 때마다 양식을 미리 채우기 위한 URL 매개변수로 KOAN Plus 버전이 Google에 전송됩니다. User-Agent에는 브라우저와 운영체제에 관한 정보가 포함됩니다. Firefox에서는 선택적 데이터 권한인 `technicalAndInteraction`이 허용된 경우에만 User-Agent를 추가합니다. 권한이 없거나 허용 여부를 확인할 수 없으면 User-Agent 매개변수를 추가하지 않습니다. Chrome에서는 기존과 같이 User-Agent를 추가합니다. 사용자가 양식에 입력하여 제출한 정보는 Google이 해당 약관 및 개인정보 처리방침에 따라 처리합니다. 문의 양식 사용은 선택 사항이며 양식이 자동으로 열리는 일은 없습니다.

### 유지관리자가 자동으로 수집하지 않는 데이터

KOAN Plus는 인증 정보, TOTP 비밀 키, 성적, 시간표, 공지 데이터, CLE 데이터, 방문 기록, 접속 통계 분석 이벤트 또는 비정상 종료 보고서를 유지관리자에게 자동으로 전송하지 않습니다. 또한 기기에 저장하기 위해 공지 본문이나 CLE 메시지 본문을 미리 불러오지 않습니다.

### 보관 기간 및 삭제

기기의 대시보드 데이터는 새 데이터로 대체되거나 사용자 또는 브라우저가 데이터를 지우거나 확장 프로그램이 삭제될 때까지 확장 프로그램의 저장소에 보관됩니다. 저장된 로그인 정보와 MFA 데이터는 해당 삭제 기능을 사용하거나 확장 프로그램 저장소를 비우거나 확장 프로그램을 삭제할 때까지 보관됩니다.

사용자는 확장 프로그램 설정에서 로그인 인증 정보와 MFA 데이터를 각각 삭제할 수 있습니다. 확장 프로그램을 삭제하거나 해당 사이트 데이터를 지우면 기기에 저장된 데이터가 삭제됩니다. Google Forms에 제출된 데이터는 양식 운영자와 Google이 관리하며 KOAN Plus에서는 삭제할 수 없습니다.

### 권한

KOAN Plus는 다음 권한을 요청합니다.

- `scripting` — KOAN/CLE 탭에서 제한된 데이터 가져오기 및 페이지 조작 수행
- `tabs` — 인증 및 CLE 탭 검색, 열기, 업데이트, 닫기
- `storage` — `chrome.storage.session`에 탭과 업데이트 조정 정보를 임시로 저장하고, `chrome.storage.local`에 KOAN 공지 페이지와 공유하는 표시 언어 설정 및 서버 대기 시간과 인증 정보 재전송을 관리하는 데 필요한 상태 저장
- `downloads` — CLE 수업 자료를 사용자의 다운로드 폴더에 저장
- `downloads.ui`(Chrome 전용) — 자료를 일괄 저장할 때 파일마다 Chrome 다운로드 말풍선이 깜박이지 않도록 일시적으로 숨김
- Firefox의 선택적 데이터 수집 권한 — 인증 정보에 사용하는 `authenticationInfo`와 문의 양식에 브라우저 User-Agent를 추가하는 데 사용하는 `technicalAndInteraction`
- 위에 나열한 오사카대학 도메인 4개에 대한 호스트 접근 권한
