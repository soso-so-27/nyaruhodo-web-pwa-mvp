"use client";

import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";

import { createBrowserSupabaseClient } from "../../../lib/supabase/browser";
import { getOrCreateAnonymousId } from "../../../lib/identity/anonymousId";
import type {
  AnalyticsAudience,
  AnalyticsJourneyCase,
  AnalyticsPeriodKey,
} from "../../../lib/analytics/adminAnalytics";

type Metric = {
  key: string;
  label: string;
  events: number;
  users: number;
};

type FunnelStep = Metric & {
  previousUsers: number | null;
  fromPreviousRate: number | null;
  fromStartRate: number | null;
};

type FourChoiceMetric = {
  key: string;
  label: string;
  cohorts: number;
  actors: number;
  events: number;
};

type FourChoiceFunnelStep = FourChoiceMetric & {
  previousCohorts: number | null;
  fromPreviousRate: number | null;
  fromAssignedRate: number | null;
};

type PreviewOnboardingAnalytics = {
  funnel: FunnelStep[];
  skipped: Metric;
  conversion: {
    selectedUsers: number;
    photoSubmittedUsers: number;
    committedUsers: number;
    selectedToPhotoSubmittedRate: number | null;
    selectedToCommittedRate: number | null;
  };
};

type PhotoFirstOnboardingAnalytics = {
  funnel: FunnelStep[];
  skipped: Metric;
};

type AnalyticsResponse = {
  period: AnalyticsPeriodKey;
  audience: AnalyticsAudience;
  generatedAt: string;
  range: { from: string; to: string };
  totalEvents: number;
  eventLimitReached: boolean;
  internalIdentityLimitReached: boolean;
  overview: Metric[];
  funnel: FunnelStep[];
  newOnboardingFunnel: FunnelStep[];
  photoFirstOnboarding?: PhotoFirstOnboardingAnalytics;
  previewOnboarding?: PreviewOnboardingAnalytics;
  returningFunnel: FunnelStep[];
  handoffFunnel: FunnelStep[];
  fourChoiceHealth?: {
    metrics: FourChoiceMetric[];
    funnel: FourChoiceFunnelStep[];
  };
  sourceBreakdown: Array<{
    source: string;
    introUsers: number;
    submittedUsers: number;
    openedUsers: number;
    reservedUsers: number;
  }>;
  deliveryHealth: Metric[];
  installHealth: Metric[];
  environment: {
    devices: Array<{ key: string; users: number }>;
    contexts: Array<{ key: string; users: number }>;
  };
  journeyCases: AnalyticsJourneyCase[];
  retention: {
    photoSubmitters: number;
    repeatSubmitters: number;
    returningDaySubmitters: number;
    d1EligibleSubmitters: number;
    d1Revisiters: number;
    d1ReturnSubmitters: number;
    d1ExchangeReturnSubmitters: number;
    d1RevisitRate: number | null;
    d1ReturnRate: number | null;
    d1ExchangeReturnRate: number | null;
  };
  operationalStatus: {
    level: "ok" | "watch" | "action";
    unresolvedIncidents: number;
    affectedActors: number;
    freshIncidents: number;
    spreadIssueCount: number;
    latestAt: string | null;
    expectedReentrySurge: {
      events: number;
      actors: number;
      maxEventsPerActor: number;
      unidentifiedEvents: number;
      latestAt: string | null;
      windowMinutes: number;
    } | null;
  };
  errorSummary: Array<{
    eventName: string;
    errorCode: string | null;
    incidents: number;
    events: number;
    users: number;
    latestAt: string;
  }>;
  issueSummary: {
    recovered: IssueSummaryRow[];
    expected: IssueSummaryRow[];
  };
  diagnosticEventsExcluded: boolean;
  audienceCounts: {
    productEvents: number;
    internalEvents: number;
    internalActors: number;
  };
  recentErrors: SafeEvent[];
  recentEvents: SafeEvent[];
};

type IssueSummaryRow = {
  eventName: string;
  errorCode: string | null;
  incidents?: number;
  events: number;
  users: number;
  latestAt: string;
};

type SafeEvent = {
  createdAt: string;
  eventName: string;
  source: string;
  route: string | null;
  surface: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  anonymousId: string | null;
  userId: string | null;
  journeyId: string | null;
  submissionId: string | null;
  incidentEvents?: number;
  incidentFirstAt?: string;
};

const PERIODS: Array<{ key: AnalyticsPeriodKey; label: string }> = [
  { key: "launch", label: "公開後" },
  { key: "60m", label: "直近60分" },
  { key: "today", label: "きょう" },
  { key: "yesterday", label: "きのう" },
  { key: "7d", label: "7日" },
  { key: "28d", label: "28日" },
];

const AUDIENCES: Array<{ key: AnalyticsAudience; label: string }> = [
  { key: "product", label: "公開側" },
  { key: "internal", label: "内部・QA" },
];

const SOURCE_LABELS: Record<string, string> = {
  instagram_bio: "Instagram bio",
  instagram_story: "Instagram ストーリーズ",
  instagram_dm: "Instagram DM",
  instagram: "Instagram",
  referral: "紹介リンク",
  threads: "Threads",
  direct: "流入元不明（srcなし）",
  unknown: "流入元不明（旧記録）",
};

const ENVIRONMENT_LABELS: Record<string, string> = {
  ios: "iPhone / iPad",
  android: "Android",
  desktop: "PC",
  other: "その他",
  standalone: "ホーム画面アプリ",
  instagram: "Instagram内ブラウザ",
  line: "LINE内ブラウザ",
  facebook: "Facebook内ブラウザ",
  wechat: "WeChat内ブラウザ",
  embedded_other: "その他のアプリ内ブラウザ",
  embedded_unknown: "アプリ内ブラウザ（旧記録）",
  browser: "Safari / Chrome",
  unknown: "不明・旧記録",
};

const EVENT_LABELS: Record<string, string> = {
  app_error: "画面エラー",
  photo_upload_error: "写真の読み込み・保存失敗",
  onboarding_delivery_failure: "最初のねこだより準備失敗",
  onboarding_delivery_error: "最初のねこだより作成失敗",
  onboarding_delivery_blocked: "最初のねこだよりを用意できなかった",
  onboarding_handoff_restore_failed: "外部ブラウザへの引き継ぎ失敗",
  delivery_reveal_photo_error: "とどいた写真の表示失敗",
  delivery_reveal_photo_rendered: "とどいた写真を実表示",
  evening_delivery_check_failure: "20時便の確認失敗",
  evening_delivery_check_failed: "20時便の確認失敗",
  evening_delivery_check_timeout: "20時便の確認が長時間化",
  exchange_rejected_expired: "20時便の受取期限超過",
  anonymous_auth_failed: "匿名認証失敗",
  anonymous_auth_unavailable: "匿名認証が無効",
  sleeping_photo_backup_failed: "投稿写真のバックアップ失敗",
  photo_original_preservation_failed: "原本写真の保全失敗",
  cat_gallery_restore_failed: "うちのこ写真の復元失敗",
  evening_choice_own_record_clicked: "4匹保存後にうちのこを開いた",
  onboarding_preview_started: "先に4匹を用意し始めた",
  onboarding_preview_shown: "先に4匹を表示した",
  onboarding_preview_selected: "先に気になる1匹を選んだ",
  onboarding_photo_invite_click: "自分の写真へ進んだ",
  onboarding_preview_committed: "選んだ1匹を確定した",
  onboarding_preview_skipped: "先に選ぶ体験を見送った",
  onboarding_preview_commit_resolved_skipped:
    "別の操作ですでに見送られ、写真だけを保存した",
};

