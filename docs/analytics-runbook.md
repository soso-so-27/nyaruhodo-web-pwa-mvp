# Analytics Runbook

更新日: 2026-08-14

## 目的

公開後の状態を、推測ではなく管理画面の構造化データから同じ基準で判断する。分析は読み取り専用とし、修正や本番操作は別の明示指示で行う。

## 合言葉

| 合言葉 | 対象 |
|---|---|
| `初動分析` | 公開側の直近60分と公開後累計。写真先行オンボの保存、4匹表示、選択結果 |
| `夜便分析` | 公開側の直近60分と当日。20時便の予約、確認、4匹表示、選択結果 |
| `週次分析` | 公開側の7日。流入、写真保存、再利用、端末、未解決 |
| `分析` | 19時前は初動分析、19時以降は夜便分析 |

## 事実の扱い

- 数字は人やアカウントではなく、ログインIDまたは匿名ブラウザIDとして報告する。
- `direct` は「流入元不明」とし、ThreadsやDM由来と推定しない。
- 管理画面の「公開側」を使用し、管理者・既知のQAを除外する。ただし過去の匿名QAは混ざる可能性を注記する。
- 同一ID・同一原因の連続イベントは、管理画面の論理的な「出来事」単位で数える。
- 後続で4匹表示、選択結果保存、配達成立などの成功まで進んだ失敗は回復済みとし、未解決に含めない。
- 母数が小さい間は率だけで良否を断定せず、分子と分母を併記する。
- 前回スナップショットがない項目は「増減不明」とする。

## 運用判定

- **赤**: 直近30分の未解決、または60分以内に同じ失敗が2 ID以上へ波及。対象IDの後続イベントを直ちに確認する。
- **黄**: 30分より前の未解決のみ。新規再発を監視する。
- **緑**: 未解決なし。回復済み・想定内は別記する。

20時15分以降は、`20時便の確認を開始` と `20時便が成立` の識別ID差を最優先で確認する。差があり、未解決の夜便確認失敗がある場合は赤として扱う。

## 報告書式

```text
結論: 緑 / 黄 / 赤

事実
- 入口: 現在値（前回差）
- 写真保存: 現在値（前回差）
- 4匹表示・ねこだより確定・選ばず完了: 現在値（前回差）
- 未解決: 出来事件数 / 影響ID / 最新時刻
- 20時便: 予約 / 確認開始 / 成立 / 4匹表示 / ねこだより確定・選ばず完了

判断
- 事実から言えること
- まだ言えないこと

次にすること
1. 最大3件
```

## スナップショット

- 保存先: `artifacts/analytics-snapshots/`
- Gitには追加しない。
- 管理画面の「Codex分析用データ」だけを保存し、生イベント一覧や認証情報は保存しない。
- 比較は同じ `audience` と `period` の直前スナップショットに対して行う。

## Codexの取得経路

- 通常は本番管理画面へのブラウザログインを使わず、`scripts/read-production-analytics.mjs` で本番DBを読み取り専用集計する。
- リポジトリにリンク済みの本番SupabaseへCLI認証で接続し、接続情報はプロセス内だけで使う。リポジトリや一時ファイルへ保存しない。
- スクリプトはローカルSupabaseを本番として読むことを既定で拒否する。
- DB集計が使えない場合のみ、管理画面の構造化JSONを代替経路として使う。

## Analytics RLSの適用確認

`20260812112500_harden_analytics_event_user_id_rls.sql` は、公開clientからの
`user_id` 偽装を防ぐ。適用は他のmigrationと同じくmigration-firstで行い、
アプリコードを先に公開しない。

適用前後に次を確認する。

1. `npm run test:analytics-rls` が通る
2. ローカルSupabase上で `npm run test:analytics-rls:db` が通る
3. 本番の `pg_policies` とtable権限を読み取り専用で確認し、両analytics tableのINSERT
   policyがanon/authenticated各1本だけで、`WITH CHECK (true)` や別名の
   permissive policyがないことを確認する
4. ローカルSupabaseのE2Eで、anonの`user_id=null`、authenticatedのnull/自分IDは成功し、anonの非null、
   authenticatedの他人IDは拒否されることを確認する
5. ローカルSupabaseの静的契約テストとE2Eで、browserにはINSERT以外（SELECT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER）の
   table権限がなく、service roleの集計・削除は継続する

本番では検証用イベントのINSERT・UPDATE・DELETEを行わない。policyと権限の
catalog確認、および既存管理集計の読み取りだけで確認する。

browser writerは`upsert`を使わない。通常のbatch INSERTを行い、主キー重複時だけ
1行ずつ再INSERTする。単行の`23505`かつ対象tableの`*_pkey`だけを送信済みとして
扱う。batch全体の`23505`を成功扱いすると、新規行を含むstatement全体がrollback
されているのにqueueから消してしまうため禁止する。browserへ`SELECT(id)`をgrant
して重複回避する方式も採用しない。

policy変更は過去の偽装行を修復しない。既存の`user_id`と`anonymous_id`の組は
read-onlyで別途監査し、UPDATE/DELETEによるcleanupは明示承認を得た別工程にする。
また、任意のanonymous ID・event内容・大量送信はこのRLSだけでは防げない。
PMF判断の信頼境界をさらに上げる段階では、server ingestion、event whitelist、
payload上限、rate limitへ移行し、browser table INSERTを廃止する。
