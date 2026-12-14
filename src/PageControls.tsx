import { loadingRef, useSelectionIndicator } from "./motion";
import { useNavigation } from "./useNavigation";
import { useLocale, type Message } from "./i18n";
import { EmptyIllustration, type IllustrationName } from "./EmptyIllustration";
import {
  createContext,
  useLayoutEffect,
  useMemo,
  type AnchorHTMLAttributes,
  type ReactNode
} from "react";
import {
  academicLinkUrl,
  prepareAcademicConnection
} from "./auth";
import type { NavigationState } from "./App";

export function FetchAction({ onClick, label, busy, disabled }: {
  onClick?: () => void; label?: string; busy?: boolean; disabled?: boolean;
}) {
  const { t } = useLocale();
  const text = label ?? t("再試行");
  return <button className="desktop-outline-button" type="button" onClick={onClick}
    disabled={!onClick || disabled || busy} aria-busy={busy || undefined} aria-label={busy ? text : undefined}>
    {busy ? t("更新中…") : text}
  </button>;
}

export function EmptyState({
  icon,
  title,
  description,
  variant = "normal",
  className = "",
  action,
  headingLevel = 3,
}: {
  icon: IllustrationName | "spinner";
  title: string;
  description?: string;
  variant?: "normal" | "subtle" | "rail" | "dashboard";
  className?: string;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
}) {
  const TitleTag = headingLevel === 2 ? "h2" : headingLevel === 4 ? "h4" : "h3";
  if (icon === "spinner") return (
    <div ref={loadingRef} className={`loading-placeholder ${variant} ${className}`} role="status" aria-live="polite">
      <TitleTag className="empty-state-title">{title}</TitleTag>
      {description && <p className="empty-state-desc">{description}</p>}
      <div className="skeleton-list" aria-hidden="true">
        {[0, 1, 2].map((row) => <div className="skeleton-row" key={row}><i /><div><i /><i /></div></div>)}
      </div>
    </div>
  );
  return (
    <div className={`empty-state ${variant} ${className}`}>
      <div className="empty-state-icon" aria-hidden="true">
        <EmptyIllustration name={icon} />
      </div>
      <div className="empty-state-content">
        <TitleTag className="empty-state-title">{title}</TitleTag>
        {description && <p className="empty-state-desc">{description}</p>}
        {action && <div className="empty-state-action">{action}</div>}
      </div>
    </div>
  );
}

export function FilterGroup({ selected, label, className = "", children }: {
  selected: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const group = useSelectionIndicator<HTMLDivElement>(selected);
  return <div ref={group} className={`task-status-tabs ${className}`.trim()} role="group" aria-label={label}>
    {children}
  </div>;
}

export function PaneTabs<Id extends string>({ prefix, tabs, selected, onSelect, label, className = "pane-tabs" }: {
  className?: string;
  prefix: string;
  tabs: ReadonlyArray<{ id: Id; label: Message; count?: number | string; countLabel?: string; icon?: string; className?: string }>;
  selected: Id;
  onSelect: (id: Id) => void;
  label: string;
}) {
  const { t } = useLocale();
  const tabList = useSelectionIndicator<HTMLDivElement>(selected);
  useLayoutEffect(() => {
    if (tabList.current?.contains(document.activeElement)) {
      tabList.current.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    }
  }, [selected]);
  return <div ref={tabList} className={className} role="tablist" aria-label={label}>
    {tabs.map((tab, index) => <button key={tab.id} id={`${prefix}-tab-${tab.id}`}
      role="tab" type="button" className={tab.className} aria-selected={selected === tab.id} tabIndex={selected === tab.id ? 0 : -1}
      title={tab.countLabel}
      aria-label={tab.count === undefined ? undefined : `${t(tab.label)} ${tab.countLabel ?? (tab.count === "—" ? t("件数未確認") : tab.count)}`}
      aria-controls={`${prefix}-panel-${tab.id}`} onClick={() => onSelect(tab.id)}
      onKeyDown={(event) => {
        let next = index;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        onSelect(tabs[next].id);
        document.getElementById(`${prefix}-tab-${tabs[next].id}`)?.focus();
      }}
    >{tab.icon && <img src={tab.icon} alt="" />}{t(tab.label)}{tab.count !== undefined && <small data-count={typeof tab.count === "number" || undefined} data-highlight={!!tab.countLabel || undefined}>{tab.count}</small>}</button>)}
  </div>;
}

export const NavigationContext = createContext<ReturnType<typeof useNavigation<NavigationState>> | null>(null);

// Normal navigation starts immediately. If the session expired, the official
// page redirects to login and auth-content.js applies the user's saved settings.
export function AuthenticatedLink(props: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string }) {
  const { t } = useLocale();
  const href = useMemo(() => academicLinkUrl(props.href), [props.href]);
  if (!href) return <span className={props.className}>{props.children}<span className="inline-error" role="alert">{t("リンク先を確認できませんでした。")}</span></span>;
  const prepare = () => prepareAcademicConnection(href);
  return <ExternalLink onPointerEnter={prepare} onFocus={prepare} {...props} href={href} />;
}

export function ExternalLinkIcon() {
  return <svg className="external-link-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 20 20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 4H6a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h7a3 3 0 0 0 3-3v-2" />
    <path d="M11.5 3H17v5.5M17 3l-8 8" />
  </svg>;
}

export function NewTabNotice() {
  const { t } = useLocale();
  return <span className="sr-only">{t("（新しいタブで開きます）")}</span>;
}

export function ExternalLink({
  children,
  rel = "noopener noreferrer",
  target = "_blank",
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a {...props} rel={rel} target={target}>
      {children}
      {target === "_blank" && <NewTabNotice />}
    </a>
  );
}

export function Disclosure({ title, className = "", children }: {
  title: ReactNode; className?: string; children: ReactNode;
}) {
  // Keep margins and padding inside the collapsing grid row so it can reach zero.
  return <details className={`settings-details-accordion ${className}`}>
    <summary>{title}</summary>
    <div>{children}</div>
  </details>;
}