export default function AdminAnalyticsClient() {
  const [period, setPeriod] = useState<AnalyticsPeriodKey>("launch");
  const [audience, setAudience] = useState<AnalyticsAudience>("product");
  const [refreshToken, setRefreshToken] = useState(0);
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isCancelled = false;

    async function loadAnalytics() {
      setIsLoading(true);
      setError("");

      try {
        const headers = new Headers();
        const supabase = createBrowserSupabaseClient();
        const { data: sessionData } = supabase
          ? await supabase.auth.getSession()
          : { data: { session: null } };
        const accessToken = sessionData.session?.access_token;

        if (accessToken) {
          headers.set("Authorization", `Bearer ${accessToken}`);
        }
        headers.set("X-Analytics-Anonymous-Id", getOrCreateAnonymousId());

        const response = await fetch(
          `/api/admin/analytics?period=${period}&audience=${audience}`,
          {
            cache: "no-store",
            headers,
          },
        );

        if (!response.ok) {
          if (!isCancelled) {
            setData(null);
            setError(
              response.status === 403
                ? "管理者としてログインしたときだけ表示できます。"
                : "アナリティクスを読み込めませんでした。",
            );
          }
          return;
        }

        const body = (await response.json()) as AnalyticsResponse;
        if (!isCancelled) {
          setData(body);
        }
      } catch {
        if (!isCancelled) {
          setData(null);
          setError("アナリティクスを読み込めませんでした。");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadAnalytics();
    const refreshInterval = window.setInterval(loadAnalytics, 60_000);

    return () => {
      isCancelled = true;
      window.clearInterval(refreshInterval);
    };
  }, [audience, period, refreshToken]);

  const operationalStatus = data?.operationalStatus;
  const recoveredIssues = data?.issueSummary?.recovered ?? [];
  const expectedIssues = data?.issueSummary?.expected ?? [];

  return (
    <main style={styles.page}>
      <header style={styles.header}>
        <div>
          <p style={styles.kicker}>運用</p>
          <h1 style={styles.title}>初動アナリティクス</h1>
          <p style={styles.intro}>
            投稿3の入口から、最初のねこだよりと次の20時便までを識別IDとイベントで確認します。
          </p>
        </div>
        <nav style={styles.adminLinks} aria-label="管理画面">
          <a href="/admin/animation-preview" style={styles.adminLink}>
            ひらいたか確認
          </a>
          <a href="/admin/board-v2" style={styles.adminLink}>
            ねこだより確認
          </a>
        </nav>
      </header>

      <section style={styles.toolbar} aria-label="集計期間">
        <div style={styles.filterGroups}>
          <div style={styles.periodTabs} aria-label="集計対象">
            {AUDIENCES.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setAudience(item.key)}
                aria-pressed={audience === item.key}
                style={{
                  ...styles.periodButton,
                  ...(audience === item.key ? styles.periodButtonActive : {}),
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div style={styles.periodTabs} aria-label="集計期間">
            {PERIODS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setPeriod(item.key)}
                aria-pressed={period === item.key}
                style={{
                  ...styles.periodButton,
                  ...(period === item.key ? styles.periodButtonActive : {}),
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div style={styles.refreshGroup}>
          {data ? (
            <span style={styles.updatedAt}>
              {formatTime(data.generatedAt)}更新・60秒ごと
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => setRefreshToken((value) => value + 1)}
            disabled={isLoading}
            style={styles.refreshButton}
          >
            {isLoading ? "更新中" : "更新"}
          </button>
        </div>
      </section>

      {isLoading && !data ? <p style={styles.stateText}>読み込み中...</p> : null}
      {error ? <p style={styles.errorText}>{error}</p> : null}

      {data ? (
        <>
          <Notice tone={data.audience === "product" ? "success" : "warning"}>
            {data.audience === "product"
              ? "公開側の記録です。数字は実人数ではなく、ログインIDまたは匿名ブラウザIDです。ブラウザを移ると同じ人でも別IDになります。"
              : "管理者端末、リセットURLの検証、管理画面だけを表示しています。"}
          </Notice>
          {data.audience === "product" ? (
            <Notice tone="warning">
              過去の匿名QAは自動判別できない場合があります。「公開後」を公開実績の基準にしてください。
            </Notice>
          ) : null}
          {data.eventLimitReached ? (
            <Notice tone="warning">
              20,000件の取得上限に達しています。この期間の数字は一部です。
            </Notice>
          ) : null}
          {data.internalIdentityLimitReached ? (
            <Notice tone="warning">
              管理者端末の識別に使う記録が20,000件を超えています。公開側と管理者側の振り分けは一部不完全です。
            </Notice>
          ) : null}
          <OperationalStatusPanel status={data.operationalStatus} />

          <section style={styles.section} aria-labelledby="overview-title">
            <SectionHeading
              id="overview-title"
              title="いまの入口"
              note={`${formatRange(data.range.from, data.range.to)}・全 ${data.totalEvents.toLocaleString()} イベント`}
            />
            <div style={styles.metricGrid}>
              {data.overview.map((metric) => (
                <MetricCard
                  key={metric.key}
                  metric={metric}
                  tone={
                    metric.key === "needs_attention"
                      ? getOperationalTone(operationalStatus?.level)
                      : "default"
                  }
                />
              ))}
            </div>
          </section>

          <section style={styles.section} aria-labelledby="funnel-title">
            <SectionHeading
              id="funnel-title"
              title="新規オンボ"
              note="はじめて来た人が、最初のねこだよりまで順番どおり進んだ記録"
            />
            <FunnelTable steps={data.newOnboardingFunnel ?? data.funnel} />
          </section>

          {data.photoFirstOnboarding ? (
            <section
              style={styles.section}
              aria-labelledby="photo-first-onboarding-title"
            >
              <SectionHeading
                id="photo-first-onboarding-title"
                title="現行ねこくじオンボ"
                note="ねこくじの説明から、自分の写真保存、4匹の表示・選択・確定まで進んだ記録"
              />
              <FunnelTable steps={data.photoFirstOnboarding.funnel} />
              <AnalyticsTable
                columns={["結果", "識別ID", "イベント"]}
                rows={[
                  [
                    data.photoFirstOnboarding.skipped.label,
                    `${data.photoFirstOnboarding.skipped.users} ID`,
                    `${data.photoFirstOnboarding.skipped.events} イベント`,
                  ],
                ]}
              />
            </section>
          ) : null}

          {data.previewOnboarding ? (
            <section
              style={styles.section}
              aria-labelledby="preview-onboarding-title"
            >
              <SectionHeading
                id="preview-onboarding-title"
                title="旧・選択先行オンボ"
                note="先に1匹を選んだ人が、自分の写真保存と選択確定まで進んだか"
              />
              <FunnelTable steps={data.previewOnboarding.funnel} />
              <PreviewOnboardingConversionTable
                analytics={data.previewOnboarding}
              />
            </section>
          ) : null}

          <section style={styles.section} aria-labelledby="returning-title">
            <SectionHeading
              id="returning-title"
              title="初回夜便"
              note="オンボで次の20時便を予約した人が、便を開くまで"
            />
            <FunnelTable steps={data.returningFunnel ?? []} />
          </section>

          <section style={styles.section} aria-labelledby="handoff-title">
            <SectionHeading
              id="handoff-title"
              title="引き継ぎ・復元"
              note="LINEやInstagram内ブラウザから、Safari/Chromeへ渡した流れ"
            />
            <FunnelTable steps={data.handoffFunnel ?? []} />
          </section>

          <section style={styles.section} aria-labelledby="delivery-title">
            <SectionHeading
              id="delivery-title"
              title="今夜のねこだより"
              note="20時以降は、開始した識別IDと成立した識別IDが一致するかを確認"
            />
            <div style={styles.metricGridCompact}>
              {data.deliveryHealth.map((metric) => (
                <MetricCard
                  key={metric.key}
                  metric={metric}
                  compact
                  tone={getDeliveryMetricTone(metric.key)}
                />
              ))}
            </div>
          </section>

          {data.fourChoiceHealth ? (
            <section
              style={styles.section}
              aria-labelledby="four-choice-title"
            >
              <SectionHeading
                id="four-choice-title"
                title="4枚から1枚を選ぶ"
                note="同じ識別ID・配達日・割当・便IDが一致した記録だけを、1便単位で集計"
              />
              <AnalyticsTable
                columns={["配信状態", "便", "識別ID", "イベント"]}
                rows={data.fourChoiceHealth.metrics
                  .filter((metric) =>
                    [
                      "four_choice_assigned",
                      "four_choice_exact_four_served",
                      "four_choice_fallback_single",
                      "four_choice_dismissed",
                      "four_choice_skipped",
                      "four_choice_auto_skipped",
                    ].includes(metric.key),
                  )
                  .map((metric) => [
                    metric.label,
                    `${metric.cohorts} 便`,
                    `${metric.actors} ID`,
                    `${metric.events} イベント`,
                  ])}
              />
              <FourChoiceFunnelTable steps={data.fourChoiceHealth.funnel} />
            </section>
          ) : null}

          <section style={styles.section} aria-labelledby="journey-cases-title">
            <SectionHeading
              id="journey-cases-title"
              title="一人ずつの流れ"
              note="率ではなく、期間内の最初の写真記録から別日の行動までを最大10ケースで確認"
            />
            {data.journeyCases.length > 0 ? (
              <JourneyCasesList cases={data.journeyCases} />
            ) : (
              <p style={styles.emptyText}>
                この期間には、写真記録から始まるケースがまだありません。
              </p>
            )}
          </section>

          <section style={styles.twoColumnSection}>
            <div style={styles.column}>
              <SectionHeading
                id="environment-title"
                title="端末と入口"
                note="同じ人が複数環境で開くと、別の識別IDとして重複します"
              />
              <div style={styles.environmentGrid}>
                <BreakdownList
                  title="端末"
                  rows={data.environment.devices}
                />
                <BreakdownList
                  title="開いた場所"
                  rows={data.environment.contexts}
                />
              </div>
            </div>
            <div style={styles.column}>
              <SectionHeading
                id="install-title"
                title="アプリとして残す"
                note="iPhoneの追加完了は直接取得できないため、次回PWA起動で確認"
              />
              <div style={styles.metricGridCompact}>
                {data.installHealth.map((metric) => (
                  <MetricCard key={metric.key} metric={metric} compact />
                ))}
              </div>
            </div>
          </section>

          <section style={styles.section} aria-labelledby="source-title">
            <SectionHeading
              id="source-title"
              title="どこから来たか"
              note="URLのsrc記録です。Threads返信やコピーURLは、srcがなければ「流入元不明」になります"
            />
            {data.sourceBreakdown.length > 0 ? (
              <AnalyticsTable
                columns={["入口", "オンボ表示ID", "写真保存ID", "即時便をひらいたID", "次便予約ID"]}
                rows={data.sourceBreakdown.map((row) => [
                  SOURCE_LABELS[row.source] ?? row.source,
                  `${row.introUsers} ID`,
                  `${row.submittedUsers} ID`,
                  `${row.openedUsers} ID`,
                  `${row.reservedUsers} ID`,
                ])}
              />
            ) : (
              <p style={styles.emptyText}>この期間の流入はまだありません。</p>
            )}
          </section>

          <section style={styles.section} aria-labelledby="retention-title">
            <SectionHeading
              id="retention-title"
              title="写真をもう一度追加したか"
              note="活動しただけのIDは数えず、写真保存の記録だけを使用"
            />
            <div style={styles.metricGridCompact}>
              <MetricCard
                metric={{
                  key: "submitters",
                  label: "写真保存があるID",
                  users: data.retention.photoSubmitters,
                  events: 0,
                }}
                compact
              />
              <MetricCard
                metric={{
                  key: "repeat",
                  label: "期間内に2枚以上",
                  users: data.retention.repeatSubmitters,
                  events: 0,
                }}
                compact
              />
              <MetricCard
                metric={{
                  key: "returning-day",
                  label: "別の日にも保存",
                  users: data.retention.returningDaySubmitters,
                  events: 0,
                }}
                compact
              />
              <MetricCard
                metric={{
                  key: "d1",
                  label: "翌日も保存",
                  users: data.retention.d1ReturnSubmitters,
                  events: 0,
                }}
                compact
              />
            </div>
            <AnalyticsTable
              columns={["翌日の行動", "対象ID", "実行ID", "率"]}
              rows={[
                [
                  "アプリへ再訪",
                  `${data.retention.d1EligibleSubmitters} ID`,
                  `${data.retention.d1Revisiters} ID`,
                  formatPercent(data.retention.d1RevisitRate),
                ],
                [
                  "写真を記録（非共有を含む）",
                  `${data.retention.d1EligibleSubmitters} ID`,
                  `${data.retention.d1ReturnSubmitters} ID`,
                  formatPercent(data.retention.d1ReturnRate),
                ],
                [
                  "写真を交換へ送る",
                  `${data.retention.d1EligibleSubmitters} ID`,
                  `${data.retention.d1ExchangeReturnSubmitters} ID`,
                  formatPercent(data.retention.d1ExchangeReturnRate),
                ],
              ]}
            />
          </section>

          <section style={styles.section} aria-labelledby="errors-title">
            <SectionHeading
              id="errors-title"
              title="未解決の出来事"
              note="同じID・同じ原因で重複した記録は、一つの出来事にまとめています"
            />
            {data.errorSummary.length > 0 ? (
              <>
                <AnalyticsTable
                  columns={[
                    "内容",
                    "コード",
                    "識別ID",
                    "出来事",
                    "生イベント",
                    "最新",
                  ]}
                  rows={data.errorSummary.map((item) => [
                    getEventLabel(item.eventName),
                    item.errorCode ?? "-",
                    `${item.users} ID`,
                    `${item.incidents} 件`,
                    `${item.events} 回`,
                    formatDate(item.latestAt),
                  ])}
                />
                <IssueList
                  events={data.recentErrors}
                  generatedAt={data.generatedAt}
                />
              </>
            ) : (
              <p style={styles.emptyText}>未解決の出来事はありません。</p>
            )}
          </section>

          {recoveredIssues.length > 0 || expectedIssues.length > 0 ? (
            <section style={styles.section} aria-labelledby="operational-notes-title">
              <SectionHeading
                id="operational-notes-title"
                title="回復済み・想定内"
                note="利用上の失敗として数えず、運用記録として残しているもの"
              />
              <AnalyticsTable
                columns={["扱い", "内容", "識別ID", "イベント", "最新"]}
                rows={[
                  ...recoveredIssues.map((item) => [
                    "回復済み",
                    getEventLabel(item.eventName),
                    `${item.users} ID`,
                    `${item.events} 回`,
                    formatDate(item.latestAt),
                  ]),
                  ...expectedIssues.map((item) => [
                    "想定内",
                    getEventLabel(item.eventName),
                    `${item.users} ID`,
                    `${item.events} 回`,
                    formatDate(item.latestAt),
                  ]),
                ]}
              />
            </section>
          ) : null}

          <details style={styles.details}>
            <summary style={styles.summary}>Codex分析用データ</summary>
            <p style={styles.exportNote}>
              公開側・期間・未解決判定を含む構造化データです。生の識別子と認証情報は含みません。
            </p>
            <pre
              data-codex-analytics-export="true"
              style={styles.exportPre}
            >
              {JSON.stringify(buildCodexAnalyticsExport(data), null, 2)}
            </pre>
          </details>

          <details style={styles.details}>
            <summary style={styles.summary}>直近の生イベントを見る</summary>
            <EventTable events={data.recentEvents} />
          </details>
        </>
      ) : null}
    </main>
  );
}

function OperationalStatusPanel({
  status,
}: {
  status: AnalyticsResponse["operationalStatus"];
}) {
  const reentrySurge = status.expectedReentrySurge;
  const content =
    status.level === "action"
      ? {
          eyebrow: "赤・いま確認",
          title: "新しい未解決があります",
          body: `直近30分の未解決が ${status.freshIncidents} 件あります。下の一覧で対象IDの後続に、到着や成功の記録があるか確認してください。`,
        }
      : status.level === "watch" && reentrySurge && status.unresolvedIncidents > 0
        ? {
            eyebrow: "黄・経過観察",
            title: "再入場ガードの急増と過去の未解決を監視",
            body: `直近${reentrySurge.windowMinutes}分の完了後再入場ガードが ${reentrySurge.events} 件あり、過去の未解決も ${status.unresolvedIncidents} 件残っています。新しい未解決への波及がないか確認してください。`,
          }
        : status.level === "watch" && reentrySurge
          ? {
              eyebrow: "黄・経過観察",
              title: "完了後の再入場ガードが急増しています",
              body: `未解決はありませんが、直近${reentrySurge.windowMinutes}分に再入場ガードが ${reentrySurge.events} 件ありました。導線ループや戻り先の問題がないか確認してください。`,
            }
          : status.level === "watch"
        ? {
            eyebrow: "黄・経過観察",
            title: "過去の未解決だけが残っています",
            body: `未解決は ${status.unresolvedIncidents} 件ありますが、直近30分に新しい記録はありません。再発が増えないか見守る状態です。`,
          }
        : {
            eyebrow: "緑・通常運転",
            title: "いま新しい異常は見えていません",
            body: "未解決の出来事はありません。回復した記録と想定内の記録は、赤から除いて別欄に残しています。",
          };
  const toneStyle =
    status.level === "action"
      ? styles.operationalAction
      : status.level === "watch"
        ? styles.operationalWatch
        : styles.operationalOk;

  return (
    <section
      aria-labelledby="operational-status-title"
      style={{ ...styles.operationalPanel, ...toneStyle }}
    >
      <div style={styles.operationalCopy}>
        <p style={styles.operationalEyebrow}>{content.eyebrow}</p>
        <h2 id="operational-status-title" style={styles.operationalTitle}>
          {content.title}
        </h2>
        <p style={styles.operationalBody}>{content.body}</p>
        {status.spreadIssueCount > 0 ? (
          <p style={styles.operationalSpread}>
            60分以内に同じ失敗が2 ID以上へ広がっています。
          </p>
        ) : null}
        {reentrySurge ? (
          <p style={styles.operationalSurge}>
            完了後の再入場ガード: {reentrySurge.events}件 / {reentrySurge.actors} ID
            {reentrySurge.unidentifiedEvents > 0
              ? `（IDなし ${reentrySurge.unidentifiedEvents}件）`
              : ""}
            ・最多 {reentrySurge.maxEventsPerActor}件/ID
          </p>
        ) : null}
      </div>
      <dl style={styles.operationalCounts}>
        <div style={styles.operationalCountRow}>
          <dt>未解決</dt>
          <dd>{status.unresolvedIncidents}件</dd>
        </div>
        <div style={styles.operationalCountRow}>
          <dt>影響ID</dt>
          <dd>{status.affectedActors} ID</dd>
        </div>
        <div style={styles.operationalCountRow}>
          <dt>最新</dt>
          <dd>{status.latestAt ? formatDate(status.latestAt) : "なし"}</dd>
        </div>
      </dl>
      <div style={styles.decisionGuide} aria-label="色の判断基準">
        <span><b style={styles.guideRed}>赤</b> 直近30分の未解決、または60分で同じ失敗が2 ID以上</span>
        <span><b style={styles.guideYellow}>黄</b> 30分より前の未解決、または完了後の再入場ガード急増</span>
        <span><b style={styles.guideGreen}>緑</b> 未解決なし・再入場急増なし</span>
      </div>
    </section>
  );
}

function IssueList({
  events,
  generatedAt,
}: {
  events: SafeEvent[];
  generatedAt: string;
}) {
  return (
    <div style={styles.issueList} aria-label="未解決の詳細">
      {events.map((event, index) => {
        const actor = event.userId ?? event.anonymousId ?? "識別子なし";
        const isFresh = isWithinMinutes(event.createdAt, generatedAt, 30);
        const incidentEvents = event.incidentEvents ?? 1;

        return (
          <article
            key={`${event.createdAt}-${event.eventName}-${actor}-${index}`}
            style={styles.issueCard}
          >
            <div style={styles.issueCardHeader}>
              <div>
                <p style={styles.issueTime}>{formatDate(event.createdAt)}</p>
                <h3 style={styles.issueTitle}>{getEventLabel(event.eventName)}</h3>
              </div>
              <span
                style={{
                  ...styles.issueBadge,
                  ...(isFresh ? styles.issueBadgeAction : styles.issueBadgeWatch),
                }}
              >
                {isFresh ? "いま確認" : "経過観察"}
              </span>
            </div>
            <p style={styles.issueMeta}>
              {actor}・{SOURCE_LABELS[event.source] ?? event.source}・
              {incidentEvents > 1
                ? `${incidentEvents}イベントを1件に集約`
                : "1イベント"}
            </p>
            <p style={styles.issueAction}>{getIssueAction(event.eventName)}</p>
            <details style={styles.issueDetails}>
              <summary>技術情報</summary>
              <p>コード: {event.errorCode ?? "なし"}</p>
              <p>画面: {event.surface ?? event.route ?? "不明"}</p>
              {event.errorMessage ? <p>記録: {event.errorMessage}</p> : null}
            </details>
          </article>
        );
      })}
    </div>
  );
}

function getIssueAction(eventName: string) {
  if (
    eventName === "onboarding_delivery_failure" ||
    eventName === "onboarding_delivery_blocked"
  ) {
    return "見ること: 同じIDの後続に「最初のねこだよりがとどいた」がなければ、オンボの到着経路を確認。";
  }
  if (
    eventName === "evening_delivery_check_failure" ||
    eventName === "evening_delivery_check_failed" ||
    eventName === "evening_delivery_check_timeout"
  ) {
    return "見ること: 同じIDの後続に「20時便が成立」がなければ、夜便予約とexchangeを確認。";
  }
  if (eventName === "delivery_reveal_photo_error") {
    return "見ること: 同じIDで写真の実表示が続いていなければ、署名URLと画像読み込みを確認。";
  }
  if (eventName === "photo_upload_error") {
    return "見ること: 同じ入口・端末で写真保存まで進めたかを確認。複数IDへ広がれば公開を止めて調査。";
  }
  if (eventName === "onboarding_handoff_restore_failed") {
    return "見ること: 外部ブラウザへの引き継ぎ完了が後続にあるか確認。";
  }
  return "見ること: 同じIDの後続に成功記録があるか確認し、複数IDへ広がっていないかを見る。";
}

function isWithinMinutes(value: string, nowValue: string, minutes: number) {
  const ageMs = Date.parse(nowValue) - Date.parse(value);
  return Number.isFinite(ageMs) && ageMs >= -5 * 60_000 && ageMs <= minutes * 60_000;
}

function buildCodexAnalyticsExport(data: AnalyticsResponse) {
  return {
    schemaVersion: 1,
    generatedAt: data.generatedAt,
    period: data.period,
    audience: data.audience,
    range: data.range,
    totalEvents: data.totalEvents,
    eventLimitReached: data.eventLimitReached,
    internalIdentityLimitReached: data.internalIdentityLimitReached,
    diagnosticEventsExcluded: data.diagnosticEventsExcluded,
    audienceCounts: data.audienceCounts,
    operationalStatus: data.operationalStatus,
    overview: data.overview,
    funnel: data.funnel,
    newOnboardingFunnel: data.newOnboardingFunnel,
    photoFirstOnboarding: data.photoFirstOnboarding,
    previewOnboarding: data.previewOnboarding,
    returningFunnel: data.returningFunnel,
    handoffFunnel: data.handoffFunnel,
    fourChoiceHealth: data.fourChoiceHealth,
    sourceBreakdown: data.sourceBreakdown,
    deliveryHealth: data.deliveryHealth,
    installHealth: data.installHealth,
    environment: data.environment,
    journeyCases: data.journeyCases,
    retention: data.retention,
    errorSummary: data.errorSummary,
    issueSummary: data.issueSummary,
    recentErrors: data.recentErrors,
  };
}

function Notice({
  tone,
  children,
}: {
  tone: "success" | "warning" | "danger";
  children: ReactNode;
}) {
  const toneStyle =
    tone === "success"
      ? styles.noticeSuccess
      : tone === "danger"
        ? styles.noticeDanger
        : styles.noticeWarning;

  return <p style={{ ...styles.notice, ...toneStyle }}>{children}</p>;
}

function SectionHeading({
  id,
  title,
  note,
}: {
  id: string;
  title: string;
  note: string;
}) {
  return (
    <div style={styles.sectionHeading}>
      <h2 id={id} style={styles.sectionTitle}>
        {title}
      </h2>
      <p style={styles.sectionNote}>{note}</p>
    </div>
  );
}

function MetricCard({
  metric,
  compact = false,
  tone = "default",
}: {
  metric: Metric;
  compact?: boolean;
  tone?: "default" | "warning" | "danger" | "success";
}) {
  return (
    <article
      style={{
        ...styles.metricCard,
        ...(compact ? styles.metricCardCompact : {}),
        ...(tone === "danger"
          ? styles.metricCardDanger
          : tone === "warning"
            ? styles.metricCardWarning
            : tone === "success"
              ? styles.metricCardSuccess
              : {}),
      }}
    >
      <p style={styles.metricLabel}>{metric.label}</p>
      <p style={{ ...styles.metricValue, ...(compact ? styles.metricValueCompact : {}) }}>
        {metric.users.toLocaleString()}
        <span style={styles.metricUnit}>ID</span>
      </p>
      {metric.events > 0 ? (
        <p style={styles.metricDetail}>
          {metric.events.toLocaleString()}
          {metric.key === "needs_attention" ? "件" : "イベント"}
        </p>
      ) : null}
    </article>
  );
}

function BreakdownList({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ key: string; users: number }>;
}) {
  return (
    <div style={styles.breakdown}>
      <h3 style={styles.breakdownTitle}>{title}</h3>
      {rows.length > 0 ? (
        <dl style={styles.breakdownList}>
          {rows.map((row) => (
            <div key={row.key} style={styles.breakdownRow}>
              <dt>{ENVIRONMENT_LABELS[row.key] ?? row.key}</dt>
              <dd style={styles.breakdownValue}>{row.users} ID</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p style={styles.emptyText}>まだ記録がありません。</p>
      )}
    </div>
  );
}

function AnalyticsTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: string[][];
}) {
  return (
    <div style={styles.tableWrap}>
      <table style={styles.table}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} style={styles.th}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={`${row[0] ?? "row"}-${rowIndex}`}>
              {row.map((cell, cellIndex) => (
                <td key={`${rowIndex}-${cellIndex}`} style={styles.td}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FunnelTable({ steps }: { steps: FunnelStep[] }) {
  return (
    <AnalyticsTable
      columns={["段階", "識別ID", "前の段階から", "入口から"]}
      rows={steps.map((step) => [
        step.label,
        `${step.users} ID`,
        step.previousUsers === null
          ? "-"
          : formatRate(step.fromPreviousRate, step.users, step.previousUsers),
        formatPercent(step.fromStartRate),
      ])}
    />
  );
}

function PreviewOnboardingConversionTable({
  analytics,
}: {
  analytics: PreviewOnboardingAnalytics;
}) {
  const { conversion, skipped } = analytics;

  return (
    <AnalyticsTable
      columns={["目的指標", "到達", "選択から"]}
      rows={[
        [
          "1匹選択 → 自分の写真を保存",
          `${conversion.photoSubmittedUsers}/${conversion.selectedUsers} ID`,
          formatPercent(conversion.selectedToPhotoSubmittedRate),
        ],
        [
          "1匹選択 → 選んだ1匹を確定",
          `${conversion.committedUsers}/${conversion.selectedUsers} ID`,
          formatPercent(conversion.selectedToCommittedRate),
        ],
        [
          skipped.label,
          `${skipped.users} ID`,
          `${skipped.events} イベント`,
        ],
      ]}
    />
  );
}

function FourChoiceFunnelTable({
  steps,
}: {
  steps: FourChoiceFunnelStep[];
}) {
  return (
    <AnalyticsTable
      columns={["選択ファネル", "便", "前の段階から", "割当から"]}
      rows={steps.map((step) => [
        step.label,
        `${step.cohorts} 便`,
        step.previousCohorts === null
          ? "-"
          : formatRate(
              step.fromPreviousRate,
              step.cohorts,
              step.previousCohorts,
              "便",
            ),
        formatPercent(step.fromAssignedRate),
      ])}
    />
  );
}

function JourneyCasesList({ cases }: { cases: AnalyticsJourneyCase[] }) {
  return (
    <div style={styles.journeyCaseGrid}>
      {cases.map((journeyCase) => (
        <article
          key={journeyCase.caseNumber}
          style={styles.journeyCaseCard}
        >
          <div style={styles.journeyCaseHeader}>
            <h3 style={styles.journeyCaseTitle}>
              ケース {String(journeyCase.caseNumber).padStart(2, "0")}
            </h3>
            <p style={styles.journeyCaseStatus}>
              {getJourneyCaseStatus(journeyCase)}
            </p>
          </div>
          <dl style={styles.journeyCaseList}>
            <JourneyCaseRow
              label="写真記録"
              value={formatDate(journeyCase.firstRecordedAt)}
            />
            <JourneyCaseRow
              label="4匹表示"
              value={formatJourneyMilestone(
                journeyCase.fourChoiceShownAt,
                journeyCase.fourChoiceSurface === "onboarding"
                  ? "オンボ"
                  : journeyCase.fourChoiceSurface === "evening"
                    ? "20時便"
                    : null,
              )}
            />
            <JourneyCaseRow
              label="1匹選択"
              value={formatJourneyMilestone(
                journeyCase.fourChoiceSelectedAt,
              )}
            />
            <JourneyCaseRow
              label="結果"
              value={formatJourneyResolution(journeyCase)}
            />
            <JourneyCaseRow
              label="うちのこ導線"
              value={formatJourneyMilestone(
                journeyCase.ownRecordCtaClickedAt,
              )}
            />
            <JourneyCaseRow
              label="うちのこ表示"
              value={formatJourneyMilestone(
                journeyCase.ownCatViewedAt,
                journeyCase.ownCatViewViaCta ? "導線後" : null,
              )}
            />
            <JourneyCaseRow
              label="別日再訪"
              value={formatJourneyMilestone(journeyCase.laterRevisitedAt)}
            />
            <JourneyCaseRow
              label="別日記録"
              value={formatJourneyMilestone(journeyCase.laterRecordedAt)}
            />
          </dl>
        </article>
      ))}
    </div>
  );
}

function JourneyCaseRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={styles.journeyCaseRow}>
      <dt style={styles.journeyCaseLabel}>{label}</dt>
      <dd style={styles.journeyCaseValue}>{value}</dd>
    </div>
  );
}

function getJourneyCaseStatus(journeyCase: AnalyticsJourneyCase) {
  if (journeyCase.laterRecordedAt) {
    return "別日も記録";
  }
  if (journeyCase.laterRevisitedAt) {
    return "別日に再訪";
  }
  if (journeyCase.ownCatViewedAt) {
    return "うちのこを表示";
  }
  if (journeyCase.ownRecordCtaClickedAt) {
    return "うちのこへ移動中";
  }
  if (journeyCase.fourChoiceResolution === "saved") {
    return "1匹を保存";
  }
  if (journeyCase.fourChoiceResolution === "skipped") {
    return "保存しない";
  }
  if (journeyCase.fourChoiceResolution === "auto_skipped") {
    return "期限まで未選択";
  }
  if (journeyCase.fourChoiceSelectedAt) {
    return "1匹を選択中";
  }
  if (journeyCase.fourChoiceShownAt) {
    return "4匹を表示";
  }
  return "写真記録まで";
}

function formatJourneyResolution(journeyCase: AnalyticsJourneyCase) {
  const label =
    journeyCase.fourChoiceResolution === "saved"
      ? "保存"
      : journeyCase.fourChoiceResolution === "skipped"
        ? "保存しない"
        : journeyCase.fourChoiceResolution === "auto_skipped"
          ? "期限切れ"
          : null;

  return formatJourneyMilestone(journeyCase.fourChoiceResolvedAt, label);
}

function formatJourneyMilestone(value: string | null, label: string | null = null) {
  if (!value) {
    return "-";
  }

  const timestamp = formatDate(value);
  return label ? `${label}・${timestamp}` : timestamp;
}

function EventTable({
  events,
  showError = false,
}: {
  events: SafeEvent[];
  showError?: boolean;
}) {
  return (
    <AnalyticsTable
      columns={
        showError
          ? ["時刻", "内容", "コード", "メッセージ", "入口", "画面", "識別子"]
          : ["時刻", "イベント", "入口", "画面", "識別子", "submission"]
      }
      rows={events.map((event) => {
        const actor = event.journeyId ?? event.userId ?? event.anonymousId ?? "-";
        const location = event.surface ?? event.route ?? "-";

        return showError
          ? [
              formatDate(event.createdAt),
              getEventLabel(event.eventName),
              event.errorCode ?? "-",
              event.errorMessage ?? "-",
              SOURCE_LABELS[event.source] ?? event.source,
              location,
              actor,
            ]
          : [
              formatDate(event.createdAt),
              event.eventName,
              SOURCE_LABELS[event.source] ?? event.source,
              location,
              actor,
              event.submissionId ?? "-",
            ];
      })}
    />
  );
}

function getDeliveryMetricTone(metricKey: string) {
  if (metricKey === "evening_check_failed") {
    return "danger" as const;
  }
  if (
    metricKey === "evening_target_repaired" ||
    metricKey === "evening_check_timeout"
  ) {
    return "warning" as const;
  }
  if (metricKey === "evening_check_succeeded") {
    return "success" as const;
  }
  return "default" as const;
}

function getOperationalTone(
  level: AnalyticsResponse["operationalStatus"]["level"] | undefined,
) {
  if (level === "action") {
    return "danger" as const;
  }
  if (level === "watch") {
    return "warning" as const;
  }
  if (level === "ok") {
    return "success" as const;
  }
  return "default" as const;
}

function getEventLabel(eventName: string) {
  return EVENT_LABELS[eventName] ?? eventName;
}

function formatRate(
  rate: number | null,
  users: number,
  denominator: number,
  unit = "ID",
) {
  if (rate === null) {
    return "-";
  }
  return `${rate}%（${users}/${denominator} ${unit}）`;
}

function formatPercent(rate: number | null) {
  return rate === null ? "-" : `${rate}%`;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatRange(from: string, to: string) {
  const formatter = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${formatter.format(new Date(from))} - ${formatter.format(new Date(to))}`;
}

const styles = {
  page: {
    minHeight: "100vh",
    padding: "28px 20px 64px",
    color: "#322b25",
    background: "#f6f3ed",
    fontFamily: "var(--font-zen-kaku), system-ui, sans-serif",
  },
  header: {
    maxWidth: 1180,
    margin: "0 auto 22px",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 18,
  },
  kicker: {
    margin: 0,
    color: "#a65045",
    fontSize: 13,
  },
  title: {
    margin: "3px 0 6px",
    fontSize: 30,
    lineHeight: 1.25,
    fontWeight: 600,
    letterSpacing: 0,
  },
  intro: {
    margin: 0,
    color: "#6f6258",
    fontSize: 14,
    lineHeight: 1.7,
  },
  adminLinks: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
  },
  adminLink: {
    color: "#705048",
    fontSize: 13,
    textDecoration: "underline",
    textUnderlineOffset: 4,
  },
  toolbar: {
    maxWidth: 1180,
    margin: "0 auto 18px",
    padding: "12px 0",
    borderTop: "1px solid rgba(74, 63, 53, 0.16)",
    borderBottom: "1px solid rgba(74, 63, 53, 0.16)",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  filterGroups: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  periodTabs: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  periodButton: {
    minHeight: 38,
    border: "1px solid rgba(74, 63, 53, 0.2)",
    borderRadius: 6,
    background: "transparent",
    padding: "7px 12px",
    font: "inherit",
    color: "#5d5148",
    cursor: "pointer",
  },
  periodButtonActive: {
    borderColor: "#7e4c43",
    color: "#fffaf5",
    background: "#7e4c43",
  },
  refreshGroup: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  updatedAt: {
    color: "#786d64",
    fontSize: 12,
  },
  refreshButton: {
    minWidth: 64,
    minHeight: 38,
    border: "1px solid rgba(74, 63, 53, 0.28)",
    borderRadius: 6,
    background: "#fffdf9",
    color: "#4e433b",
    font: "inherit",
    fontSize: 13,
    cursor: "pointer",
  },
  stateText: {
    maxWidth: 1180,
    margin: "0 auto 16px",
  },
  errorText: {
    maxWidth: 1180,
    margin: "0 auto 16px",
    color: "#9d3028",
  },
  notice: {
    maxWidth: 1180,
    boxSizing: "border-box",
    margin: "0 auto 8px",
    padding: "10px 12px",
    borderLeft: "4px solid",
    fontSize: 13,
    lineHeight: 1.6,
  },
  noticeSuccess: {
    borderColor: "#52745d",
    color: "#3f5f49",
    background: "rgba(224, 236, 226, 0.62)",
  },
  noticeWarning: {
    borderColor: "#a57b35",
    color: "#72551f",
    background: "rgba(246, 233, 202, 0.62)",
  },
  noticeDanger: {
    borderColor: "#a84f45",
    color: "#84352e",
    background: "rgba(244, 221, 217, 0.68)",
  },
  operationalPanel: {
    maxWidth: 1180,
    boxSizing: "border-box",
    margin: "18px auto 0",
    padding: 18,
    border: "1px solid",
    borderRadius: 6,
    display: "grid",
    gridTemplateColumns:
      "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
    gap: "16px 24px",
  },
  operationalAction: {
    borderColor: "rgba(168, 79, 69, 0.52)",
    background: "rgba(250, 236, 232, 0.84)",
  },
  operationalWatch: {
    borderColor: "rgba(165, 123, 53, 0.52)",
    background: "rgba(249, 240, 216, 0.84)",
  },
  operationalOk: {
    borderColor: "rgba(82, 116, 93, 0.48)",
    background: "rgba(232, 241, 233, 0.84)",
  },
  operationalCopy: {
    minWidth: 0,
  },
  operationalEyebrow: {
    margin: "0 0 3px",
    color: "#6d5f55",
    fontSize: 12,
    fontWeight: 600,
  },
  operationalTitle: {
    margin: 0,
    fontSize: 21,
    lineHeight: 1.45,
    fontWeight: 600,
  },
  operationalBody: {
    margin: "7px 0 0",
    color: "#5f544c",
    fontSize: 13,
    lineHeight: 1.7,
  },
  operationalSpread: {
    margin: "8px 0 0",
    color: "#84352e",
    fontSize: 13,
    fontWeight: 600,
  },
  operationalSurge: {
    margin: "8px 0 0",
    color: "#72551f",
    fontSize: 13,
    fontWeight: 600,
  },
  operationalCounts: {
    minWidth: 0,
    margin: 0,
    padding: "3px 0",
  },
  operationalCountRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 20,
    padding: "3px 0",
    color: "#5f544c",
    fontSize: 12,
  },
  decisionGuide: {
    gridColumn: "1 / -1",
    paddingTop: 12,
    borderTop: "1px solid rgba(74, 63, 53, 0.14)",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 18px",
    color: "#70645b",
    fontSize: 11,
    lineHeight: 1.6,
  },
  guideRed: {
    color: "#9b4038",
  },
  guideYellow: {
    color: "#8a651f",
  },
  guideGreen: {
    color: "#466850",
  },
  section: {
    maxWidth: 1180,
    margin: "28px auto 0",
    paddingTop: 18,
    borderTop: "1px solid rgba(74, 63, 53, 0.18)",
  },
  twoColumnSection: {
    maxWidth: 1180,
    margin: "28px auto 0",
    paddingTop: 18,
    borderTop: "1px solid rgba(74, 63, 53, 0.18)",
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
    gap: 28,
  },
  column: {
    minWidth: 0,
  },
  sectionHeading: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "4px 16px",
    marginBottom: 12,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 19,
    lineHeight: 1.4,
    fontWeight: 600,
    letterSpacing: 0,
  },
  sectionNote: {
    margin: 0,
    color: "#786d64",
    fontSize: 12,
    lineHeight: 1.6,
  },
  metricGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 8,
  },
  metricGridCompact: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
    gap: 8,
  },
  metricCard: {
    minHeight: 112,
    boxSizing: "border-box",
    border: "1px solid rgba(74, 63, 53, 0.16)",
    borderRadius: 6,
    background: "rgba(255, 253, 249, 0.78)",
    padding: 14,
  },
  metricCardCompact: {
    minHeight: 92,
    padding: 12,
  },
  metricCardDanger: {
    borderColor: "rgba(168, 79, 69, 0.48)",
    background: "rgba(250, 236, 232, 0.82)",
  },
  metricCardWarning: {
    borderColor: "rgba(165, 123, 53, 0.48)",
    background: "rgba(249, 240, 216, 0.82)",
  },
  metricCardSuccess: {
    borderColor: "rgba(82, 116, 93, 0.42)",
    background: "rgba(232, 241, 233, 0.82)",
  },
  metricLabel: {
    margin: 0,
    color: "#675c53",
    fontSize: 12,
    lineHeight: 1.5,
  },
  metricValue: {
    margin: "8px 0 0",
    fontSize: 32,
    lineHeight: 1,
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
  },
  metricValueCompact: {
    fontSize: 25,
  },
  metricUnit: {
    marginLeft: 3,
    fontSize: 12,
    fontWeight: 500,
    color: "#6f6258",
  },
  metricDetail: {
    margin: "7px 0 0",
    color: "#887b70",
    fontSize: 11,
  },
  journeyCaseGrid: {
    display: "grid",
    gridTemplateColumns:
      "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
    gap: 8,
  },
  journeyCaseCard: {
    minWidth: 0,
    border: "1px solid rgba(74, 63, 53, 0.18)",
    borderRadius: 6,
    background: "rgba(255, 253, 249, 0.82)",
    padding: 14,
  },
  journeyCaseHeader: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 12,
    paddingBottom: 8,
    borderBottom: "1px solid rgba(74, 63, 53, 0.12)",
  },
  journeyCaseTitle: {
    margin: 0,
    fontSize: 15,
    lineHeight: 1.4,
    fontWeight: 600,
  },
  journeyCaseStatus: {
    margin: 0,
    color: "#705048",
    fontSize: 11,
    fontWeight: 600,
  },
  journeyCaseList: {
    margin: "6px 0 0",
  },
  journeyCaseRow: {
    display: "grid",
    gridTemplateColumns: "92px minmax(0, 1fr)",
    gap: 10,
    padding: "5px 0",
    borderBottom: "1px solid rgba(74, 63, 53, 0.08)",
    fontSize: 12,
    lineHeight: 1.5,
  },
  journeyCaseLabel: {
    color: "#786d64",
  },
  journeyCaseValue: {
    minWidth: 0,
    margin: 0,
    color: "#4f443c",
    fontVariantNumeric: "tabular-nums",
    overflowWrap: "anywhere",
  },
  issueList: {
    marginTop: 12,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
    gap: 8,
  },
  issueCard: {
    minWidth: 0,
    border: "1px solid rgba(74, 63, 53, 0.18)",
    borderRadius: 6,
    background: "rgba(255, 253, 249, 0.82)",
    padding: 14,
  },
  issueCardHeader: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  issueTime: {
    margin: 0,
    color: "#786d64",
    fontSize: 11,
  },
  issueTitle: {
    margin: "3px 0 0",
    fontSize: 15,
    lineHeight: 1.5,
    fontWeight: 600,
  },
  issueBadge: {
    flexShrink: 0,
    borderRadius: 999,
    padding: "3px 8px",
    fontSize: 10,
    fontWeight: 600,
  },
  issueBadgeAction: {
    color: "#84352e",
    background: "rgba(244, 221, 217, 0.9)",
  },
  issueBadgeWatch: {
    color: "#72551f",
    background: "rgba(246, 233, 202, 0.9)",
  },
  issueMeta: {
    margin: "9px 0 0",
    color: "#786d64",
    fontSize: 11,
    lineHeight: 1.6,
    overflowWrap: "anywhere",
  },
  issueAction: {
    margin: "9px 0 0",
    color: "#4f443c",
    fontSize: 12,
    lineHeight: 1.7,
  },
  issueDetails: {
    marginTop: 9,
    color: "#786d64",
    fontSize: 11,
    lineHeight: 1.6,
  },
  exportNote: {
    margin: "12px 0 8px",
    color: "#786d64",
    fontSize: 12,
    lineHeight: 1.6,
  },
  exportPre: {
    maxHeight: 360,
    margin: 0,
    padding: 12,
    overflow: "auto",
    border: "1px solid rgba(74, 63, 53, 0.14)",
    borderRadius: 6,
    background: "rgba(255, 253, 249, 0.82)",
    color: "#4f443c",
    fontSize: 10,
    lineHeight: 1.55,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  environmentGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: 16,
  },
  breakdown: {
    minWidth: 0,
  },
  breakdownTitle: {
    margin: "0 0 7px",
    fontSize: 13,
    fontWeight: 600,
  },
  breakdownList: {
    margin: 0,
  },
  breakdownRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    padding: "7px 0",
    borderBottom: "1px solid rgba(74, 63, 53, 0.1)",
    color: "#5f554d",
    fontSize: 13,
  },
  breakdownValue: {
    margin: 0,
    fontVariantNumeric: "tabular-nums",
    fontWeight: 600,
  },
  tableWrap: {
    overflowX: "auto",
    border: "1px solid rgba(74, 63, 53, 0.14)",
    borderRadius: 6,
    background: "rgba(255, 253, 249, 0.54)",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: 13,
  },
  th: {
    padding: "9px 10px",
    textAlign: "left",
    borderBottom: "1px solid rgba(74, 63, 53, 0.2)",
    color: "#6f6258",
    background: "rgba(240, 235, 227, 0.68)",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  td: {
    padding: "9px 10px",
    borderBottom: "1px solid rgba(74, 63, 53, 0.09)",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  emptyText: {
    margin: 0,
    padding: "12px 0",
    color: "#786d64",
    fontSize: 13,
  },
  details: {
    maxWidth: 1180,
    margin: "28px auto 0",
    paddingTop: 18,
    borderTop: "1px solid rgba(74, 63, 53, 0.18)",
  },
  summary: {
    marginBottom: 12,
    color: "#5f554d",
    fontSize: 14,
    cursor: "pointer",
  },
} satisfies Record<string, CSSProperties>;
