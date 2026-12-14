import type { ReactNode } from "react";

export function CredentialFeedback({ message, diagnostic, children }: {
  message: string;
  diagnostic?: string;
  children?: ReactNode;
}) {
  return (
    <div className="credential-feedback">
      <div role="status" aria-atomic="true" className="credential-check">
        {message}{diagnostic && <code> {diagnostic}</code>}
      </div>
      {children}
    </div>
  );
}
